import asyncio
import json

import httpx
import pytest
from fastapi import HTTPException

from backend.services import llm_service as llm, ollama_service as local
from tests.test_backend import ITEM, TEXT, mock_upstream  # noqa: F401


@pytest.fixture(autouse=True)
def local_config(monkeypatch):
    monkeypatch.setenv('LLM_PROVIDER', 'ollama')
    monkeypatch.setenv('OLLAMA_MODEL', 'local-test-model')
    monkeypatch.setenv('OLLAMA_BASE_URL', 'http://127.0.0.1:11434')
    monkeypatch.setenv('OLLAMA_TIMEOUT_SECONDS', '1')
    monkeypatch.setenv('OLLAMA_MAX_CONCURRENT', '1')
    monkeypatch.setenv('OLLAMA_MAX_QUEUE', '0')
    monkeypatch.setenv('OLLAMA_MAX_RETRIES', '0')


def response(**changes):
    return {'model': 'local-test-model', 'done': True, 'done_reason': 'stop',
            'message': {'role': 'assistant', 'content': json.dumps({'vocabulary': [{k: v for k, v in ITEM.items() if k not in ('source_context', 'example_sentence')} | {'sentence_id': 's1', 'pos': 'verb'}]})},
            'prompt_eval_count': 12, 'eval_count': 8, **changes}


def test_existing_vocabulary_contract_and_no_claude_key(mock_upstream, monkeypatch):
    monkeypatch.setattr(llm, 'ANTHROPIC_API_KEY', None)
    def handler(request):
        assert str(request.url) == 'http://127.0.0.1:11434/api/chat'
        assert 'x-api-key' not in request.headers
        body = json.loads(request.content)
        assert body['stream'] is False and body['think'] is False
        assert body['format']['type'] == 'object'
        assert body['messages'][0]['role'] == 'system'
        assert body['options'] == {'temperature': 0, 'num_ctx': 8192, 'num_predict': 2048}
        return httpx.Response(200, json=response())
    mock_upstream(handler)
    result = asyncio.run(llm.generate_vocabulary(TEXT, '초급', 1))
    assert result['vocabulary'] == [ITEM | {'pos': 'verb', 'source_offset': 0, 'in_source': True}]
    assert result['metadata']['model'] == 'local-test-model'
    assert result['metadata']['usage']['output_tokens'] == 8


def test_meaning_review_matches_ai_options_and_timeout(mock_upstream):
    from tests.test_backend import GENERATED
    def handler(request):
        body = json.loads(request.content)
        assert body['options'] == {'temperature': 0, 'num_ctx': 8192, 'num_predict': 2048}
        assert body['think'] is False and body['stream'] is False
        assert request.extensions['timeout']['read'] == 120
        return httpx.Response(200, json=response(message={'role': 'assistant', 'content': json.dumps(
            {'results': [{'item_index': 0, 'status': 'pass', 'reason': 'appropriate'}]})}))
    mock_upstream(handler)
    asyncio.run(llm.require_valid_meanings(GENERATED))


def test_vocabulary_save_deadline_allows_full_review_budget():
    from time import monotonic
    from backend.request_tracking import RequestTrackingMiddleware, request_deadline
    async def scenario():
        async def endpoint(scope, receive, send):
            remaining = request_deadline.get() - monotonic()
            assert 129 < remaining <= 130
            await send({'type': 'http.response.start', 'status': 200, 'headers': []})
            await send({'type': 'http.response.body', 'body': b'{}'})
        async def noop(*args):
            pass
        await RequestTrackingMiddleware(endpoint)(
            {'type': 'http', 'method': 'POST', 'path': '/api/v1/pages/test-page/vocabulary'}, noop, noop)
        assert request_deadline.get() is None
    asyncio.run(scenario())


@pytest.mark.parametrize('body', [[], response(done=False), response(done_reason='length'),
                                 response(done_reason={}), response(message={}),
                                 response(message={'role': 'assistant', 'content': '{}'})])
def test_bad_or_truncated_output_is_rejected(mock_upstream, body):
    mock_upstream(lambda request: httpx.Response(200, json=body))
    with pytest.raises(HTTPException) as error:
        asyncio.run(llm.generate_vocabulary(TEXT, '초급', 1))
    assert error.value.status_code == 502


@pytest.mark.parametrize('kind,status', [('connect', 502), ('timeout', 504), ('http', 502)])
def test_failure_no_retry_and_slot_released(mock_upstream, kind, status):
    calls = []
    def handler(request):
        calls.append(request)
        if kind == 'connect':
            raise httpx.ConnectError('secret provider detail')
        if kind == 'timeout':
            raise httpx.ReadTimeout('secret provider detail')
        return httpx.Response(500, text='secret provider detail')
    mock_upstream(handler)
    with pytest.raises(HTTPException) as error:
        asyncio.run(llm.generate_vocabulary(TEXT, '초급', 1))
    assert error.value.status_code == status
    assert 'secret' not in error.value.detail
    assert len(calls) == 1


def test_busy_rejected_before_upstream(mock_upstream):
    def handler(request):
        pytest.fail('Busy server must not start another inference')
    mock_upstream(handler)
    async def scenario():
        async with local.current_queue().slot(1, 0, 1):
            with pytest.raises(HTTPException) as error:
                await llm.generate_vocabulary(TEXT, '초급', 1)
        assert error.value.status_code == 503
        assert error.value.headers['Retry-After'] == '2'
        assert local.current_queue().active == 0
    asyncio.run(scenario())



def test_cancellation_releases_slot(mock_upstream):
    async def scenario():
        started = asyncio.Event()
        async def handler(request):
            started.set()
            await asyncio.Event().wait()
        mock_upstream(handler)
        task = asyncio.create_task(llm.generate_vocabulary(TEXT, '초급', 1))
        await started.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert local.current_queue().active == 0
    asyncio.run(scenario())


@pytest.mark.parametrize('key,value', [('OLLAMA_MODEL', ''), ('LLM_PROVIDER', 'typo'),
    ('OLLAMA_BASE_URL', 'http://user:secret@localhost:11434'),
    ('OLLAMA_TIMEOUT_SECONDS', 'nan'), ('OLLAMA_MAX_CONCURRENT', '0')])
def test_invalid_config(monkeypatch, key, value):
    monkeypatch.setenv(key, value)
    with pytest.raises(HTTPException) as error:
        asyncio.run(llm.generate_vocabulary(TEXT, '초급', 1))
    assert error.value.status_code == 500


def test_summary_keeps_source_references(mock_upstream):
    from backend.services.summary_service import summarize_text
    from tests.test_summary_api import TEXT as summary_text, output
    def handler(request):
        props = json.loads(request.content)['format']['properties']
        if 'item_0' not in props:
            data = output()
        elif 'text' in props['item_0']['properties']:
            data = {'item_0': {'text': '그녀는 도서관에서 책을 빌렸다.'}}
        else:
            data = {key: {'roles_preserved':True, 'all_events_supported':True,
                          'certainty_preserved':True} for key in props}
        return httpx.Response(200, json=response(message={'role':'assistant','content':json.dumps(data)}))
    mock_upstream(handler)
    result = asyncio.run(summarize_text(summary_text, source_language='en'))
    assert result['summary_points'][0]['source_ids'] == ['p1', 'p2']
    assert result['metadata']['requested_model'] == 'local-test-model'


def test_validation_does_not_use_old_claude_override(mock_upstream, monkeypatch):
    from tests.test_backend import GENERATED
    monkeypatch.setenv('CLAUDE_VALIDATION_MODEL', 'old-claude-model')
    def handler(request):
        assert json.loads(request.content)['model'] == 'local-test-model'
        return httpx.Response(200, json=response(message={'role': 'assistant', 'content': json.dumps({
            'results': [{'item_index': 0, 'status': 'pass', 'reason': 'Meaning matches.'}]
        })}))
    mock_upstream(handler)
    asyncio.run(llm.require_valid_meanings(GENERATED))


def test_total_timeout_releases_slot(mock_upstream, monkeypatch):
    monkeypatch.setenv('OLLAMA_TIMEOUT_SECONDS', '0.01')
    async def handler(request):
        await asyncio.Event().wait()
        return httpx.Response(200, json=response())
    mock_upstream(handler)
    with pytest.raises(HTTPException) as error:
        asyncio.run(llm.generate_vocabulary(TEXT, '초급', 1))
    assert error.value.status_code == 504


def test_expired_request_never_calls_model(mock_upstream):
    from backend.request_tracking import request_deadline
    mock_upstream(lambda request: pytest.fail('Expired request must not call model'))
    token = request_deadline.set(1)
    try:
        with pytest.raises(HTTPException) as error:
            asyncio.run(llm.generate_vocabulary(TEXT, '초급', 1))
        assert error.value.status_code == 504
    finally:
        request_deadline.reset(token)


@pytest.mark.parametrize('failure', [429, 503, 'connect'])
def test_transient_failure_retries_once(mock_upstream, monkeypatch, failure):
    monkeypatch.setenv('OLLAMA_MAX_RETRIES', '1')
    calls = []
    def handler(request):
        calls.append(request)
        if len(calls) == 1:
            if failure == 'connect':
                raise httpx.ConnectError('private detail')
            return httpx.Response(failure)
        return httpx.Response(200, json=response())
    mock_upstream(handler)
    assert asyncio.run(llm.generate_vocabulary(TEXT, 'beginner', 1))['vocabulary'] == [ITEM | {'pos': 'verb', 'source_offset': 0, 'in_source': True}]
    assert len(calls) == 2


@pytest.mark.parametrize('failure', [400, 401, 404, 500, 'read', 'write', 'json'])
def test_uncertain_or_permanent_failure_never_retries(mock_upstream, monkeypatch, failure):
    monkeypatch.setenv('OLLAMA_MAX_RETRIES', '2')
    calls = []
    def handler(request):
        calls.append(request)
        if failure == 'read':
            raise httpx.ReadTimeout('private detail')
        if failure == 'write':
            raise httpx.WriteError('private detail')
        if failure == 'json':
            return httpx.Response(200, text='not json')
        return httpx.Response(failure)
    mock_upstream(handler)
    with pytest.raises(HTTPException):
        asyncio.run(llm.generate_vocabulary(TEXT, 'beginner', 1))
    assert len(calls) == 1


def test_retry_cap(mock_upstream, monkeypatch):
    monkeypatch.setenv('OLLAMA_MAX_RETRIES', '2')
    calls = []
    def handler(request):
        calls.append(request)
        return httpx.Response(503)
    mock_upstream(handler)
    with pytest.raises(HTTPException):
        asyncio.run(llm.generate_vocabulary(TEXT, 'beginner', 1))
    assert len(calls) == 3


@pytest.mark.parametrize('key,value', [('OLLAMA_MAX_QUEUE', '-1'), ('OLLAMA_MAX_RETRIES', '3'),
    ('OLLAMA_QUEUE_TIMEOUT_SECONDS', 'nan'), ('OLLAMA_BASE_URL', 'http://localhost:wrong')])
def test_invalid_queue_settings(monkeypatch, key, value):
    monkeypatch.setenv(key, value)
    with pytest.raises(HTTPException) as error:
        asyncio.run(llm.generate_vocabulary(TEXT, 'beginner', 1))
    assert error.value.status_code == 500
