import json
from unittest.mock import AsyncMock

import httpx
import pytest

from ai import rag_ai
from backend import main
from backend.services.ocr_service import OCRResult
from tests.test_db_api import api, database, PAGE, HASH  # noqa: F401
from tests.test_backend import PNG, GENERATED

BOOK = '00000000-0000-4000-8000-000000000010'
NEW = '00000000-0000-4000-8000-000000000011'
BASE = '/api/v1/books/' + BOOK
TEXT = 'The traveller returned home.'


def page(**changes):
    return {'page_id': PAGE, 'page_number': 248, 'version': 1, 'language': 'en',
            'content_hash': HASH, 'created_at': '2026-11-23T00:00:00Z',
            'paragraph_count': 1, 'indexed': True, **changes}


def test_create_book_scalar_and_register_defaults(api, database):
    def handler(request):
        body = json.loads(request.content)
        if request.url.path.endswith('create_book'):
            assert body == {'p_title': 'Book', 'p_language': 'en'}
            return httpx.Response(200, json=BOOK)
        assert body['p_book_id'] == BOOK
        assert body['p_confirmed_text'] == body['p_ocr_text'] == TEXT
        return httpx.Response(200, json=[{'page_id': PAGE, 'version': 1, 'content_hash': HASH, 'is_new': False}])
    database(handler)
    assert api.post('/api/v1/books', json={'title': 'Book', 'language': 'en'}).json()['data']['book_id'] == BOOK
    r = api.post(BASE + '/pages', json={'page_number': 248, 'language': 'en', 'ocr_text': TEXT})
    assert r.status_code == 200 and r.json()['data']['is_new'] is False


@pytest.mark.parametrize('body', [{'page_number': 0, 'language': 'en', 'ocr_text': TEXT},
    {'page_number': 1, 'language': 'en', 'ocr_text': TEXT, 'user_id': BOOK},
    {'page_number': 1, 'language': 'en', 'ocr_text': TEXT, 'confirmed_text': ' '}])
def test_invalid_input_does_not_call_db(api, database, body):
    database(lambda request: pytest.fail('Invalid input must not reach DB'))
    assert api.post(BASE + '/pages', json=body).status_code == 422


def test_index_uses_saved_text_and_actual_ai_function(api, database, monkeypatch):
    indexed = False
    embedded = []
    monkeypatch.setattr(rag_ai, 'embed', lambda texts: embedded.extend(texts) or [[1.0] + [0.0]*1023 for _ in texts])
    def handler(request):
        nonlocal indexed
        if request.url.path.endswith('get_book_pages'):
            return httpx.Response(200, json=[page(indexed=indexed, paragraph_count=int(indexed))])
        if request.url.path.endswith('source_pages'):
            assert request.url.params['book_id'] == 'eq.' + BOOK
            return httpx.Response(200, json=[{'id': PAGE, 'confirmed_text': TEXT}])
        assert request.url.path.endswith('save_page_chunks')
        body = json.loads(request.content)
        assert body['p_page_id'] == PAGE and body['p_embed_model'] == 'qwen3-embedding:0.6b'
        assert body['p_chunks'][0]['content'] == TEXT
        assert len(body['p_chunks'][0]['embedding']) == 1024
        indexed = True
        return httpx.Response(200, json=[{'saved_count': 1, 'is_new': True, 'dims': 1024}])
    database(handler)
    assert api.post(BASE + '/pages/' + PAGE + '/index').status_code == 200
    assert api.post(BASE + '/pages/' + PAGE + '/index').json()['data']['is_new'] is False
    assert embedded == [TEXT]


def test_ask_uses_jwt_rpc_and_returns_real_sources(api, database, monkeypatch):
    monkeypatch.setattr(rag_ai, 'embed', lambda texts: [[1.0]+[0.0]*1023])
    def generate(task, question, **kwargs):
        assert kwargs['passages'] == {'7': TEXT}
        return {'answer': '집으로 돌아왔습니다.', 'source_ids': ['7'],
                'metadata': {'status': 'ok', 'api_called': True}}
    monkeypatch.setattr(rag_ai, 'generate', generate)
    def handler(request):
        if request.url.path.endswith('get_book_pages'):
            return httpx.Response(200, json=[page()])
        body = json.loads(request.content)
        assert body['p_book_id'] == BOOK and body['p_match_count'] == 3
        assert len(body['p_query_embedding']) == 1024
        return httpx.Response(200, json=[{'paragraph_id': 7, 'page_id': PAGE, 'page_number': 248,
            'version': 1, 'chunk_index': 0, 'content': TEXT, 'similarity': 0.9}])
    database(handler)
    r = api.post(BASE + '/questions', json={'question': '어디로 돌아왔나요?'})
    assert r.status_code == 200, r.text
    source = r.json()['data']['sources'][0]
    assert source['book_id'] == BOOK and source['page_id'] == PAGE
    assert source['paragraph_id'] == '7' and source['page_number'] == 248


def test_unindexed_book_never_calls_model(api, database, monkeypatch):
    monkeypatch.setattr(rag_ai, 'embed', lambda _: pytest.fail('Not indexed'))
    database(lambda request: httpx.Response(200, json=[page(indexed=False, paragraph_count=0)]))
    r = api.post(BASE + '/questions', json={'question': 'Question?'})
    assert r.status_code == 200, r.text
    assert r.json()['data']['metadata']['status'] == 'index_pending'
    assert r.json()['data']['sources'] == []


def test_version_change_during_empty_answer_is_also_conflict(api, database, monkeypatch):
    changed = False
    def ask(*args, **kwargs):
        nonlocal changed
        changed = True
        return {'answer': None, 'source_ids': [], 'sources': [],
                'metadata': {'status': 'no_evidence'}}
    monkeypatch.setattr(rag_ai, 'ask_book', ask)
    database(lambda request: httpx.Response(200, json=[page(page_id=NEW, version=2) if changed else page()]))
    assert api.post(BASE + '/questions', json={'question': 'Question?'}).status_code == 409


def test_empty_answer_cannot_claim_ok_status(api, database, monkeypatch):
    monkeypatch.setattr(rag_ai, 'ask_book', lambda *a, **k: {
        'answer': None, 'source_ids': [], 'sources': [], 'metadata': {'status': 'ok'}})
    database(lambda request: httpx.Response(200, json=[page()]))
    assert api.post(BASE + '/questions', json={'question': 'Question?'}).status_code == 502


@pytest.mark.parametrize('code,status', [('BOOK_NOT_FOUND',404), ('OUTDATED_VERSION',409),
    ('INVALID_EMBEDDING',422), ('INVALID_BOOK',422)])
def test_db_errors_preserve_safe_status(api, database, code, status):
    database(lambda request: httpx.Response(400, json={'message': code, 'details': 'private text'}))
    r = api.get(BASE + '/pages')
    assert r.status_code == status
    assert 'private' not in r.text


def test_foreign_book_denied_before_ai(api, database, monkeypatch):
    monkeypatch.setattr(rag_ai, 'ask_book', lambda *a, **k: pytest.fail('No permission'))
    database(lambda request: httpx.Response(400, json={'message': 'BOOK_NOT_FOUND'}))
    assert api.post(BASE + '/questions', json={'question': 'Question?'}).status_code == 404


def test_version_change_during_generation_is_conflict(api, database, monkeypatch):
    changed = False
    monkeypatch.setattr(rag_ai, 'embed', lambda _: [[1.0]+[0.0]*1023])
    def generate(*args, **kwargs):
        nonlocal changed
        changed = True
        return {'answer': 'Answer', 'source_ids': ['7'], 'metadata': {'status': 'ok'}}
    monkeypatch.setattr(rag_ai, 'generate', generate)
    def handler(request):
        if request.url.path.endswith('get_book_pages'):
            return httpx.Response(200, json=[page(page_id=NEW, version=2) if changed else page()])
        return httpx.Response(200, json=[{'paragraph_id': 7, 'page_id': PAGE, 'page_number':248,
            'version':1, 'chunk_index':0, 'content':TEXT, 'similarity':.9}])
    database(handler)
    assert api.post(BASE + '/questions', json={'question': 'Question?'}).status_code == 409


def test_scan_registers_before_generation_and_returns_version(api, database, monkeypatch):
    registered = False
    monkeypatch.setattr(main, 'extract_text_from_image', AsyncMock(return_value=OCRResult(TEXT)))
    async def generate(text, *args, **kwargs):
        assert registered and text == TEXT
        return {**GENERATED, 'extracted_text': TEXT, 'metadata': dict(GENERATED['metadata'])}
    monkeypatch.setattr(main, 'generate_vocabulary', generate)
    def handler(request):
        nonlocal registered
        if request.url.path.endswith('register_book_page'):
            registered = True
            return httpx.Response(200, json=[{'page_id':PAGE,'version':1,'content_hash':HASH,'is_new':True}])
        return httpx.Response(200, json=[{'language':'en','confirmed_text':TEXT}])
    database(handler)
    r = api.post('/api/v1/scan', files={'file': ('page.png',PNG,'image/png')},
        data={'book_id':BOOK,'page_number':'248','include_summary':'false'})
    assert r.status_code == 200, r.text
    assert r.json()['data']['metadata']['book_page']['page_id'] == PAGE


@pytest.mark.parametrize('bad_source', [False, True])
def test_full_ai_http_contract_without_live_model(api, database, monkeypatch, bad_source):
    from io import BytesIO
    from ai import local_ai
    monkeypatch.setenv('MIRI_MODEL', 'qwen3.5:4b')
    monkeypatch.setenv('MIRI_OLLAMA_URL', 'http://ollama.test:11434')
    seen = []
    def ollama(request, **kwargs):
        body = json.loads(request.data)
        seen.append(request.full_url)
        if request.full_url.endswith('/api/embed'):
            assert body['model'] == 'qwen3-embedding:0.6b'
            assert body['input'][0].startswith('Instruct:')
            return BytesIO(json.dumps({'embeddings': [[2.0] + [0.0]*1023]}).encode())
        assert body['model'] == 'qwen3.5:4b'
        assert body['think'] is False and body['stream'] is False
        return BytesIO(json.dumps({'done': True, 'done_reason': 'stop', 'model': 'qwen3.5:4b',
            'load_duration': 1000, 'total_duration': 2000, 'message': {'content': json.dumps({
                'answer': 'Returned home.', 'source_ids': ['999' if bad_source else '7']})}}).encode())
    monkeypatch.setattr(rag_ai, 'urlopen', ollama)
    monkeypatch.setattr(local_ai, 'urlopen', ollama)
    def db(request):
        if request.url.path.endswith('get_book_pages'):
            return httpx.Response(200, json=[page()])
        assert json.loads(request.content)['p_query_embedding'][0] == 1.0
        return httpx.Response(200, json=[{'paragraph_id':7,'page_id':PAGE,'page_number':248,
            'version':1,'chunk_index':0,'content':TEXT,'similarity':.9}])
    database(db)
    r = api.post(BASE + '/questions', json={'question': 'Where?'})
    assert r.status_code == (502 if bad_source else 200), r.text
    assert seen == ['http://ollama.test:11434/api/embed', 'http://ollama.test:11434/api/chat']


def test_stale_index_does_not_call_embeddings(api, database, monkeypatch):
    monkeypatch.setattr(rag_ai, 'embed', lambda _: pytest.fail('Stale page'))
    database(lambda request: httpx.Response(200, json=[page(page_id=NEW,version=2,indexed=False)]))
    assert api.post(BASE+'/pages/'+PAGE+'/index').status_code == 409


def test_oversized_paragraph_rejected_before_embeddings(api, database, monkeypatch):
    monkeypatch.setattr(rag_ai, 'embed', lambda _: pytest.fail('Oversized paragraph'))
    def handler(request):
        if request.url.path.endswith('get_book_pages'):
            return httpx.Response(200, json=[page(indexed=False)])
        return httpx.Response(200,json=[{'id':PAGE,'confirmed_text':'x'*4001}])
    database(handler)
    assert api.post(BASE+'/pages/'+PAGE+'/index').status_code == 422


def test_new_routes_require_authentication():
    from fastapi.testclient import TestClient
    from backend.auth import get_current_user
    previous = main.app.dependency_overrides.pop(get_current_user, None)
    try:
        with TestClient(main.app) as c:
            assert c.get(BASE+'/pages').status_code == 401
            assert c.post(BASE+'/questions',json={'question':'Where?'}).status_code == 401
            assert c.post(BASE+'/pages/'+PAGE+'/index').status_code == 401
    finally:
        if previous is not None:
            main.app.dependency_overrides[get_current_user] = previous
