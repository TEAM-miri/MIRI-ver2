from unittest.mock import AsyncMock
import pytest
from fastapi import HTTPException
from ai import local_ai
from backend.services import text_service
from backend.services.summary_review import REVIEW_VERSION
from tests.test_backend import client  # noqa: F401
from tests.test_summary_api import completion, output, BODY, URL


def verdict(value):
    return dict(roles_preserved=value, all_events_supported=value, certainty_preserved=value)


def test_local_summary_runs_ai_reviewer_and_uses_verified_alternative(client, monkeypatch):
    monkeypatch.setenv('LLM_PROVIDER','ollama')
    original=local_ai.call_model
    message=AsyncMock(side_effect=[completion(output()),
        completion({'item_0':{'text':'그녀가 도서관에서 책을 빌렸다.'}}),
        completion({'item_0':verdict(False),'item_1':verdict(True)})])
    monkeypatch.setattr(text_service.llm_service,'message',message)
    response=client.post(URL,json=BODY)
    assert response.status_code==200,response.text
    data=response.json()['data']
    assert data['summary']=='그녀가 도서관에서 책을 빌렸다.'
    assert data['metadata']['review_version']==REVIEW_VERSION
    assert data['metadata']['review_status']=='passed'
    assert data['metadata']['review_model_calls']==2
    assert message.await_count==3
    initial = message.await_args_list[0].args[0]
    assert set(initial['output_config']['format']['schema']['properties']) == {'summary_points','warnings'}
    assert initial['ollama_options']=={'temperature':0,'num_ctx':8192}
    assert local_ai.call_model is original
    assert message.await_args.args[0]['ollama_options']=={'temperature':0,'num_ctx':8192}


def test_unsupported_points_are_not_returned_as_draft(client,monkeypatch):
    monkeypatch.setenv('LLM_PROVIDER','ollama')
    message=AsyncMock(side_effect=[completion(output()),
        completion({'item_0':{'text':'근거 없는 주장이다.'}}),
        completion({'item_0':verdict(False),'item_1':verdict(False)}),
        completion({'item_0':{'text':''}})])
    monkeypatch.setattr(text_service.llm_service,'message',message)
    response=client.post(URL,json=BODY)
    assert response.status_code==200,response.text
    data=response.json()['data']
    assert data['summary'] is None and data['summary_points']==[]
    assert data['warnings'] and data['metadata']['status']=='needs_review'
    assert data['metadata']['review_status']=='no_supported_points'


@pytest.mark.parametrize('status',[502,504])
def test_review_transport_failure_does_not_return_unreviewed_summary(client,monkeypatch,status):
    monkeypatch.setenv('LLM_PROVIDER','ollama')
    message=AsyncMock(side_effect=[completion(output()),HTTPException(status,'review unavailable')])
    monkeypatch.setattr(text_service.llm_service,'message',message)
    assert client.post(URL,json=BODY).status_code==status


def test_cache_key_separates_unreviewed_and_reviewed(monkeypatch):
    from backend.auth import AuthenticatedUser
    from backend.services.text_cache import TextCache
    monkeypatch.setenv('SUPABASE_URL','https://db.example')
    monkeypatch.setenv('SUPABASE_PUBLISHABLE_KEY','public-test')
    user=AuthenticatedUser('owner','token')
    monkeypatch.setenv('LLM_PROVIDER','anthropic')
    old=TextCache(user,'page',model='model',task='summarize',target_language='ko')
    monkeypatch.setenv('LLM_PROVIDER','ollama')
    new=TextCache(user,'page',model='model',task='summarize',target_language='ko')
    assert old.key!=new.key and REVIEW_VERSION in new.key['p_prompt_version']


def test_client_review_stamp_cannot_skip_server_review(monkeypatch):
    import asyncio
    from types import SimpleNamespace
    from backend.services import scan_summary, summary_review
    from tests.test_scan_summary_save import body
    monkeypatch.setenv('LLM_PROVIDER','ollama')
    cache=SimpleNamespace(validate_page=AsyncMock(),load=AsyncMock(return_value=None),save=AsyncMock())
    monkeypatch.setattr(scan_summary,'TextCache',lambda *a,**k:cache)
    checker=AsyncMock(return_value=({'summary_points':[],'warnings':['rejected']},{},{}))
    monkeypatch.setattr(summary_review,'review',checker)
    payload=body()['scan_summary']
    payload['summary_metadata'].update(review_version=REVIEW_VERSION,review_status='passed')
    with pytest.raises(HTTPException) as error:
        asyncio.run(scan_summary.save_scan_summary(None,'page','source','en',payload))
    assert error.value.status_code==422
    checker.assert_awaited_once()
    cache.save.assert_not_called()
