import asyncio
from unittest.mock import AsyncMock
import pytest
from fastapi import HTTPException
from backend.services import llm_service as llm
from ai import vocabulary as ai


def test_meaning_rejection_records_actual_indices_without_content(monkeypatch, caplog):
    from backend.request_tracking import error_context, request_id
    from tests.test_backend import GENERATED
    monkeypatch.setattr(llm, 'message', AsyncMock(return_value={}))
    monkeypatch.setattr(llm.review, 'parse_message', lambda *a: [
        {'item_index': 0, 'status': 'fail', 'reason': 'private model reason'}])
    context = {'user': None, 'events': []}
    token = error_context.set(context)
    identifier = request_id.set('test-meaning-review')
    try:
        with caplog.at_level('WARNING'), pytest.raises(HTTPException) as exc:
            asyncio.run(llm.require_valid_meanings(GENERATED))
        assert exc.value.status_code == 422
        assert 'failed_indices=[0]' in caplog.text
        assert 'test-meaning-review' in caplog.text
        assert 'private model reason' not in caplog.text
        assert GENERATED['extracted_text'] not in caplog.text
        assert context['events'] == [{'stage': 'vocab_llm', 'code': 'MEANING_REVIEW_REJECTED', 'status': 422}]
    finally:
        request_id.reset(identifier)
        error_context.reset(token)

@pytest.mark.parametrize('code,expected', [('AI_UNGROUNDED_WORD','AI_UNGROUNDED_WORD'),
    ('private provider content','AI_VALIDATION_FAILED')])
def test_validation_log_contains_code_only(monkeypatch, caplog, code, expected):
    monkeypatch.setattr(llm, 'message', AsyncMock(return_value={}))
    def fail(*args, **kwargs):
        raise ai.AIError(code)
    monkeypatch.setattr(ai, 'parse_message', fail)
    with caplog.at_level('WARNING'), pytest.raises(HTTPException) as exc:
        asyncio.run(llm.generate_vocabulary('private source sentence', 'beginner', source_language='ja'))
    assert exc.value.status_code == 502
    assert 'reason='+expected in caplog.text
    assert 'private source sentence' not in caplog.text
    assert 'private provider content' not in caplog.text
