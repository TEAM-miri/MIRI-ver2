import httpx
import pytest
from fastapi.testclient import TestClient

from backend.auth import AuthenticatedUser, get_current_user
from backend.main import app

USER = '00000000-0000-4000-8000-000000000001'
PAGE = '00000000-0000-4000-8000-000000000002'
LIST = '00000000-0000-4000-8000-000000000003'
GEN = '00000000-0000-4000-8000-000000000004'
HASH = 'a' * 64
SETTINGS = {'llm_model': 'model', 'prompt_version': 'v1'}


@pytest.fixture
def api(monkeypatch):
    from backend.rate_limit import ScanRateLimiter
    monkeypatch.setattr(app.state, 'scan_limiter', ScanRateLimiter(limit=100))
    monkeypatch.setenv('SUPABASE_URL', 'https://db.test')
    monkeypatch.setenv('SUPABASE_PUBLISHABLE_KEY', 'public-key')
    previous = app.dependency_overrides.copy()
    app.dependency_overrides[get_current_user] = lambda: AuthenticatedUser(USER, 'user-token')
    try:
        with TestClient(app) as client:
            yield client
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(previous)


@pytest.fixture
def database(monkeypatch):
    original = httpx.AsyncClient
    calls = []

    def install(handler, version=2):
        def route(request):
            assert request.headers['authorization'] == 'Bearer user-token'
            assert request.headers['apikey'] == 'public-key'
            calls.append(request)
            if request.url.path.endswith('/db_contract_version'):
                return httpx.Response(200, json=version)
            return handler(request)
        monkeypatch.setattr(httpx, 'AsyncClient', lambda **kwargs: original(transport=httpx.MockTransport(route), **kwargs))
        return calls
    return install


def test_page_rpc_uses_user_token_and_confirmed_text(api, database):
    import json
    def handler(request):
        assert request.url.path == '/rest/v1/rpc/upsert_source_page'
        assert json.loads(request.content) == {'p_language': 'en', 'p_ocr_text': 'Raw text',
            'p_confirmed_text': 'Checked text', 'p_image_hash': None}
        return httpx.Response(200, json=[{'page_id': PAGE, 'content_hash': HASH, 'is_new': True}])
    database(handler)
    response = api.post('/api/v1/pages', json={'language': 'en', 'ocr_text': 'Raw text', 'confirmed_text': 'Checked text'})
    assert response.status_code == 200
    assert response.json()['data']['page_id'] == PAGE


def test_missing_hardening_blocks_write_before_any_mutation(api, database):
    calls = database(lambda request: pytest.fail('unsafe write'), version=1)
    response = api.post(f'/api/v1/vocabulary/{LIST}/save', json={})
    assert response.status_code == 503
    assert len(calls) == 1


@pytest.mark.parametrize('code,message,status', [
    ('PGRST202', 'Function missing', 503), ('P0001', 'PAGE_NOT_FOUND', 404),
    ('P0001', 'INVALID_ENTRY', 422), ('23505', 'sensitive SQL detail', 502),
])
def test_rpc_errors_are_safely_mapped(api, database, code, message, status):
    database(lambda request: httpx.Response(400, json={'code': code, 'message': message, 'details': 'secret'}))
    response = api.post(f'/api/v1/pages/{PAGE}/cache', json=SETTINGS)
    assert response.status_code == status
    assert 'secret' not in response.text and 'sensitive SQL' not in response.text


@pytest.mark.parametrize('status,expected', [(401,401), (403,403), (429,503), (500,503), (302,502)])
def test_external_failures_do_not_retry_writes(api, database, status, expected):
    calls = database(lambda request: httpx.Response(status))
    response = api.post(f'/api/v1/vocabulary/{LIST}/save', json={})
    assert response.status_code == expected
    assert len(calls) == 2  # contract read + exactly one save attempt


def test_invalid_entry_never_calls_database(api, database):
    database(lambda request: pytest.fail('validation should run first'))
    response = api.post(f'/api/v1/pages/{PAGE}/vocabulary', json={**SETTINGS, 'entries': [
        {'lemma': 'run', 'surface_form': 'ran', 'context_meaning': 42, 'example_sentence': 'She ran.'}]})
    assert response.status_code == 422


def test_cache_accepts_metadata_from_sql(api, database):
    database(lambda request: httpx.Response(200, json=[{'cache_hit': True, 'generation_id': GEN,
        'entries': [{'lemma': 'run', 'reading': None, 'surface_form': 'ran', 'context_meaning': '달리다',
                     'example_sentence': 'She ran.', 'in_source': True, 'meaning_check': 'unchecked'}],
        'language': 'en', 'meaning_language': 'ko', 'level': 'beginner', 'requested_count': 10}]))
    response = api.post(f'/api/v1/pages/{PAGE}/cache', json=SETTINGS)
    assert response.status_code == 200
    assert response.json()['data']['entries'][0]['in_source'] is True


def test_list_read_is_filtered_by_owner_and_empty_result_is_404(api, database):
    def handler(request):
        assert request.method == 'GET'
        assert request.url.params['user_id'] == 'eq.' + USER
        assert request.url.params['id'] == 'eq.' + LIST
        return httpx.Response(200, json=[])
    database(handler)
    assert api.get(f'/api/v1/vocabulary/{LIST}').status_code == 404


@pytest.mark.parametrize('body', [{}, [None], [{'list_id': LIST}], []])
def test_malformed_save_response_is_502(api, database, body):
    database(lambda request: httpx.Response(200, json=body))
    assert api.post(f'/api/v1/vocabulary/{LIST}/save', json={}).status_code == 502


def test_large_json_is_rejected_before_db(api, database):
    database(lambda request: pytest.fail('oversized request must not call DB'))
    response = api.post('/api/v1/pages', content=b'{}', headers={'content-length': str(2*1024*1024+1), 'content-type': 'application/json'})
    assert response.status_code == 413


def test_database_endpoints_require_authentication(monkeypatch):
    original = httpx.AsyncClient
    monkeypatch.setattr(httpx, 'AsyncClient', lambda **kwargs: original(
        transport=httpx.MockTransport(lambda request: pytest.fail('missing token must not call DB')), **kwargs))
    with TestClient(app) as client:
        assert client.get(f'/api/v1/vocabulary/{LIST}').status_code == 401


def test_create_and_save_return_validated_identifiers(api, database, monkeypatch):
    import json
    from unittest.mock import AsyncMock
    from backend import db_routes
    review = AsyncMock()
    monkeypatch.setattr(db_routes, 'require_valid_meanings', review)
    def handler(request):
        if request.url.path.endswith('/source_pages'):
            assert request.url.params['user_id'] == 'eq.' + USER
            return httpx.Response(200, json=[{'language': 'en', 'confirmed_text': 'She ran.'}])
        body = json.loads(request.content)
        assert 'p_user_id' not in body
        if request.url.path.endswith('/get_cached_generation'):
            return httpx.Response(200, json=[{'cache_hit': False, 'generation_id': None, 'entries': None,
                'language': 'en', 'meaning_language': 'ko', 'level': 'beginner', 'requested_count': 10}])
        if request.url.path.endswith('/create_vocab_list'):
            assert body['p_level'] == 'beginner'
            assert body['p_entries'][0]['lemma'] == 'run'
            return httpx.Response(200, json=[{'list_id': LIST, 'generation_id': GEN, 'entry_count': 1, 'cache_hit': False}])
        return httpx.Response(200, json=[{'list_id': LIST, 'title': 'Test', 'saved_at': '2026-10-19T00:00:00Z'}])
    database(handler)
    body = {**SETTINGS, 'entries': [{'lemma': 'run', 'surface_form': 'ran',
             'context_meaning': '달리다', 'example_sentence': 'She ran.'}]}
    assert api.post(f'/api/v1/pages/{PAGE}/vocabulary', json=body).json()['data']['list_id'] == LIST
    assert review.await_args.args[0]['vocabulary'][0]['source_context'] == 'She ran.'
    assert api.post(f'/api/v1/vocabulary/{LIST}/save', json={}).status_code == 200


def test_db_timeout_returns_503_without_retry(api, database):
    def timeout(request):
        raise httpx.ReadTimeout('private provider message', request=request)
    calls = database(timeout)
    response = api.get(f'/api/v1/vocabulary/{LIST}')
    assert response.status_code == 503
    assert 'private provider message' not in response.text
    assert len(calls) == 2


def test_unexpected_error_message_type_is_redacted(api, database):
    database(lambda request: httpx.Response(400, json={'message': {'private': 'details'}}))
    response = api.post(f'/api/v1/vocabulary/{LIST}/save', json={})
    assert response.status_code == 502
    assert 'private' not in response.text


@pytest.mark.parametrize('lost_step', ['upsert_source_page', 'create_vocab_list', 'save_vocab_list'])
def test_manual_retry_after_committed_but_lost_db_response(api, database, monkeypatch, lost_step):
    """A transport timeout is ambiguous: retry the same operation, never invent new IDs."""
    from unittest.mock import AsyncMock
    from backend import db_routes
    monkeypatch.setattr(db_routes, 'require_valid_meanings', AsyncMock())
    committed = set()
    counts = {}
    entry = {'lemma': 'run', 'reading': None, 'surface_form': 'ran',
             'context_meaning': '달리다', 'example_sentence': 'She ran.'}

    def handler(request):
        step = request.url.path.rsplit('/', 1)[-1]
        if step == 'source_pages':
            return httpx.Response(200, json=[{'language': 'en', 'confirmed_text': 'She ran.'}])
        if step == 'get_cached_generation':
            hit = 'create_vocab_list' in committed
            return httpx.Response(200, json=[{'cache_hit': hit, 'generation_id': GEN if hit else None,
                'entries': [{**entry, 'in_source': True, 'meaning_check': 'unchecked'}] if hit else None,
                'language': 'en', 'meaning_language': 'ko', 'level': 'beginner', 'requested_count': 10}])
        counts[step] = counts.get(step, 0) + 1
        committed.add(step)  # DB transaction succeeds before the response is lost.
        if step == lost_step and counts[step] == 1:
            raise httpx.ReadTimeout('response lost', request=request)
        rows = {
            'upsert_source_page': {'page_id': PAGE, 'content_hash': HASH, 'is_new': counts[step] == 1},
            'create_vocab_list': {'list_id': LIST, 'generation_id': GEN, 'entry_count': 1, 'cache_hit': counts[step] > 1},
            'save_vocab_list': {'list_id': LIST, 'title': 'Test', 'saved_at': '2026-10-22T00:00:00Z'},
        }
        return httpx.Response(200, json=[rows[step]])

    database(handler)
    for step, path, body, id_field, expected in [
        ('upsert_source_page', '/api/v1/pages', {'language': 'en', 'ocr_text': 'She ran.', 'confirmed_text': 'She ran.'}, 'page_id', PAGE),
        ('create_vocab_list', f'/api/v1/pages/{PAGE}/vocabulary', {**SETTINGS, 'entries': [entry]}, 'list_id', LIST),
        ('save_vocab_list', f'/api/v1/vocabulary/{LIST}/save', {}, 'list_id', LIST),
    ]:
        response = api.post(path, json=body)
        if step == lost_step:
            assert response.status_code == 503
            assert counts[step] == 1  # no automatic write/paid review retry
            response = api.post(path, json=body)
        assert response.status_code == 200
        assert response.json()['data'][id_field] == expected
    assert counts[lost_step] == 2
