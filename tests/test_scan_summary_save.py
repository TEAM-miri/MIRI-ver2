import copy
import json

import httpx
import pytest

from ai import text_tools as ai
from tests.test_db_api import api, database, PAGE, HASH  # noqa: F401
from tests.test_summary_api import TEXT, output


def body():
    return {'language': 'en', 'ocr_text': TEXT, 'confirmed_text': TEXT, 'scan_summary': {
        'summary_points': output()['summary_points'],
        'summary_source_segments': ai.segment_text(TEXT), 'summary_warnings': [],
        'summary_metadata': {'schema_version': ai.SCHEMA_VERSION, 'prompt_version': ai.PROMPT_VERSION,
            'prompt_sha256': ai.PROMPT_SHA256, 'requested_model': 'test-model', 'model': 'actual-model',
            'source_language': 'en', 'target_language': 'ko', 'task': 'summarize',
            'summary_scope': 'provided_excerpt_only', 'status': 'ok', 'api_called': True,
            'llm_ms': 100, 'usage': {}}}}


@pytest.mark.parametrize('review', [False, True])
def test_page_summary_roundtrip_and_retry_without_llm(api, database, review):
    saved = []
    data = body()
    if review:
        data['scan_summary']['summary_warnings'] = ['원문 일부를 확인해 주세요.']
        data['scan_summary']['summary_metadata']['status'] = 'needs_review'
    def handler(request):
        path = request.url.path
        if path.endswith('/upsert_source_page'):
            assert 'p_scan_summary' not in json.loads(request.content)
            return httpx.Response(200, json=[{'page_id': PAGE, 'content_hash': HASH, 'is_new': not saved}])
        if path.endswith('/source_pages'):
            return httpx.Response(200, json=[{'language': 'en', 'confirmed_text': TEXT}])
        if path.endswith('/save_text_result'):
            payload = json.loads(request.content)
            assert payload['p_task'] == 'summarize'
            assert payload['p_llm_model'] == 'test-model'
            assert payload['p_status'] == ('needs_review' if review else 'ok')
            assert payload['p_details']['summary_metadata']['model'] == 'actual-model'
            saved.append(payload)
            return httpx.Response(200, json=[{'result_id': PAGE, 'is_new': len(saved) == 1}])
        if path.endswith('/get_cached_text_result'):
            p = saved[0]
            return httpx.Response(200, json=[{'cache_hit': True, 'result_id': PAGE,
                'target_language': 'ko', 'summary': p['p_summary'], 'translation': None,
                'status': p['p_status'], 'details': p['p_details']}])
        pytest.fail('Unexpected external request: ' + path)
    database(handler)
    for _ in range(2):
        response = api.post('/api/v1/pages', json=data)
        assert response.status_code == 200, response.text
    reopened = api.post('/api/v1/text/summary', json={'text': TEXT, 'source_language': 'en', 'page_id': PAGE})
    assert reopened.status_code == 200, reopened.text
    assert reopened.json()['data']['summary_points'] == body()['scan_summary']['summary_points']
    assert reopened.json()['data']['metadata']['cache_hit'] is True


@pytest.mark.parametrize('change', ['text', 'language', 'segments', 'reference', 'status', 'version', 'hash', 'empty', 'warning'])
def test_invalid_summary_rejected_before_write(api, database, change):
    data = body()
    s = data['scan_summary']
    if change == 'text': data['confirmed_text'] = 'Edited text.'
    if change == 'language': data['language'] = 'ja'
    if change == 'segments': s['summary_source_segments'][0]['text'] = 'Other text'
    if change == 'reference': s['summary_points'][0]['source_ids'] = ['missing']
    if change == 'status': s['summary_metadata']['status'] = 'error'
    if change == 'version': s['summary_metadata']['prompt_version'] = 'other'
    if change == 'hash': s['summary_metadata']['prompt_sha256'] = 'other'
    if change == 'empty': s['summary_points'] = []
    if change == 'warning': s['summary_warnings'] = ['warning']
    database(lambda request: pytest.fail('Invalid summary must not write'))
    assert api.post('/api/v1/pages', json=data).status_code == 422


@pytest.mark.parametrize('failure', ['save', 'conflict', 'owner'])
def test_summary_failure_is_not_reported_as_saved(api, database, failure):
    saved = {}
    def handler(request):
        path = request.url.path
        if path.endswith('/upsert_source_page'):
            return httpx.Response(200, json=[{'page_id': PAGE, 'content_hash': HASH, 'is_new': True}])
        if path.endswith('/source_pages'):
            return httpx.Response(200, json=[] if failure == 'owner' else [{'language': 'en', 'confirmed_text': TEXT}])
        if path.endswith('/save_text_result'):
            saved.update(json.loads(request.content))
            return httpx.Response(503) if failure == 'save' else httpx.Response(200, json=[{'result_id': PAGE, 'is_new': False}])
        if path.endswith('/get_cached_text_result'):
            details = copy.deepcopy(saved['p_details'])
            details['summary_points'][0]['text'] = '다른 요약'
            return httpx.Response(200, json=[{'cache_hit': True, 'result_id': PAGE, 'target_language': 'ko',
                'summary': '다른 요약', 'translation': None, 'status': 'ok', 'details': details}])
        pytest.fail(path)
    database(handler)
    response = api.post('/api/v1/pages', json=body())
    assert response.status_code == {'save': 503, 'conflict': 409, 'owner': 404}[failure], response.text
