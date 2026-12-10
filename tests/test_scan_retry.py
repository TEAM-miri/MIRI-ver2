import pytest
from fastapi import HTTPException

from backend import main
from backend.auth import AuthenticatedUser, get_current_user
from backend.services.ocr_cache import OCRCache
from backend.services.ocr_service import OCRResult
from tests.test_backend import client, mock_upstream, PNG, GENERATED  # noqa: F401


def test_ocr_cache_is_user_scoped_expires_and_is_bounded():
    now = [0]
    cache = OCRCache(ttl=5, capacity=2, per_user=1, clock=lambda: now[0])
    key = cache.key('a', b'photo')
    cache.put(key, OCRResult('first'))
    assert cache.get(cache.key('b', b'photo')) is None
    assert cache.get(cache.key('a', b'changed')) is None
    assert cache.get(key).text == 'first'
    cache.put(cache.key('a', b'new'), OCRResult('second'))
    assert cache.get(key) is None
    cache.put(cache.key('b', b'photo'), OCRResult('third'))
    cache.put(cache.key('c', b'photo'), OCRResult('fourth'))
    assert cache.get(cache.key('a', b'new')) is None
    now[0] = 5
    assert cache.get(cache.key('c', b'photo')) is None
    assert not cache._items


def scan(client, **data):
    return client.post('/api/v1/scan', files={'file': ('x.png', PNG, 'image/png')},
                       data={'include_summary': 'false', **data})


def test_failed_ai_retry_reuses_ocr_but_uses_current_settings(client):
    main.generate_vocabulary.side_effect = [HTTPException(502, 'failure'), GENERATED]
    assert scan(client).status_code == 502
    assert scan(client, level='고급', word_count='1').status_code == 200
    assert main.extract_text_from_image.await_count == 1
    assert main.generate_vocabulary.await_count == 2
    assert main.generate_vocabulary.call_args.args[1:] == ('고급', 1)


def test_failed_ocr_is_not_cached(client):
    main.extract_text_from_image.side_effect = [HTTPException(422, 'retake'), OCRResult(GENERATED['extracted_text'])]
    assert scan(client).status_code == 422
    assert scan(client).status_code == 200
    assert main.extract_text_from_image.await_count == 2


def test_other_user_does_not_reuse_ocr(client):
    assert scan(client).status_code == 200
    main.app.dependency_overrides[get_current_user] = lambda: AuthenticatedUser(
        '00000000-0000-4000-8000-000000000009', 'other-token')
    assert scan(client).status_code == 200
    assert main.extract_text_from_image.await_count == 2


def test_expired_retry_calls_ocr_again(client, monkeypatch):
    now = [0]
    monkeypatch.setattr(main.app.state, 'ocr_cache', OCRCache(ttl=5, clock=lambda: now[0]))
    assert scan(client).status_code == 200
    now[0] = 5
    assert scan(client).status_code == 200
    assert main.extract_text_from_image.await_count == 2


def test_cancelled_ai_keeps_successful_ocr_for_manual_retry(client):
    # The cached value is committed before starting the downstream AI call.
    import asyncio
    from concurrent.futures import CancelledError
    main.generate_vocabulary.side_effect = [asyncio.CancelledError(), GENERATED]
    with pytest.raises(CancelledError):
        scan(client)
    assert scan(client).status_code == 200
    assert main.extract_text_from_image.await_count == 1


def test_summary_retry_after_scan_failure_does_not_repeat_ocr_or_vocabulary(client, mock_upstream, monkeypatch):
    import json
    import httpx
    from unittest.mock import AsyncMock
    from backend.services import reading_service

    monkeypatch.setattr(reading_service, 'summarize_text', AsyncMock(side_effect=HTTPException(504, 'timeout')))
    first = client.post('/api/v1/scan', files={'file': ('x.png', PNG, 'image/png')})
    assert first.status_code == 200
    assert first.json()['data']['summary_metadata']['status'] == 'error'
    calls = []

    def provider(request):
        prompt = json.loads(json.loads(request.content)['messages'][0]['content'])
        assert prompt['task'] == 'summarize'
        calls.append(request)
        return httpx.Response(200, json={'model': 'summary-model', 'stop_reason': 'end_turn',
            'content': [{'type': 'text', 'text': json.dumps({'translation_segments': [],
                'summary_points': [{'text': 'Reading is enjoyable.', 'source_ids': ['p1']}], 'warnings': []})}]})

    mock_upstream(provider)
    retry = client.post('/api/v1/text/summary', json={
        'text': first.json()['data']['extracted_text'], 'source_language': 'en', 'target_language': 'en'})
    assert retry.status_code == 200
    assert retry.json()['data']['metadata']['status'] == 'ok'
    assert len(calls) == 1
    assert main.extract_text_from_image.await_count == 1
    assert main.generate_vocabulary.await_count == 1
