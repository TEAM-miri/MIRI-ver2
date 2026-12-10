import asyncio
import logging
from unittest.mock import AsyncMock
from uuid import UUID

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.security import HTTPAuthorizationCredentials
from fastapi.testclient import TestClient

from backend import auth, main
from backend.rate_limit import ScanRateLimiter
from backend.request_tracking import RequestTrackingMiddleware, request_id
from tests.test_backend import PNG, client  # noqa: F401

USER = "00000000-0000-4000-8000-000000000001"
CREDENTIALS = HTTPAuthorizationCredentials(scheme="Bearer", credentials="private-test-token")


@pytest.fixture
def auth_server(monkeypatch):
    factory = httpx.AsyncClient
    monkeypatch.setenv("SUPABASE_URL", "https://project.supabase.co")
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", "public-test-key")

    def install(handler):
        monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: factory(transport=httpx.MockTransport(handler), **kwargs))
    return install


def test_user_verified_with_project_auth(auth_server):
    def handler(request):
        assert str(request.url) == "https://project.supabase.co/auth/v1/user"
        assert request.headers["authorization"] == "Bearer private-test-token"
        assert request.headers["apikey"] == "public-test-key"
        return httpx.Response(200, json={"id": USER, "role": "authenticated", "is_anonymous": True})
    auth_server(handler)
    user = asyncio.run(auth.get_current_user(CREDENTIALS))
    assert user.id == USER
    assert user.access_token == "private-test-token"
    assert "private-test-token" not in repr(user)


def test_concurrent_auth_does_not_mix_user_tokens(auth_server):
    second = "00000000-0000-4000-8000-000000000002"
    async def handler(request):
        token = request.headers["authorization"]
        await asyncio.sleep(0)
        identity = USER if token == "Bearer token-A" else second
        return httpx.Response(200, json={"id": identity, "role": "authenticated"})
    auth_server(handler)

    async def authenticate_both():
        return await asyncio.gather(*(auth.get_current_user(
            HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)
        ) for token in ["token-A", "token-B"]))

    users = asyncio.run(authenticate_both())
    assert [(user.id, user.access_token) for user in users] == [(USER, "token-A"), (second, "token-B")]


@pytest.mark.parametrize("status,expected", [(401, 401), (403, 401), (429, 503), (500, 503), (302, 503)])
def test_auth_server_error_mapping(auth_server, status, expected):
    auth_server(lambda request: httpx.Response(status))
    with pytest.raises(HTTPException) as error:
        asyncio.run(auth.get_current_user(CREDENTIALS))
    assert error.value.status_code == expected


@pytest.mark.parametrize("body", [{}, {"id": "not-a-uuid"}, [], {"id": USER, "role": "service_role"}])
def test_invalid_auth_identity_rejected(auth_server, body):
    auth_server(lambda request: httpx.Response(200, json=body))
    with pytest.raises(HTTPException) as error:
        asyncio.run(auth.get_current_user(CREDENTIALS))
    assert error.value.status_code in {401, 502}


def test_auth_network_timeout_is_not_invalid_login(auth_server):
    def handler(request):
        raise httpx.ReadTimeout("private-provider-message", request=request)
    auth_server(handler)
    with pytest.raises(HTTPException) as error:
        asyncio.run(auth.get_current_user(CREDENTIALS))
    assert error.value.status_code == 503
    assert "private-provider-message" not in error.value.detail


def test_missing_config_does_not_bypass_auth(monkeypatch):
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    monkeypatch.delenv("SUPABASE_PUBLISHABLE_KEY", raising=False)
    with pytest.raises(HTTPException) as error:
        asyncio.run(auth.get_current_user(CREDENTIALS))
    assert error.value.status_code == 503


@pytest.mark.parametrize("header", [None, "Basic abc", "Bearer"])
def test_unauthenticated_scan_never_calls_ocr(monkeypatch, header):
    ocr = AsyncMock()
    monkeypatch.setattr(main, "extract_text_from_image", ocr)
    with TestClient(main.app) as api:
        response = api.post("/api/v1/scan", files={"file": ("x.png", PNG, "image/png")},
                            headers={"Authorization": header} if header else {})
    assert response.status_code == 401
    assert response.headers["www-authenticate"] == "Bearer"
    UUID(response.headers["x-request-id"])
    ocr.assert_not_awaited()


def test_expired_token_never_calls_ocr(auth_server, monkeypatch):
    auth_server(lambda request: httpx.Response(401))
    ocr = AsyncMock()
    monkeypatch.setattr(main, "extract_text_from_image", ocr)
    with TestClient(main.app) as api:
        response = api.post("/api/v1/scan", files={"file": ("x.png", PNG, "image/png")},
                            headers={"Authorization": "Bearer expired"})
    assert response.status_code == 401
    ocr.assert_not_awaited()


def test_health_needs_no_auth_or_providers(monkeypatch):
    ocr = AsyncMock()
    monkeypatch.setattr(main, "extract_text_from_image", ocr)
    with TestClient(main.app) as api:
        response = api.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
    ocr.assert_not_awaited()


def test_rate_limit_isolates_users_and_expires():
    now = [100.0]
    limiter = ScanRateLimiter(limit=2, clock=lambda: now[0])
    limiter.check("A")
    limiter.check("A")
    limiter.check("B")
    with pytest.raises(HTTPException) as error:
        limiter.check("A")
    assert error.value.status_code == 429
    assert error.value.headers["Retry-After"] == "60"
    now[0] = 160
    limiter.check("A")
    assert "B" not in limiter.entries


def test_rate_limit_memory_cap_preserves_existing_quotas():
    limiter = ScanRateLimiter(limit=2, max_users=1)
    limiter.check("A")
    with pytest.raises(HTTPException) as error:
        limiter.check("B")
    assert error.value.status_code == 503
    limiter.check("A")


def test_throttled_scan_never_repeats_ai(client, monkeypatch):
    monkeypatch.setattr(main.app.state, "scan_limiter", ScanRateLimiter(limit=1))
    files = {"file": ("x.png", PNG, "image/png")}
    assert client.post("/api/v1/scan", files=files).status_code == 200
    response = client.post("/api/v1/scan", files=files)
    assert response.status_code == 429
    assert int(response.headers["retry-after"]) >= 1
    main.extract_text_from_image.assert_awaited_once()


def test_request_ids_and_safe_stage_logs(client, caplog):
    caplog.set_level(logging.INFO, logger="uvicorn.error.miri")
    response = client.post("/api/v1/scan?secret=hidden-query", files={"file": ("x.png", PNG, "image/png")},
                           headers={"X-Request-ID": "untrusted-id", "Authorization": "Bearer hidden-token"})
    identifier = response.headers["x-request-id"]
    UUID(identifier)
    assert identifier in caplog.text
    assert "stage=ocr" in caplog.text and "stage=llm" in caplog.text
    for secret in ["hidden-query", "hidden-token", "untrusted-id", "Learning new words"]:
        assert secret not in caplog.text
    assert client.get("/health").headers["x-request-id"] != identifier


def test_whole_request_timeout_cancels_work():
    api = FastAPI()
    cancelled = []

    @api.post("/api/v1/scan")
    async def slow():
        try:
            await asyncio.sleep(10)
        finally:
            cancelled.append(True)

    api.add_middleware(RequestTrackingMiddleware, timeout_seconds=0.02)
    with TestClient(api) as test:
        response = test.post("/api/v1/scan")
    assert response.status_code == 504
    UUID(response.headers["x-request-id"])
    assert cancelled == [True]
    assert request_id.get() == "untracked"


def test_pipeline_timeout_stops_before_llm(monkeypatch):
    api = FastAPI()
    cancelled = []

    async def slow_ocr(image):
        try:
            await asyncio.sleep(10)
        finally:
            cancelled.append(True)

    llm = AsyncMock()
    monkeypatch.setattr(main, "extract_text_from_image", slow_ocr)
    monkeypatch.setattr(main, "generate_vocabulary", llm)
    # Exercise the actual upload pipeline, without external authentication.
    api.dependency_overrides[main.get_current_user] = lambda: None
    api.post("/api/v1/scan")(main.process_image_to_vocabulary)
    api.add_middleware(RequestTrackingMiddleware, timeout_seconds=0.05)
    with TestClient(api) as test:
        response = test.post("/api/v1/scan", files={"file": ("x.png", PNG, "image/png")})
    assert response.status_code == 504
    assert cancelled == [True]
    llm.assert_not_awaited()


def test_unexpected_error_is_redacted_and_tracked():
    api = FastAPI()

    @api.get("/broken")
    async def broken():
        raise RuntimeError("secret-provider-key")

    api.add_middleware(RequestTrackingMiddleware)
    with TestClient(api) as test:
        response = test.get("/broken")
    assert response.status_code == 500
    assert "secret-provider-key" not in response.text
    UUID(response.headers["x-request-id"])


def test_cors_authorization_and_visible_tracking_headers(client):
    response = client.options("/api/v1/scan", headers={
        "Origin": "http://localhost:3000", "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization,content-type",
    })
    assert response.status_code == 200
    response = client.get("/health", headers={"Origin": "http://localhost:3000"})
    assert "X-Request-ID" in response.headers["access-control-expose-headers"]
