import asyncio
import json
from types import SimpleNamespace
from uuid import uuid4
from unittest.mock import AsyncMock
import httpx
import pytest
from backend import job_routes, main
from backend.services import quiz_database
from tests.test_db_api import api, database, USER, PAGE  # noqa: F401
from tests.test_backend import PNG

BOOK = str(uuid4())
ATTEMPT = str(uuid4())
QUESTION = str(uuid4())
JOB = str(uuid4())


@pytest.mark.parametrize('code,http', [('JOB_CONFLICT',409),('SUBMISSION_CONFLICT',409),
    ('ALREADY_ANSWERED',409),('INVALID_JOB_STATE',409),('JOB_NOT_FOUND',404),
    ('QUIZ_NOT_FOUND',404),('INVALID_ANSWERS',422),('INVALID_QUIZ',422)])
def test_new_rpc_errors(api, database, code, http):
    database(lambda r: httpx.Response(400,json={'code':'P0001','message':code}))
    assert api.get('/api/v1/jobs/' + JOB).status_code == http


def test_submit_calls_single_atomic_rpc_with_user_jwt(api, database):
    seen = []
    def handler(request):
        seen.append(request.url.path)
        assert request.url.path.endswith('/submit_quiz')
        assert request.headers['authorization'] == 'Bearer user-token'
        assert json.loads(request.content)['p_answers'] == [{'question_id':QUESTION,'selected_choice_id':'a'}]
        return httpx.Response(200,json=[{'question_id':QUESTION,'is_correct':True,'is_new':False}])
    database(handler)
    body={'submission_id':str(uuid4()),'answers':[{'question_id':QUESTION,'selected_choice_id':'a'}]}
    assert api.post(f'/api/v1/quiz/{ATTEMPT}/submissions',json=body).status_code == 200
    assert len(seen) == 1
    assert api.post(f'/api/v1/quiz/{ATTEMPT}/submissions',json={**body,'is_correct':True}).status_code == 422
    assert api.post(f'/api/v1/quiz/{ATTEMPT}/submissions',json={**body,'answers':body['answers']*2}).status_code == 422


def test_quiz_review_read_are_user_scoped(api, database):
    def handler(r):
        assert r.headers['authorization'] == 'Bearer user-token'
        if r.url.path.endswith('get_quiz'):
            return httpx.Response(200,json=[{'attempt_status':'open','correct_choice_id':None,'is_correct':None}])
        assert json.loads(r.content) == {'p_book_id':BOOK,'p_limit':3}
        return httpx.Response(200,json=[])
    database(handler)
    assert api.get('/api/v1/quiz/'+ATTEMPT).json()['data']['questions'][0]['correct_choice_id'] is None
    assert api.get('/api/v1/reviews/due',params={'book_id':BOOK,'limit':3}).json()['data']['words'] == []


def test_missing_server_key_fails_closed(monkeypatch):
    monkeypatch.delenv('SUPABASE_SECRET_KEY',raising=False)
    monkeypatch.delenv('SUPABASE_SERVICE_ROLE_KEY',raising=False)
    from fastapi import HTTPException
    with pytest.raises(HTTPException) as e:
        asyncio.run(quiz_database.create_quiz(SimpleNamespace(),BOOK,[]))
    assert e.value.status_code == 503


def test_job_duplicate_does_not_start_worker(api,database,monkeypatch):
    worker=AsyncMock()
    monkeypatch.setattr(job_routes,'execute_job',worker)
    def handler(r):
        if r.url.path.endswith('create_analysis_job'):
            body=json.loads(r.content)
            assert len(body['p_request']['image_sha256']) == 64
            assert body['p_request']['meaning_language'] == 'ko'
            return httpx.Response(200,json=[{'job_id':JOB,'status':'done','is_new':False}])
        return httpx.Response(200,json=[{'job_id':JOB,'status':'done','result':{'page_id':PAGE}}])
    database(handler)
    r=api.post('/api/v1/jobs',data={'request_id':str(uuid4()),'book_id':BOOK,'page_number':248},
               files={'file':('page.png',PNG,'image/png')})
    assert r.status_code == 202
    worker.assert_not_called()
    assert api.get('/api/v1/jobs/'+JOB).json()['data']['result']['page_id'] == PAGE


def test_job_worker_records_result_refs_and_failure(monkeypatch):
    from backend import db_routes
    from backend.services import rag_service
    update=AsyncMock()
    monkeypatch.setattr(job_routes,'update',update)
    monkeypatch.setattr(job_routes,'Database',lambda u: SimpleNamespace())
    data={'metadata':{'book_page':{'page_id':PAGE}},'summary_metadata':{'status':'disabled'},'vocabulary':[]}
    scan=AsyncMock(return_value=SimpleNamespace(data=SimpleNamespace(model_dump=lambda **k:data)))
    monkeypatch.setattr(main,'process_image_to_vocabulary',scan)
    monkeypatch.setattr(rag_service,'index_page',AsyncMock(return_value={'indexed':True}))
    options={'book_id':BOOK,'level':'beginner','word_count':5,'meaning_language':'ko'}
    asyncio.run(job_routes.execute_job(None,JOB,PNG,'image/png',options))
    assert update.await_args.args[2] == 'done'
    assert update.await_args.kwargs['result']['page_id'] == PAGE
    assert update.await_args.kwargs['result']['vocabulary_status'] == 'failed'
    assert update.await_args.kwargs['result']['vocabulary_error_code'] == 'VOCABULARY_NO_CANDIDATES'
    scan.side_effect=RuntimeError('do not leak upstream response')
    update.reset_mock()
    asyncio.run(job_routes.execute_job(None,JOB,PNG,'image/png',options))
    assert update.await_args.args[2] == 'failed'
    assert 'upstream' not in update.await_args.kwargs['error_message']


def test_privileged_creation_never_uses_client_user_id(monkeypatch):
    monkeypatch.delenv('SUPABASE_SECRET_KEY',raising=False)
    monkeypatch.setenv('SUPABASE_SERVICE_ROLE_KEY','server-test-key')
    seen=[]
    def handler(r):
        seen.append(r)
        assert r.headers['apikey']=='server-test-key'
        assert json.loads(r.content)['p_user_id']==USER
        return httpx.Response(200,json=[{'attempt_id':ATTEMPT,'question_count':1}])
    real=httpx.AsyncClient
    monkeypatch.setattr(quiz_database.httpx,'AsyncClient',lambda **kw:real(transport=httpx.MockTransport(handler),**kw))
    db=SimpleNamespace(url='https://test.example',user=SimpleNamespace(id=USER),rpc=AsyncMock(return_value=[]))
    assert asyncio.run(quiz_database.create_quiz(db,BOOK,[{}])) == ATTEMPT
    db.rpc.assert_awaited_once_with('get_book_pages',{'p_book_id':BOOK})
    assert len(seen)==1


def test_candidates_verify_language_settings_via_settings_rpc(api,database,monkeypatch):
    generation=str(uuid4())
    def handler(r):
        if r.url.path.endswith('get_book_pages'):
            return httpx.Response(200,json=[{'page_id':PAGE}])
        if r.url.path.endswith('vocab_lists'):
            assert 'llm_generations' not in str(r.url)
            assert r.url.params['user_id']=='eq.'+USER
            entries=[{'word_id':i,'context_meaning':str(i),'example_sentence':'source',
                      'in_source':True,'words':{'lemma':str(i),'reading':None}} for i in range(1,6)]
            return httpx.Response(200,json=[{'id':ATTEMPT,'page_id':PAGE,'generation_id':generation,'vocab_entries':entries}])
        if r.url.path.endswith('get_vocab_list_settings'):
            assert json.loads(r.content)=={'p_list_id':ATTEMPT}
            return httpx.Response(200,json=[{'list_id':ATTEMPT,'page_id':PAGE,'generation_id':generation,
                'meaning_language':'ko','level':'beginner','requested_count':10,'llm_model':'model','prompt_version':'v1'}])
        if r.url.path.endswith('get_quiz'):
            return httpx.Response(200,json=[{'attempt_status':'open','correct_choice_id':None}])
        raise AssertionError(r.url)
    database(handler)
    creator=AsyncMock(return_value=ATTEMPT)
    monkeypatch.setattr(quiz_database,'create_quiz',creator)
    r=api.post('/api/v1/quiz',json={'book_id':BOOK,'llm_model':'model','prompt_version':'v1','meaning_language':'ko'})
    assert r.status_code==200
    questions=creator.await_args.args[2]
    assert len(questions)==5 and all(q['correct_choice_id'] in [c['id'] for c in q['choices']] for q in questions)
    assert r.json()['data']['questions'][0]['correct_choice_id'] is None


def test_secret_key_is_not_sent_as_jwt(monkeypatch):
    monkeypatch.setenv('SUPABASE_SECRET_KEY','sb_secret_test')
    def handler(r):
        assert r.headers['apikey']=='sb_secret_test'
        assert 'authorization' not in r.headers
        return httpx.Response(200,json=[{'attempt_id':ATTEMPT,'question_count':1}])
    real=httpx.AsyncClient
    monkeypatch.setattr(quiz_database.httpx,'AsyncClient',lambda **kw:real(transport=httpx.MockTransport(handler),**kw))
    db=SimpleNamespace(url='https://test.example',user=SimpleNamespace(id=USER),rpc=AsyncMock(return_value=[]))
    assert asyncio.run(quiz_database.create_quiz(db,BOOK,[{}]))==ATTEMPT


def test_quiz_history_filters_owner(api,database):
    def handler(r):
        assert r.url.path.endswith('quiz_attempts')
        assert r.url.params['user_id']=='eq.'+USER
        assert 'correct_choice_id' not in r.url.params['select']
        return httpx.Response(200,json=[])
    database(handler)
    assert api.get('/api/v1/quiz-attempts').json()['data']['attempts']==[]


def test_background_progress_and_failure_logs_are_connected(monkeypatch):
    from fastapi import HTTPException
    from backend.services import job_progress, error_log_service
    update=AsyncMock()
    monkeypatch.setattr(job_routes,'update',update)
    monkeypatch.setattr(job_routes,'Database',lambda u:SimpleNamespace())
    writer=AsyncMock()
    monkeypatch.setattr(error_log_service,'write_error_logs',writer)
    async def fail(**kwargs):
        await job_progress.notify('vocabulary',PAGE)
        await job_progress.notify('summary')
        raise HTTPException(504,'timeout')
    monkeypatch.setattr(main,'process_image_to_vocabulary',fail)
    user=SimpleNamespace(id=USER,access_token='user-token')
    asyncio.run(job_routes.execute_job(user,JOB,PNG,'image/png',{}))
    assert any(c.kwargs.get('stage')=='summary' for c in update.await_args_list)
    assert any(c.kwargs.get('page_id')==PAGE for c in update.await_args_list)
    assert update.await_args.args[2]=='failed'
    writer.assert_awaited_once()
    assert writer.await_args.args[0] is user
    assert job_progress.callback.get() is None
