import asyncio
import io
import json
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import HTTPException, UploadFile
from starlette.datastructures import Headers

from backend import main
from backend.services import llm_service as llm, ocr_service as ocr
from tests.test_backend import mock_upstream, ITEM, TEXT, completion  # noqa: F401


def test_upload_read_is_bounded_and_closed(monkeypatch):
    monkeypatch.setattr(main, "MAX_FILE_SIZE", 16)
    upload = UploadFile(io.BytesIO(b"x" * 100), headers=Headers({"content-type": "image/png"}))
    upload.read = AsyncMock(wraps=upload.read)
    with pytest.raises(HTTPException) as error:
        asyncio.run(main.process_image_to_vocabulary(upload, "초급", 1))
    assert error.value.status_code == 413
    upload.read.assert_awaited_once_with(17)
    assert upload.file.closed


@pytest.mark.parametrize("status,body,expected", [(401, b'{}', 502), (200, b'not-json', 502), (429, b'{}', 504)])
def test_ocr_poll_http_errors(mock_upstream, status, body, expected):
    methods = []
    def handler(request):
        methods.append(request.method)
        if request.method == "POST":
            return httpx.Response(202, headers={"Operation-Location": "https://ocr.test/result"})
        return httpx.Response(status, content=body)
    mock_upstream(handler)
    with pytest.raises(HTTPException) as error:
        asyncio.run(ocr.extract_text_from_image(b"x"))
    assert error.value.status_code == expected
    assert methods.count("POST") == 1


def test_llm_oversized_input_does_not_call_provider(mock_upstream):
    def handler(request):
        pytest.fail("Oversized text must not reach provider")
    mock_upstream(handler)
    with pytest.raises(HTTPException) as error:
        asyncio.run(llm.generate_vocabulary("a" * 15001, "초급", 1))
    assert error.value.status_code == 422


def test_llm_throttle_is_not_automatically_retried(mock_upstream):
    calls = []
    def handler(request):
        calls.append(request)
        if len(calls) == 1:
            return httpx.Response(429)
        return httpx.Response(200, json=completion([ITEM]))
    mock_upstream(handler)
    with pytest.raises(HTTPException) as error:
        asyncio.run(llm.generate_vocabulary(TEXT, "초급", 1))
    assert error.value.status_code == 502
    assert len(calls) == 1


def test_ocr_submission_retry_recovers(mock_upstream):
    posts = []
    def handler(request):
        if request.method == "POST":
            posts.append(request)
            if len(posts) == 1:
                return httpx.Response(429)
            return httpx.Response(202, headers={"Operation-Location": "https://ocr.test/result"})
        return httpx.Response(200, json={"status": "succeeded", "analyzeResult": {"readResults": [{"width": 1000, "height": 1000, "lines": [{"text": TEXT, "boundingBox": [100,200,900,200,900,220,100,220]}]}]}})
    mock_upstream(handler)
    assert asyncio.run(ocr.extract_text_from_image(b"x")).text == TEXT
    assert len(posts) == 2
