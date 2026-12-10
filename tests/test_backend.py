import asyncio
import json
import io
from PIL import Image
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from backend import main
from backend.auth import AuthenticatedUser, get_current_user
from backend.rate_limit import ScanRateLimiter
from backend.services import llm_service as llm, ocr_service as ocr

TEXT = "Learning new words makes reading enjoyable."
buffer = io.BytesIO()
fixture_image = Image.new("RGB", (2, 2), "white")
fixture_image.putpixel((0, 0), (0, 0, 0))
fixture_image.save(buffer, format="PNG")
PNG = buffer.getvalue()
ITEM = {"lemma": "learn", "surface_form": "Learning", "reading": None, "context_meaning": "학습", "example_sentence": TEXT, "source_context": TEXT}
GENERATED = {"extracted_text": TEXT, "vocabulary": [ITEM], "metadata": {"model": "test-model", "prompt_version": "miri-vocab-1.1.1", "source_language": "en", "meaning_language": "ko", "level": "beginner", "requested_word_count": 10}}


@pytest.fixture
def client(monkeypatch):
    async def authenticated():
        return AuthenticatedUser("00000000-0000-4000-8000-000000000001", "test-token")
    main.app.dependency_overrides[get_current_user] = authenticated
    monkeypatch.setattr(main.app.state, "scan_limiter", ScanRateLimiter(limit=100))
    monkeypatch.setattr(main, "extract_text_from_image", AsyncMock(return_value=ocr.OCRResult(TEXT)))
    monkeypatch.setattr(main, "generate_vocabulary", AsyncMock(return_value=GENERATED))
    from backend.services import reading_service
    monkeypatch.setattr(reading_service, "summarize_text", AsyncMock(return_value={
        "summary": "학습은 읽기에 도움이 됩니다.", "summary_points": [{"text": "학습은 읽기에 도움이 됩니다.", "source_ids": ["p1"]}],
        "source_segments": [{"source_id": "p1", "text": TEXT}], "warnings": [],
        "metadata": {"status": "ok", "target_language": "ko"},
    }))
    try:
        with TestClient(main.app) as client:
            yield client
    finally:
        main.app.dependency_overrides.pop(get_current_user, None)


def test_entry_points_and_defaults(client):
    assert client.get("/openapi.json").status_code == 200
    response = client.post("/api/v1/scan", files={"file": ("book.png", PNG, "image/png")})
    assert response.status_code == 200
    data = response.json()['data']
    assert data['vocabulary'] == GENERATED['vocabulary']
    assert data['extracted_text'] == TEXT
    assert data['summary_metadata']['status'] == 'ok'
    assert data['metadata']['include_summary'] is True
    main.generate_vocabulary.assert_awaited_once_with(TEXT, "초급", 10, source_language="en", meaning_language="ko", allow_empty=True)


@pytest.mark.parametrize("data", [{"level": "invalid"}, {"word_count": 0}, {"word_count": 21}, {"word_count": "abc"}])
def test_invalid_form(client, data):
    assert client.post("/api/v1/scan", files={"file": ("x.png", PNG, "image/png")}, data=data).status_code == 422
    main.extract_text_from_image.assert_not_awaited()


@pytest.mark.parametrize("body,mime,code", [(b"", "image/png", 422), (b"x", "text/plain", 415), (b"x" * 17, "image/png", 413)])
def test_bad_upload(client, monkeypatch, body, mime, code):
    monkeypatch.setattr(main, "MAX_FILE_SIZE", 16)
    assert client.post("/api/v1/scan", files={"file": ("x", body, mime)}).status_code == code
    main.extract_text_from_image.assert_not_awaited()


def test_upload_boundary_and_parameters(client, monkeypatch):
    monkeypatch.setattr(main, "MAX_FILE_SIZE", len(PNG))
    response = client.post("/api/v1/scan", files={"file": ("x", PNG, "image/png")}, data={"level": "고급", "word_count": 1})
    assert response.status_code == 200
    main.generate_vocabulary.assert_awaited_once_with(TEXT, "고급", 1, source_language="en", meaning_language="ko", allow_empty=True)


@pytest.mark.parametrize("code", [422, 502, 504])
def test_service_error_preserved(client, code):
    main.extract_text_from_image.side_effect = HTTPException(code, "failure")
    assert client.post("/api/v1/scan", files={"file": ("x", PNG, "image/png")}).status_code == code
    main.generate_vocabulary.assert_not_awaited()


@pytest.mark.parametrize("value", [None, "garbage", '{}', '[1]', '[{"word":"x"}]'])
def test_llm_invalid_content(mock_upstream, value):
    mock_upstream(lambda request: httpx.Response(200, json={"model": "test-model", "stop_reason": "end_turn", "content": [{"type": "text", "text": value}]}))
    with pytest.raises(HTTPException) as error:
        asyncio.run(llm.generate_vocabulary(TEXT, "초급", 1))
    assert error.value.status_code == 502


@pytest.fixture
def mock_upstream(monkeypatch):
    factory = httpx.AsyncClient
    monkeypatch.setattr(llm, "ANTHROPIC_API_KEY", "test-key")
    monkeypatch.setattr(ocr, "AZURE_VISION_KEY", "test-key")
    monkeypatch.setattr(ocr, "AZURE_VISION_ENDPOINT", "https://ocr.test/")
    monkeypatch.setattr(asyncio, "sleep", AsyncMock())

    def install(handler):
        monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: factory(transport=httpx.MockTransport(handler), **kwargs))
    return install


def completion(items, reason="end_turn"):
    return {"model": "test-model", "stop_reason": reason, "content": [{"type": "text", "text": json.dumps({"vocabulary": items})}]}


@pytest.mark.parametrize("body,count,expected", [(completion([ITEM]), 1, 200), (completion([ITEM]), 2, 200), (completion([ITEM, ITEM]), 2, 502), (completion([]), 1, 422), ({"choices": []}, 1, 502), (completion([ITEM], "length"), 1, 502)])
def test_llm_response_validation(mock_upstream, body, count, expected):
    def handler(request):
        payload = json.loads(request.content)
        assert str(request.url) == "https://api.anthropic.com/v1/messages"
        assert request.headers["x-api-key"] == "test-key"
        assert request.headers["anthropic-version"] == "2023-06-01"
        assert "response_format" not in payload
        assert "output_config" in payload
        assert [message["role"] for message in payload["messages"]] == ["user"]
        return httpx.Response(200, json=body)
    mock_upstream(handler)
    if expected == 200:
        assert asyncio.run(llm.generate_vocabulary(TEXT, "초급", count))["vocabulary"] == [ITEM]
    else:
        with pytest.raises(HTTPException) as error:
            asyncio.run(llm.generate_vocabulary(TEXT, "초급", count))
        assert error.value.status_code == expected


@pytest.mark.parametrize("service", [ocr.extract_text_from_image, llm.generate_vocabulary])
@pytest.mark.parametrize("failure,expected", [(429, 502), (500, 502), ("timeout", 504), ("connection", 502)])
def test_upstream_failures(mock_upstream, service, failure, expected):
    def handler(request):
        if failure == "timeout":
            raise httpx.ReadTimeout("timeout", request=request)
        if failure == "connection":
            raise httpx.ConnectError("offline", request=request)
        return httpx.Response(failure)
    mock_upstream(handler)
    args = (b"image",) if service is ocr.extract_text_from_image else (TEXT, "초급", 1)
    with pytest.raises(HTTPException) as error:
        asyncio.run(service(*args))
    assert error.value.status_code == expected


@pytest.mark.parametrize("result,expected", [
    ({"status": "succeeded", "analyzeResult": {"readResults": [{"width": 1000, "height": 1000, "lines": [{"text": TEXT, "boundingBox": [100,200,900,200,900,220,100,220]}]}]}}, 200),
    ({"status": "succeeded", "analyzeResult": {"readResults": []}}, 422),
    ({"status": "succeeded"}, 502),
    ({"status": "failed"}, 502),
    ({"status": "running"}, 504),
    ([], 502),
])
def test_ocr_polling(mock_upstream, result, expected):
    calls = []
    def handler(request):
        calls.append(request.method)
        if request.method == "POST":
            assert request.url.path == "/vision/v3.2/read/analyze"
            return httpx.Response(202, headers={"Operation-Location": "https://ocr.test/result"})
        return httpx.Response(200, json=result)
    mock_upstream(handler)
    if expected == 200:
        assert asyncio.run(ocr.extract_text_from_image(b"image")).text == TEXT
    else:
        with pytest.raises(HTTPException) as error:
            asyncio.run(ocr.extract_text_from_image(b"image"))
        assert error.value.status_code == expected
    assert calls.count("POST") == 1


@pytest.mark.parametrize("location", [None, "https://other.test/result", "http://ocr.test/result"])
def test_ocr_rejects_invalid_operation_url(mock_upstream, location):
    def handler(request):
        assert request.method == "POST"
        return httpx.Response(202, headers={"Operation-Location": location} if location else {})
    mock_upstream(handler)
    with pytest.raises(HTTPException) as error:
        asyncio.run(ocr.extract_text_from_image(b"image"))
    assert error.value.status_code == 502
