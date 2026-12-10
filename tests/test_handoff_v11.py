import asyncio
import json
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import HTTPException

from backend import db_routes, main
from backend.services import llm_service as llm
from tests.test_backend import ITEM, TEXT, GENERATED, PNG, client, completion, mock_upstream  # noqa: F401
from tests.test_db_api import PAGE, GEN, LIST, SETTINGS, api, database  # noqa: F401


def test_scan_passes_requested_languages(client):
    response = client.post('/api/v1/scan', files={'file': ('x.png', PNG, 'image/png')},
                           data={'source_language': 'ja', 'meaning_language': 'en', 'level': '중급', 'word_count': 2})
    assert response.status_code == 200
    main.generate_vocabulary.assert_awaited_once_with(TEXT, '중급', 2, source_language='ja', meaning_language='en', allow_empty=True)


def test_generation_metadata_tracks_actual_model_and_exact_settings(mock_upstream):
    def handler(request):
        payload = json.loads(request.content)
        prompt = json.loads(payload['messages'][0]['content'])
        assert prompt['level'] == 'intermediate'
        assert prompt['meaning_language'] == 'en'
        assert prompt['word_count'] == 3
        return httpx.Response(200, json=completion([ITEM]))
    mock_upstream(handler)
    result = asyncio.run(llm.generate_vocabulary(TEXT, '중급', 3, meaning_language='en'))
    assert result['metadata']['model'] == 'test-model'
    assert result['metadata']['requested_word_count'] == 3
    assert result['metadata']['level'] == 'intermediate'
    assert result['metadata']['meaning_language'] == 'en'
    assert result['metadata']['prompt_version'] == 'miri-vocab-1.1.1'


@pytest.mark.parametrize('status,code', [('pass', None), ('fail', 422), ('uncertain', 422)])
def test_server_review_policy(mock_upstream, status, code):
    mock_upstream(lambda request: httpx.Response(200, json={'model': 'review-model', 'stop_reason': 'end_turn',
        'content': [{'type': 'text', 'text': json.dumps({'results': [{'item_index': 0, 'status': status, 'reason': 'test judgment'}]})}]}))
    if code:
        with pytest.raises(HTTPException) as error:
            asyncio.run(llm.require_valid_meanings(GENERATED))
        assert error.value.status_code == code
    else:
        asyncio.run(llm.require_valid_meanings(GENERATED))


@pytest.mark.parametrize('failure', ['timeout', 'bad_json', 'missing_items', 'unauthorized'])
def test_review_errors_are_never_pass(mock_upstream, failure):
    def handler(request):
        if failure == 'timeout':
            raise httpx.ReadTimeout('private provider detail', request=request)
        if failure == 'unauthorized':
            return httpx.Response(401)
        text = 'not json' if failure == 'bad_json' else '{"results": []}'
        return httpx.Response(200, json={'model': 'review-model', 'stop_reason': 'end_turn', 'content': [{'type': 'text', 'text': text}]})
    mock_upstream(handler)
    with pytest.raises(HTTPException) as error:
        asyncio.run(llm.require_valid_meanings(GENERATED))
    assert error.value.status_code in {502, 504}
    assert 'private' not in str(error.value.detail)


def test_modified_confirmed_text_blocks_review_before_billing(mock_upstream):
    mock_upstream(lambda request: pytest.fail('No review of ungrounded content'))
    with pytest.raises(HTTPException) as error:
        asyncio.run(llm.require_valid_meanings({**GENERATED, 'extracted_text': 'A different sentence.'}))
    assert error.value.status_code == 422


@pytest.mark.parametrize('cached', [False, True])
@pytest.mark.parametrize('invalid', [False, True])
@pytest.mark.parametrize('rejected', [False, True])
def test_creation_checks_grounding_before_meaning_review(api, database, monkeypatch, cached, invalid, rejected):
    entry = {key: value for key, value in ITEM.items() if key != 'source_context'}
    bad = dict(entry, example_sentence='Not in the original.')
    selected = bad if invalid else entry
    writes = []
    def handler(request):
        path = request.url.path
        if path.endswith('/source_pages'):
            return httpx.Response(200, json=[{'language': 'en', 'confirmed_text': TEXT}])
        if path.endswith('/get_cached_generation'):
            return httpx.Response(200, json=[{'cache_hit': cached, 'generation_id': GEN if cached else None,
                'entries': [{**selected, 'in_source': True, 'meaning_check': 'unchecked'}] if cached else None,
                'language': 'en', 'meaning_language': 'ko', 'level': 'beginner', 'requested_count': 10}])
        assert path.endswith('/create_vocab_list')
        writes.append(json.loads(request.content))
        return httpx.Response(200, json=[{'list_id': LIST, 'generation_id': GEN, 'entry_count': 1, 'cache_hit': cached}])
    database(handler)
    model = AsyncMock(side_effect=HTTPException(422, 'Review rejected') if rejected else None)
    monkeypatch.setattr(db_routes, 'require_valid_meanings', model)
    # On a cache hit the submitted good entries must not hide a bad cached entry.
    response = api.post(f'/api/v1/pages/{PAGE}/vocabulary', json={**SETTINGS, 'entries': [entry if cached else selected]})
    assert response.status_code == (422 if invalid or rejected else 200)
    assert len(writes) == (0 if invalid or rejected else 1)
    assert model.await_count == (0 if invalid else 1)


def test_conflicting_source_context_is_rejected(api, database):
    database(lambda request: pytest.fail('Invalid mapping must not call DB'))
    response = api.post(f'/api/v1/pages/{PAGE}/vocabulary', json={**SETTINGS, 'entries': [{**ITEM, 'source_context': 'Different'}]})
    assert response.status_code == 422
