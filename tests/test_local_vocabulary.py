import asyncio
import json

import pytest
from fastapi import HTTPException

from backend.services.local_vocabulary import generate, PROMPT_VERSION
from backend.request_tracking import error_context


def run(message, text='「手術は成功し、退院。」', count=1):
    return asyncio.run(generate(text, 'intermediate', count, source_language='ja',
        meaning_language='ko', model='qwen3.5:4b', message=message))


def reply(items):
    return {'model': 'qwen3.5:4b', 'stop_reason': 'end_turn',
            'content': [{'type': 'text', 'text': json.dumps({'vocabulary': items})}]}


ITEM = {'lemma': '手術', 'surface_form': '手術', 'reading': 'しゅじゅつ',
        'context_meaning': '수술', 'sentence_id': 's1', 'pos': 'noun'}


def test_source_sentence_is_reconstructed_and_settings_preserved():
    async def message(req):
        fields = req['output_config']['format']['schema']['properties']['vocabulary']['items']['properties']
        assert 'source_context' not in fields and 'sentence_id' in fields
        payload = json.loads(req['messages'][0]['content'])
        assert payload['level'] == 'intermediate' and payload['meaning_language'] == 'ko'
        return reply([ITEM])
    result = run(message)
    item = result['vocabulary'][0]
    assert item['source_context'] == item['example_sentence'] == '「手術は成功し、退院。」'
    assert item['source_offset'] == 1
    assert result['metadata']['prompt_version'] == PROMPT_VERSION
    assert result['metadata']['returned_word_count'] == 1


def test_unknown_sentence_never_produces_storable_word():
    async def message(req):
        return reply([ITEM | {'sentence_id': 'invented'}])
    with pytest.raises(HTTPException) as error:
        run(message)
    assert error.value.status_code == 422


def test_refill_only_adds_valid_new_candidate_and_preserves_warning():
    calls = []
    async def message(req):
        calls.append(req)
        if len(calls) == 1:
            return reply([ITEM | {'reading': 'しゅじゅつ'}, ITEM | {'sentence_id': 'invented'}])
        assert json.loads(req['messages'][0]['content'])['already_selected'] == ['手術']
        return reply([ITEM | {'lemma': '退院', 'surface_form': '退院', 'reading': 'たいいん',
                             'context_meaning': '퇴원', 'sentence_id': 's2'}])
    result = run(message, '手術は成功しました。退院しました。', 2)
    assert len(result['vocabulary']) == 2 and len(calls) == 2
    assert result['metadata']['status'] == 'needs_review'
    assert result['metadata']['missing_word_count'] == 0


@pytest.mark.parametrize('failure', ['timeout', 'malformed'])
def test_refill_failure_preserves_first_valid_item(failure):
    calls = []
    async def message(req):
        calls.append(req)
        if len(calls) == 1:
            return reply([ITEM])
        if failure == 'timeout':
            raise HTTPException(504, 'private upstream message')
        return {'stop_reason': 'end_turn', 'model': 'qwen3.5:4b', 'content': [None]}
    result = run(message, '手術は成功しました。退院しました。', 2)
    assert len(result['vocabulary']) == 1
    assert result['metadata']['status'] == 'needs_review'
    assert result['metadata']['missing_word_count'] == 1
    assert result['metadata']['validation_warnings'][-1]['code'] == 'refill_failed'
    assert 'private' not in json.dumps(result)


@pytest.mark.parametrize('response', [None, [], {'stop_reason': 'end_turn'},
    {'stop_reason': 'end_turn', 'model': 'model', 'content': [None]}])
def test_malformed_first_response_is_502(response):
    async def message(req):
        return response
    with pytest.raises(HTTPException) as error:
        run(message)
    assert error.value.status_code == 502


def test_reading_failure_is_repaired_even_for_one_sentence():
    calls = []
    async def message(req):
        calls.append(req)
        if len(calls) == 1:
            return reply([ITEM | {'lemma': '妄想', 'surface_form': '妄想', 'reading': '妄想'}])
        repair = json.loads(req['messages'][0]['content'])['candidates_to_correct'][0]
        assert repair['reason'] == 'AI_INVALID_READING'
        assert repair['sentence_id'] == 's1'
        assert 'kana-only' in req['system']
        return reply([ITEM | {'lemma': '妄想', 'surface_form': '妄想', 'reading': 'もうそう'}])
    result = run(message, '妄想をしました。')
    assert len(calls) == 2
    assert len(result['vocabulary']) == 1
    assert result['metadata']['rejection_counts'] == {'AI_INVALID_READING': 1}
    assert result['metadata']['vocabulary_status'] == 'complete'


@pytest.mark.parametrize('items,code,candidates', [([], 'VOCABULARY_NO_CANDIDATES', 0),
    ([ITEM | {'lemma': '妄想', 'surface_form': '妄想', 'reading': 'private-invalid-reading'}], 'VOCABULARY_ALL_REJECTED', 2)])
def test_empty_result_keeps_summary_contract_but_reports_failure(items, code, candidates, caplog):
    async def message(req):
        return reply(items)
    with caplog.at_level('INFO', logger='uvicorn.error.miri'):
        result = asyncio.run(generate('妄想をしました。', 'intermediate', 10,
            source_language='ja', meaning_language='ko', model='qwen3.5:4b', message=message, allow_empty=True))
    meta = result['metadata']
    assert result['vocabulary'] == []
    assert meta['vocabulary_status'] == 'failed'
    assert meta['vocabulary_error_code'] == code
    assert meta['model_candidate_count'] == candidates
    assert meta['returned_word_count'] == 0
    assert code in caplog.text
    assert 'private-invalid-reading' not in caplog.text
    assert '手術' not in caplog.text


def test_empty_result_records_specific_error_code_without_model_content():
    async def message(req):
        return reply([])
    context = {'events': []}
    token = error_context.set(context)
    try:
        asyncio.run(generate('手術は成功しました。', 'intermediate', 10,
            source_language='ja', meaning_language='ko', model='qwen3.5:4b', message=message, allow_empty=True))
    finally:
        error_context.reset(token)
    assert context['events'] == [{'stage': 'vocab_llm', 'code': 'VOCABULARY_NO_CANDIDATES', 'status': 422}]
