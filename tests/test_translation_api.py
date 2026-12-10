import json

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend.rate_limit import ScanRateLimiter
from tests.test_backend import client, mock_upstream  # noqa: F401
from tests.test_summary_api import BODY, TEXT, completion

URL = '/api/v1/text/translation'


def translated():
    return {'translation_segments': [
        {'source_id': 'p1', 'text': '그녀는 도서관에 갔다.'},
        {'source_id': 'p2', 'text': '그녀는 책을 빌렸다.'}], 'summary_points': [], 'warnings': []}


def test_translation_contract(client, mock_upstream):
    def handler(request):
        prompt = json.loads(json.loads(request.content)['messages'][0]['content'])
        assert prompt['task'] == 'translate'
        assert prompt['target_language'] == 'ko'
        assert [x['text'] for x in prompt['segments']] == TEXT.split('\n\n')
        return httpx.Response(200, json=completion(translated()))
    mock_upstream(handler)
    r = client.post(URL, json=BODY)
    assert r.status_code == 200
    data = r.json()['data']
    assert data['translation'] == '그녀는 도서관에 갔다.\n\n그녀는 책을 빌렸다.'
    assert len(data['translation_segments']) == len(data['source_segments']) == 2
    assert data['metadata']['task'] == 'translate'
    assert data['metadata']['model'] == 'actual-summary-model'
    assert 'summary' not in data


@pytest.mark.parametrize('problem', ['missing', 'reordered', 'duplicate', 'invented', 'empty', 'unrequested_summary'])
def test_invalid_translation_rejected(client, mock_upstream, problem):
    data = translated()
    parts = data['translation_segments']
    if problem == 'missing': parts.pop()
    if problem == 'reordered': parts.reverse()
    if problem == 'duplicate': parts[1]['source_id'] = 'p1'
    if problem == 'invented': parts[1]['source_id'] = 'p99'
    if problem == 'empty': parts[0]['text'] = ' '
    if problem == 'unrequested_summary': data['summary_points'] = [{'text': 'extra', 'source_ids': ['p1']}]
    mock_upstream(lambda request: httpx.Response(200, json=completion(data)))
    assert client.post(URL, json=BODY).status_code == 502


def test_same_language_must_preserve_original(client, mock_upstream):
    mock_upstream(lambda request: httpx.Response(200, json=completion(translated())))
    assert client.post(URL, json={**BODY, 'target_language': 'en'}).status_code == 502
    data = translated()
    for part, text in zip(data['translation_segments'], TEXT.split('\n\n')):
        part['text'] = text
    mock_upstream(lambda request: httpx.Response(200, json=completion(data)))
    r = client.post(URL, json={**BODY, 'target_language': 'en'})
    assert r.status_code == 200
    assert r.json()['data']['translation'] == TEXT


def test_translation_preserves_warnings(client, mock_upstream):
    data = {**translated(), 'warnings': ['원문 확인 필요']}
    mock_upstream(lambda request: httpx.Response(200, json=completion(data)))
    r = client.post(URL, json=BODY)
    assert r.json()['data']['metadata']['status'] == 'needs_review'
    assert r.json()['data']['warnings'] == data['warnings']


@pytest.mark.parametrize('changes', [{'text': ' '}, {'text': 'x' * 12001}, {'text': 12}, {'source_language': 'fr'}, {'task': 'both'}])
def test_invalid_translation_input_not_billed(client, mock_upstream, changes):
    mock_upstream(lambda request: pytest.fail('Invalid input must not be billed'))
    assert client.post(URL, json={**BODY, **changes}).status_code == 422


def test_translation_requires_auth(mock_upstream):
    mock_upstream(lambda request: pytest.fail('Missing JWT'))
    with TestClient(app) as api:
        assert api.post(URL, json=BODY).status_code == 401


def test_translation_shares_quota_with_summary(client, mock_upstream, monkeypatch):
    monkeypatch.setattr(app.state, 'scan_limiter', ScanRateLimiter(limit=1))
    mock_upstream(lambda request: httpx.Response(200, json=completion(translated())))
    assert client.post(URL, json=BODY).status_code == 200
    assert client.post('/api/v1/text/summary', json=BODY).status_code == 429


@pytest.mark.parametrize('failure,code', [('timeout', 504), ('http', 502), ('json', 502)])
def test_translation_provider_failure_no_retry(client, mock_upstream, failure, code):
    calls = []
    def handler(request):
        calls.append(request)
        if failure == 'timeout': raise httpx.ReadTimeout('private', request=request)
        return httpx.Response(429 if failure == 'http' else 200, text='private')
    mock_upstream(handler)
    r = client.post(URL, json=BODY)
    assert r.status_code == code
    assert 'private' not in r.text
    assert len(calls) == 1
