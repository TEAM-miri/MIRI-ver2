import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from fastapi import HTTPException
from backend import book_routes, db_routes
from backend.services import qa_history, job_maintenance
from tests.test_db_api import api, database, PAGE, LIST, USER  # noqa: F401

BOOK = str(uuid4())


@pytest.mark.parametrize('code,status', [('QA_CONFLICT',409), ('INVALID_QA',422), ('LIST_NOT_FOUND',404)])
def test_new_db_errors(api, database, code, status):
    database(lambda r: httpx.Response(400,json={'code':'P0001','message':code}))
    assert api.get(f'/api/v1/vocabulary/{LIST}/settings').status_code == status


def test_history_cursor_and_user_token(api, database):
    def handler(r):
        assert r.headers['authorization'] == 'Bearer user-token'
        assert json.loads(r.content) == {'p_book_id':BOOK,'p_limit':1,'p_before':'2026-11-25T00:00:00+00:00'}
        return httpx.Response(200,json=[{'created_at':'2026-11-24T00:00:00+00:00',
            'sources':[{'paragraph_id':None,'content':None,'page_number':248,'version':1,'is_latest':False}]}])
    database(handler)
    r=api.get(f'/api/v1/books/{BOOK}/questions',params={'limit':1,'before':'2026-11-25T00:00:00Z'})
    assert r.status_code == 200
    assert r.json()['data']['logs'][0]['sources'][0]['content'] is None
    assert r.json()['data']['next_before'] == '2026-11-24T00:00:00+00:00'
    assert api.get(f'/api/v1/books/{BOOK}/questions',params={'before':'2026-11-25'}).status_code == 422


def test_settings_and_streak_are_user_scoped(api,database):
    def handler(r):
        if r.url.path.endswith('get_vocab_list_settings'):
            assert json.loads(r.content)=={'p_list_id':LIST}
            return httpx.Response(200,json=[{'list_id':LIST,'meaning_language':'ja','level':'advanced'}])
        assert r.url.path.endswith('get_study_streak') and json.loads(r.content)=={}
        return httpx.Response(200,json=[{'current_streak':2,'longest_streak':3,'studied_today':True,'last_study_date':'2026-11-25'}])
    database(handler)
    assert api.get(f'/api/v1/vocabulary/{LIST}/settings').json()['data']['meaning_language']=='ja'
    assert api.get('/api/v1/study/streak').json()['data']['current_streak']==2


def test_answer_auto_saved_with_db_similarity(api,database,monkeypatch):
    answer={'answer':'수술에 성공했습니다.','sources':[{'paragraph_id':'12','similarity':0.83}], 'metadata':{'model':'qwen','status':'ok'}}
    monkeypatch.setattr(book_routes.rag_service,'ask_book',AsyncMock(return_value=answer))
    rid=str(uuid4());qid=str(uuid4())
    def handler(r):
        if r.method == 'GET':
            return httpx.Response(200,json=[])
        assert r.url.path.endswith('save_qa_log')
        body=json.loads(r.content)
        assert body=={'p_request_id':rid,'p_book_id':BOOK,'p_question':'어떻게 되었나요?',
            'p_answer':answer['answer'],'p_llm_model':'qwen','p_sources':[{'paragraph_id':12,'similarity':0.83}]}
        return httpx.Response(200,json=[{'qa_id':qid,'source_count':1,'is_new':True}])
    database(handler)
    r=api.post(f'/api/v1/books/{BOOK}/questions',json={'request_id':rid,'question':'어떻게 되었나요?'})
    assert r.status_code==200 and r.json()['data']['history']['qa_id']==qid


def test_no_evidence_never_fabricates_history(api,database,monkeypatch):
    monkeypatch.setattr(book_routes.rag_service,'ask_book',AsyncMock(return_value={
        'answer':None,'sources':[],'metadata':{'status':'no_evidence'}}))
    database(lambda r: pytest.fail('No DB history write without an answer'))
    r=api.post(f'/api/v1/books/{BOOK}/questions',json={'question':'어디인가요?'})
    assert r.json()['data']['history']=={'saved':False,'reason':'no_answer'}


def test_history_failure_preserves_answer():
    db=SimpleNamespace(rpc=AsyncMock(side_effect=HTTPException(409,'QA_CONFLICT')))
    data={'answer':'answer','sources':[], 'metadata':{'model':'qwen'}}
    result=asyncio.run(qa_history.save_answer(db,BOOK,str(uuid4()),'question',data))
    assert result=={'saved':False,'reason':'QA_CONFLICT'} and data['answer']=='answer'


def test_completed_request_reuses_answer_without_model(api,database,monkeypatch):
    inference=AsyncMock()
    monkeypatch.setattr(book_routes.rag_service,'ask_book',inference)
    rid=str(uuid4())
    def handler(r):
        if r.method=='GET':
            assert r.url.params['request_id']=='eq.'+rid
            return httpx.Response(200,json=[{'id':LIST,'book_id':BOOK,'question':'질문','answer':'답변',
                'llm_model':'qwen','qa_log_sources':[{'rank':1,'paragraph_id':12,'page_id':PAGE,
                'page_number':248,'version':1,'similarity':0.8,'page_chunks':{'content':'원문','chunk_index':0}}]}])
        return httpx.Response(200,json=[{'page_id':PAGE}])
    database(handler)
    r=api.post(f'/api/v1/books/{BOOK}/questions',json={'request_id':rid,'question':'질문'})
    assert r.status_code==200 and r.json()['data']['metadata']['history_replay']
    inference.assert_not_awaited()
    r=api.post(f'/api/v1/books/{BOOK}/questions',json={'request_id':rid,'question':'다른 질문'})
    assert r.status_code==409
    inference.assert_not_awaited()


def test_entry_keeps_unicode_offset_and_pos():
    text='😀答えを見つけました。'
    entry=db_routes.Entry(lemma='答え',reading='こたえ',surface_form='答え',
        context_meaning='답',example_sentence=text,pos='noun',source_offset=1)
    assert entry.model_dump()['source_offset']==text.index('答え')==1
    with pytest.raises(ValueError):
        db_routes.Entry(**{**entry.model_dump(),'pos':'NOUN'})


def test_vocab_rpc_receives_pos_and_offset(api,database,monkeypatch):
    from tests.test_db_api import GEN
    monkeypatch.setattr(db_routes,'require_valid_meanings',AsyncMock())
    def handler(r):
        if r.url.path.endswith('source_pages'):
            return httpx.Response(200,json=[{'language':'en','confirmed_text':'She found the answer.'}])
        if r.url.path.endswith('get_cached_generation'):
            return httpx.Response(200,json=[{'cache_hit':False,'generation_id':None,'entries':None,
                'language':'en','meaning_language':'ko','level':'beginner','requested_count':1}])
        assert r.url.path.endswith('create_vocab_list')
        entry=json.loads(r.content)['p_entries'][0]
        assert entry['pos']=='noun' and entry['source_offset']==14
        return httpx.Response(200,json=[{'list_id':LIST,'generation_id':GEN,'entry_count':1,'cache_hit':False}])
    database(handler)
    r=api.post(f'/api/v1/pages/{PAGE}/vocabulary',json={'llm_model':'model','prompt_version':'v1',
        'requested_count':1,'entries':[{'lemma':'answer','reading':None,'surface_form':'answer',
        'context_meaning':'답','example_sentence':'She found the answer.','pos':'noun','source_offset':14}]})
    assert r.status_code==200, r.text


def test_maintenance_secret_is_never_bearer_jwt(monkeypatch):
    monkeypatch.setenv('SUPABASE_URL','https://db.test')
    monkeypatch.setenv('SUPABASE_SECRET_KEY','sb_secret_test')
    def handler(r):
        assert r.url.path.endswith('/expire_stale_analysis_jobs')
        assert r.headers['apikey']=='sb_secret_test' and 'authorization' not in r.headers
        assert json.loads(r.content)=={}
        return httpx.Response(200,json=2)
    real=httpx.AsyncClient
    monkeypatch.setattr(httpx,'AsyncClient',lambda **kw:real(transport=httpx.MockTransport(handler),**kw))
    assert asyncio.run(job_maintenance.expire_stale_jobs())==2
