import json

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from backend.auth import AuthenticatedUser
from backend.request_tracking import RequestTrackingMiddleware, bind_log_user, record_error, timed_stage


@pytest.fixture
def logged_app():
    app = FastAPI()
    app.add_middleware(RequestTrackingMiddleware)

    @app.get('/failure')
    async def failure():
        bind_log_user(AuthenticatedUser('user', 'private-token'))
        async with timed_stage('ocr'):
            raise HTTPException(502, 'original response')

    @app.get('/partial')
    async def partial():
        bind_log_user(AuthenticatedUser('user', 'private-token'))
        record_error('text_llm', HTTPException(504, 'private text'), 'TEXT_TIMEOUT')
        return {'vocabulary': ['preserved']}

    @app.get('/unauthenticated')
    async def unauthenticated():
        raise HTTPException(401)

    @app.get('/ok')
    async def ok():
        bind_log_user(AuthenticatedUser('user', 'private-token'))
        return {'ok': True}

    return app


@pytest.fixture
def log_transport(monkeypatch):
    monkeypatch.setenv('SUPABASE_URL', 'https://db.test')
    monkeypatch.setenv('SUPABASE_PUBLISHABLE_KEY', 'public-key')
    original = httpx.AsyncClient
    calls = []

    def install(outcome=123):
        def handle(request):
            calls.append(request)
            assert request.url.path == '/rest/v1/rpc/log_error'
            assert request.headers['authorization'] == 'Bearer private-token'
            if outcome == 'timeout':
                raise httpx.ReadTimeout('private provider detail', request=request)
            if outcome == 'failure':
                return httpx.Response(503, text='private provider detail')
            return httpx.Response(200, json=outcome)
        monkeypatch.setattr(httpx, 'AsyncClient', lambda **kwargs: original(transport=httpx.MockTransport(handle), **kwargs))
        return calls
    return install


def test_error_rpc_receives_only_safe_metadata_after_response(logged_app, log_transport):
    calls = log_transport()
    with TestClient(logged_app) as client:
        response = client.get('/failure')
    assert response.status_code == 502
    assert response.json() == {'detail': 'original response'}
    assert len(calls) == 1
    body = json.loads(calls[0].content)
    assert body['p_stage'] == 'ocr'
    assert body['p_error_code'] == 'HTTP_502'
    assert body['p_details']['request_id'] == response.headers['x-request-id']
    assert set(body['p_details']) == {'request_id', 'http_status', 'duration_ms'}
    assert set(body) == {'p_stage', 'p_error_code', 'p_details'}
    assert b'private' not in calls[0].content
    assert b'original response' not in calls[0].content


@pytest.mark.parametrize('outcome', ['timeout', 'failure', {'private': 'invalid receipt'}, None])
def test_log_failure_or_throttling_never_replaces_original_response(logged_app, log_transport, caplog, outcome):
    calls = log_transport(outcome)
    with TestClient(logged_app) as client:
        response = client.get('/failure')
    assert response.status_code == 502
    assert response.json()['detail'] == 'original response'
    assert len(calls) == 1
    assert 'private' not in caplog.text


def test_summary_partial_failure_is_logged_even_with_200(logged_app, log_transport):
    calls = log_transport()
    with TestClient(logged_app) as client:
        response = client.get('/partial')
    assert response.status_code == 200
    assert response.json() == {'vocabulary': ['preserved']}
    body = json.loads(calls[0].content)
    assert body['p_stage'] == 'text_llm'
    assert body['p_error_code'] == 'TEXT_TIMEOUT'


def test_success_and_unauthenticated_failure_do_not_write_logs(logged_app, log_transport):
    calls = log_transport()
    with TestClient(logged_app) as client:
        assert client.get('/ok').status_code == 200
        assert client.get('/unauthenticated').status_code == 401
    assert not calls


def test_unknown_codes_and_stages_are_redacted(logged_app, log_transport):
    @logged_app.get('/unsafe')
    async def unsafe():
        bind_log_user(AuthenticatedUser('user', 'private-token'))
        record_error('private text', ValueError('private exception'), 'private code')
        return {}
    calls = log_transport()
    with TestClient(logged_app) as client:
        client.get('/unsafe')
    body = json.loads(calls[0].content)
    assert body['p_stage'] == 'other'
    assert body['p_error_code'] == 'HTTP_500'
    assert b'private' not in calls[0].content


@pytest.mark.parametrize('endpoint,status,stage', [('/api/v1/scan', 415, 'other'),
    ('/api/v1/vocabulary/00000000-0000-4000-8000-000000000002/save', 503, 'db_save')])
def test_real_authentication_binds_user_for_endpoint_failures(monkeypatch, endpoint, status, stage):
    from backend.main import app
    monkeypatch.setenv('SUPABASE_URL', 'https://db.test')
    monkeypatch.setenv('SUPABASE_PUBLISHABLE_KEY', 'public-key')
    original = httpx.AsyncClient
    logs = []

    def handle(request):
        if request.url.path == '/auth/v1/user':
            return httpx.Response(200, json={'id': '00000000-0000-4000-8000-000000000008', 'role': 'authenticated'})
        if request.url.path.endswith('/db_contract_version'):
            return httpx.Response(200, json=2)
        if request.url.path.endswith('/save_vocab_list'):
            return httpx.Response(503, text='private DB failure')
        assert request.url.path.endswith('/log_error')
        assert request.headers['authorization'] == 'Bearer user-token'
        logs.append(json.loads(request.content))
        return httpx.Response(200, json=123)

    monkeypatch.setattr(httpx, 'AsyncClient', lambda **kwargs: original(transport=httpx.MockTransport(handle), **kwargs))
    with TestClient(app) as client:
        kwargs = {'files': {'file': ('x.txt', b'text', 'text/plain')}} if endpoint.endswith('/scan') else {'json': {}}
        response = client.post(endpoint, headers={'Authorization': 'Bearer user-token'}, **kwargs)
    assert response.status_code == status
    assert len(logs) == 1
    assert logs[0]['p_stage'] == stage
    assert logs[0]['p_details']['request_id'] == response.headers['x-request-id']
