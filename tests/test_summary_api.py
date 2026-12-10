import json

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend.rate_limit import ScanRateLimiter
from tests.test_backend import client, mock_upstream  # noqa: F401

URL = '/api/v1/text/summary'
TEXT = 'She visited the library.\n\nShe borrowed a book.'
BODY = {'text': TEXT, 'source_language': 'en'}


def completion(data, stop='end_turn'):
    return {'model': 'actual-summary-model', 'stop_reason': stop,
            'content': [{'type': 'text', 'text': json.dumps(data)}]}


def output():
    return {'translation_segments': [], 'summary_points': [
        {'text': '그녀는 도서관에서 책을 빌렸다.', 'source_ids': ['p1', 'p2']}], 'warnings': []}


@pytest.mark.parametrize('correct_on_retry', [True, False])
def test_wrong_language_retries_once_then_rejects(client, monkeypatch, correct_on_retry):
    from unittest.mock import AsyncMock
    from backend.services import text_service
    wrong = output()
    wrong['summary_points'][0]['text'] = 'She borrowed a book at the library.'
    message = AsyncMock(side_effect=[completion(wrong), completion(output() if correct_on_retry else wrong)])
    monkeypatch.setattr(text_service.llm_service, 'message', message)
    response = client.post(URL, json=BODY)
    assert response.status_code == (200 if correct_on_retry else 502)
    assert message.await_count == 2
    assert 'Korean' in message.await_args.args[0]['system']


def test_summary_contract_and_reuses_text(client, mock_upstream):
    calls = []
    def handler(request):
        payload = json.loads(request.content)
        prompt = json.loads(payload['messages'][0]['content'])
        assert prompt['task'] == 'summarize'
        assert prompt['target_language'] == 'ko'
        assert [s['text'] for s in prompt['segments']] == TEXT.split('\n\n')
        calls.append(request)
        return httpx.Response(200, json=completion(output()))
    mock_upstream(handler)
    response = client.post(URL, json=BODY)
    assert response.status_code == 200
    data = response.json()['data']
    assert data['summary'] == output()['summary_points'][0]['text']
    assert data['summary_points'][0]['source_ids'] == ['p1', 'p2']
    assert data['metadata']['model'] == 'actual-summary-model'
    assert data['metadata']['prompt_version'] == 'miri-text-1.0.0'
    assert data['metadata']['summary_scope'] == 'provided_excerpt_only'
    assert response.headers['x-request-id']
    assert len(calls) == 1


@pytest.mark.parametrize('changes', [
    {'text': ''}, {'text': '  \n '}, {'text': 'x' * 12001}, {'text': 12},
    {'source_language': 'fr'}, {'target_language': 'de'}, {'task': 'translate'}, {'model': 'client-model'},
])
def test_invalid_summary_input_is_not_billed(client, mock_upstream, changes):
    mock_upstream(lambda request: pytest.fail('Invalid input must not call provider'))
    assert client.post(URL, json={**BODY, **changes}).status_code == 422


@pytest.mark.parametrize('problem', ['missing_ref', 'duplicate_ref', 'too_many', 'empty', 'translation', 'bad_stop'])
def test_invalid_summary_provider_output_is_502(client, mock_upstream, problem):
    data = output()
    if problem == 'missing_ref': data['summary_points'][0]['source_ids'] = ['p99']
    if problem == 'duplicate_ref': data['summary_points'][0]['source_ids'] = ['p1', 'p1']
    if problem == 'too_many': data['summary_points'] *= 4
    if problem == 'empty': data['summary_points'] = []
    if problem == 'translation': data['translation_segments'] = [{'source_id': 'p1', 'text': 'Unexpected'}]
    mock_upstream(lambda request: httpx.Response(200, json=completion(data, {} if problem == 'bad_stop' else 'end_turn')))
    assert client.post(URL, json=BODY).status_code == 502


def test_warning_only_is_not_a_successful_summary(client, mock_upstream):
    mock_upstream(lambda request: httpx.Response(200, json=completion({
        'translation_segments': [], 'summary_points': [], 'warnings': ['본문이 불명확합니다.']})))
    response = client.post(URL, json=BODY)
    assert response.status_code == 200
    data = response.json()['data']
    assert data['summary'] is None
    assert data['metadata']['status'] == 'needs_review'
    assert data['warnings']


@pytest.mark.parametrize('failure,expected', [('timeout', 504), ('http', 502), ('json', 502)])
def test_provider_failure_does_not_retry(client, mock_upstream, failure, expected):
    calls = []
    def handler(request):
        calls.append(request)
        if failure == 'timeout': raise httpx.ReadTimeout('private', request=request)
        if failure == 'json': return httpx.Response(200, text='private')
        return httpx.Response(429, text='private')
    mock_upstream(handler)
    response = client.post(URL, json=BODY)
    assert response.status_code == expected
    assert 'private' not in response.text
    assert len(calls) == 1


def test_summary_requires_login(mock_upstream):
    mock_upstream(lambda request: pytest.fail('Missing auth must not call provider'))
    with TestClient(app) as api:
        assert api.post(URL, json=BODY).status_code == 401


def test_summary_uses_shared_quota(client, mock_upstream, monkeypatch):
    monkeypatch.setattr(app.state, 'scan_limiter', ScanRateLimiter(limit=1))
    mock_upstream(lambda request: httpx.Response(200, json=completion(output())))
    assert client.post(URL, json=BODY).status_code == 200
    response = client.post(URL, json=BODY)
    assert response.status_code == 429
    assert response.headers['retry-after']


def test_summary_body_size_limit(client, mock_upstream):
    mock_upstream(lambda request: pytest.fail('Oversized input must not call provider'))
    assert client.post(URL, content=b'{}', headers={'content-length': str(2 * 1024 * 1024 + 1),
                                                'content-type': 'application/json'}).status_code == 413
