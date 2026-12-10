import asyncio
import io
import json

import httpx
import pytest
from fastapi import HTTPException
from PIL import Image

from backend.services import image_validation, llm_service as llm
from tests.test_backend import ITEM, TEXT, PNG, client, completion, mock_upstream  # noqa: F401


@pytest.mark.parametrize("status", [400, 401, 403, 404, 422])
def test_permanent_claude_errors_are_not_retried(mock_upstream, status):
    calls = []
    def handler(request):
        calls.append(request)
        return httpx.Response(status)
    mock_upstream(handler)
    with pytest.raises(HTTPException) as error:
        asyncio.run(llm.generate_vocabulary(TEXT, "초급", 1))
    assert error.value.status_code == 502
    assert len(calls) == 1


@pytest.mark.parametrize("body", [
    {"stop_reason": "max_tokens", "content": [{"type": "text", "text": "{}"}]},
    {"stop_reason": "refusal", "content": []},
    {"stop_reason": "end_turn", "content": []},
    {"stop_reason": "end_turn", "content": [{"type": "tool_use"}]},
    {"stop_reason": "end_turn", "content": [{"type": "text", "text": None}]},
    {"stop_reason": "end_turn", "content": "invalid"},
])
def test_invalid_claude_content(mock_upstream, body):
    mock_upstream(lambda request: httpx.Response(200, json=body))
    with pytest.raises(HTTPException) as error:
        asyncio.run(llm.generate_vocabulary(TEXT, "초급", 1))
    assert error.value.status_code == 502


def test_claude_multiple_text_blocks_and_configured_model(mock_upstream, monkeypatch):
    monkeypatch.setenv("ANTHROPIC_MODEL", "test-configured-model")
    content = json.dumps({"vocabulary": [ITEM]})
    def handler(request):
        assert json.loads(request.content)["model"] == "test-configured-model"
        return httpx.Response(200, json={"model": "actual-model", "stop_reason": "end_turn", "content": [
            {"type": "thinking", "thinking": "ignored"},
            {"type": "text", "text": content[:20]},
            {"type": "text", "text": content[20:]},
        ]})
    mock_upstream(handler)
    assert asyncio.run(llm.generate_vocabulary(TEXT, "초급", 1))["vocabulary"] == [ITEM]


def test_claude_overloaded_is_not_automatically_retried(mock_upstream):
    calls = []
    def handler(request):
        calls.append(request)
        return httpx.Response(529) if len(calls) == 1 else httpx.Response(200, json=completion([ITEM]))
    mock_upstream(handler)
    with pytest.raises(HTTPException) as error:
        asyncio.run(llm.generate_vocabulary(TEXT, "초급", 1))
    assert error.value.status_code == 502
    assert len(calls) == 1


@pytest.mark.parametrize("items", [
    [{**ITEM, "surface_form": "invented"}],
    [{**ITEM, "example_sentence": "Learning is completely different here."}],
    [{**ITEM, "surface_form": "read"}],  # Does not match the surface form 'reading'.
    [ITEM, {"word": "words", "meaning": "단어들", "example": TEXT}],
])
def test_ungrounded_or_excess_results_rejected(mock_upstream, items):
    mock_upstream(lambda request: httpx.Response(200, json=completion(items)))
    with pytest.raises(HTTPException) as error:
        asyncio.run(llm.generate_vocabulary(TEXT, "초급", 1))
    assert error.value.status_code == 502


def test_source_quote_must_match_exactly(mock_upstream):
    mock_upstream(lambda request: httpx.Response(200, json=completion([ITEM])))
    with pytest.raises(HTTPException) as error:
        asyncio.run(llm.generate_vocabulary(TEXT.replace(" ", "\n"), "초급", 10))
    assert error.value.status_code == 502


@pytest.mark.parametrize("data,mime,status", [(b"fake png", "image/png", 422), (PNG[:40], "image/png", 422), (PNG, "image/jpeg", 415)])
def test_invalid_images_never_reach_ocr(client, data, mime, status):
    from backend import main
    assert client.post("/api/v1/scan", files={"file": ("x", data, mime)}).status_code == status
    main.extract_text_from_image.assert_not_awaited()


@pytest.mark.parametrize("fmt,mime", [("JPEG", "image/jpeg"), ("PNG", "image/png"), ("WEBP", "image/webp")])
def test_supported_image_formats(fmt, mime):
    buffer = io.BytesIO()
    Image.new("RGB", (2, 2)).save(buffer, format=fmt)
    image_validation.validate_image(buffer.getvalue(), mime)


def test_image_pixel_limit(monkeypatch):
    monkeypatch.setattr(image_validation, "MAX_IMAGE_PIXELS", 3)
    with pytest.raises(HTTPException) as error:
        image_validation.validate_image(PNG, "image/png")
    assert error.value.status_code == 413


def test_missing_claude_key_fails_before_network(monkeypatch):
    monkeypatch.setattr(llm, "ANTHROPIC_API_KEY", None)
    with pytest.raises(HTTPException) as error:
        asyncio.run(llm.generate_vocabulary(TEXT, "초급", 1))
    assert error.value.status_code == 500
