import asyncio
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from backend.services import text_service, reading_service
from backend.services.text_cache import TextCache
from backend.services.db_service import Database
from backend.auth import AuthenticatedUser
from ai import text_tools as ai
from tests.test_backend import client, mock_upstream, GENERATED  # noqa: F401
from tests.test_summary_api import TEXT, completion, output

PAGE = '00000000-0000-4000-8000-000000000099'


@pytest.fixture
def db(monkeypatch):
    monkeypatch.setenv('SUPABASE_URL', 'https://example.supabase.co')
    monkeypatch.setenv('SUPABASE_PUBLISHABLE_KEY', 'public-test-key')
    page = AsyncMock(return_value={'language': 'en', 'confirmed_text': TEXT})
    rpc = AsyncMock(side_effect=[
        [{'cache_hit': False, 'target_language': 'ko'}],
        [{'result_id': PAGE, 'is_new': True}],
    ])
    monkeypatch.setattr(Database, 'get_page', page)
    monkeypatch.setattr(Database, 'rpc', rpc)
    return page, rpc


@pytest.mark.parametrize('task,path', [('summarize', 'summary'), ('translate', 'translation')])
def test_miss_saves_then_hit_skips_llm(client, monkeypatch, db, task, path):
    page, rpc = db
    raw = output() if task == 'summarize' else {'summary_points': [], 'warnings': [],
        'translation_segments': [{'source_id': 'p1', 'text': '도서관에 갔다.'}, {'source_id': 'p2', 'text': '책을 빌렸다.'}]}
    llm = AsyncMock(return_value=completion(raw))
    monkeypatch.setattr(text_service.llm_service, 'message', llm)
    body = {'text': TEXT, 'source_language': 'en', 'page_id': PAGE}
    first = client.post('/api/v1/text/'+path, json=body)
    assert first.status_code == 200, first.text
    lookup = rpc.await_args_list[0].args[1]
    save = rpc.await_args_list[1].args[1]
    assert lookup['p_llm_model'] == save['p_llm_model']  # requested model is a stable key
    assert save['p_details']['metadata']['model'] == 'actual-summary-model'
    assert save['p_prompt_version'] == ai.PROMPT_VERSION + '-lang1'
    assert save['p_task'] == task and save['p_status'] == 'ok'
    assert save['p_translation' if task == 'summarize' else 'p_summary'] is None
    rpc.side_effect = None
    rpc.return_value = [{'cache_hit': True, 'result_id': PAGE,
        'summary': save['p_summary'], 'translation': save['p_translation'],
        'status': save['p_status'], 'details': save['p_details'], 'target_language': 'ko'}]
    second = client.post('/api/v1/text/'+path, json=body)
    assert second.status_code == 200, second.text
    assert second.json()['data']['metadata']['api_called'] is False
    assert second.json()['data']['metadata']['cache_hit'] is True
    assert llm.await_count == 1


@pytest.mark.parametrize('failure', ['owner', 'text', 'language'])
def test_bad_page_never_calls_llm(client, monkeypatch, db, failure):
    page, rpc = db
    if failure == 'owner':
        page.side_effect = HTTPException(404, 'not found')
    else:
        page.return_value = {'language': 'ja' if failure == 'language' else 'en',
                             'confirmed_text': 'different' if failure == 'text' else TEXT}
    llm = AsyncMock(); monkeypatch.setattr(text_service.llm_service, 'message', llm)
    r = client.post('/api/v1/text/summary', json={'text': TEXT, 'source_language': 'en', 'page_id': PAGE})
    assert r.status_code == (404 if failure == 'owner' else 422)
    llm.assert_not_awaited(); rpc.assert_not_awaited()


@pytest.mark.parametrize('status', ['error', 'disabled', 'no_text', 'ok', 'needs_review'])
def test_pipeline_save_uses_summary_status_not_vocabulary(db, status):
    _, rpc = db
    rpc.side_effect = None; rpc.return_value = [{'result_id': PAGE, 'is_new': True}]
    cache = TextCache(AuthenticatedUser('user', 'jwt'), PAGE, model='haiku', task='summarize', target_language='ko')
    data = {'metadata': {'status': 'error' if status == 'ok' else 'ok'},
            'summary_metadata': {'status': status}, 'summary': '요약',
            'summary_points': [], 'summary_source_segments': [], 'summary_warnings': []}
    asyncio.run(cache.save(data))
    if status in ('ok', 'needs_review'):
        payload = rpc.await_args.args[1]
        assert payload['p_status'] == status
        assert 'summary_metadata' in payload['p_details']
    else:
        rpc.assert_not_awaited()


def test_failed_generation_is_not_saved(client, monkeypatch, db):
    _, rpc = db
    monkeypatch.setattr(text_service.llm_service, 'message', AsyncMock(side_effect=HTTPException(504, 'timeout')))
    r = client.post('/api/v1/text/summary', json={'text': TEXT, 'source_language': 'en', 'page_id': PAGE})
    assert r.status_code == 504
    assert rpc.await_count == 1


def test_cache_failure_does_not_start_paid_call(client, monkeypatch, db):
    _, rpc = db; rpc.side_effect = HTTPException(503, 'DB unavailable')
    llm = AsyncMock(); monkeypatch.setattr(text_service.llm_service, 'message', llm)
    r = client.post('/api/v1/text/summary', json={'text': TEXT, 'source_language': 'en', 'page_id': PAGE})
    assert r.status_code == 503
    llm.assert_not_awaited()


def test_reading_pipeline_saves_summary_namespace(db, monkeypatch):
    page, rpc = db
    page.return_value = {'language': 'en', 'confirmed_text': GENERATED['extracted_text']}
    monkeypatch.setattr(reading_service, 'summarize_text', AsyncMock(return_value={
        'summary': '요약', 'summary_points': [{'text': '요약', 'source_ids': ['p1']}],
        'source_segments': ai.segment_text(GENERATED['extracted_text']), 'warnings': [],
        'metadata': {'status': 'needs_review', 'model': 'actual-model'}}))
    data = asyncio.run(reading_service.attach_summary({**GENERATED, 'metadata': {'status': 'no_candidates'}},
        include_summary=True, source_language='en', meaning_language='ko', timeout_seconds=45,
        user=AuthenticatedUser('user', 'jwt'), page_id=PAGE))
    assert data['summary_metadata']['status'] == 'needs_review'
    payload = rpc.await_args_list[1].args[1]
    assert payload['p_status'] == 'needs_review'
    assert payload['p_details']['summary_points'] == data['summary_points']
    assert 'summary_source_segments' in payload['p_details']
