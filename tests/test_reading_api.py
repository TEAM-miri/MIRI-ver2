import asyncio
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from backend import main
from backend.services import reading_service, llm_service
from tests.test_backend import client, mock_upstream, GENERATED, PNG, TEXT  # noqa: F401


@pytest.mark.parametrize('code', [422, 500, 502, 504])
def test_summary_failure_keeps_vocabulary(client, monkeypatch, code):
    monkeypatch.setattr(reading_service, 'summarize_text', AsyncMock(side_effect=HTTPException(code, 'private upstream detail')))
    r = client.post('/api/v1/scan', files={'file': ('p.png', PNG, 'image/png')})
    assert r.status_code == 200
    data = r.json()['data']
    assert data['vocabulary'] == GENERATED['vocabulary']
    assert data['summary'] is None
    assert data['summary_metadata']['status'] == 'error'
    assert 'private' not in r.text


def test_disable_summary_skips_paid_request(client):
    r = client.post('/api/v1/scan', files={'file': ('p.png', PNG, 'image/png')}, data={'include_summary': 'false'})
    assert r.status_code == 200
    assert r.json()['data']['summary_metadata']['status'] == 'disabled'
    assert r.json()['data']['metadata']['include_summary'] is False
    reading_service.summarize_text.assert_not_awaited()
    assert main.generate_vocabulary.await_args.kwargs['allow_empty'] is False


def test_no_vocabulary_can_still_return_summary(client):
    main.generate_vocabulary.return_value = {**GENERATED, 'vocabulary': [],
        'metadata': {**GENERATED['metadata'], 'status': 'no_candidates'}}
    r = client.post('/api/v1/scan', files={'file': ('p.png', PNG, 'image/png')})
    assert r.status_code == 200
    data = r.json()['data']
    assert data['vocabulary'] == []
    assert data['summary']
    assert data['metadata']['status'] == 'no_candidates'


@pytest.mark.parametrize('budget', [-1, 0.001])
def test_summary_budget_preserves_completed_work(monkeypatch, budget):
    async def slow(*args, **kwargs):
        await asyncio.sleep(1)
        pytest.fail('Summary must be cancelled at its deadline')
    summary = AsyncMock(side_effect=slow)
    monkeypatch.setattr(reading_service, 'summarize_text', summary)
    data = asyncio.run(reading_service.attach_summary(GENERATED, include_summary=True,
        source_language='en', meaning_language='ko', timeout_seconds=budget))
    assert data['vocabulary'] == GENERATED['vocabulary']
    assert data['summary_metadata']['error_code'] == 'TEXT_TIMEOUT'
    if budget < 0:
        summary.assert_not_awaited()


def test_summary_uses_requested_meaning_language(client):
    r = client.post('/api/v1/scan', files={'file': ('p.png', PNG, 'image/png')},
                    data={'source_language': 'ja', 'meaning_language': 'en', 'level': 'intermediate'})
    assert r.status_code == 200
    reading_service.summarize_text.assert_awaited_once_with(TEXT, source_language='ja', target_language='en')


@pytest.mark.parametrize('level', ['N3', 'Intermediate', ' intermediate '])
def test_invalid_common_level_never_calls_ai(client, level):
    assert client.post('/api/v1/scan', files={'file': ('p.png', PNG, 'image/png')}, data={'level': level}).status_code == 422
    main.generate_vocabulary.assert_not_awaited()


def test_all_common_levels_preserved_in_generation(mock_upstream):
    import httpx
    from tests.test_backend import completion, ITEM
    mock_upstream(lambda request: httpx.Response(200, json=completion([ITEM])))
    for level in ['beginner', 'intermediate', 'advanced']:
        result = asyncio.run(llm_service.generate_vocabulary(TEXT, level, 2))
        assert result['metadata']['level'] == level
        assert result['metadata']['requested_word_count'] == 2
        assert result['metadata']['prompt_version'] == 'miri-vocab-1.1.1'
