"""Adapt AI-03.5 sentence-grounded generation to the backend's async transport."""
import hashlib
import json
import time
from collections import Counter

from fastapi import HTTPException

from ai import vocabulary as vocab, vocabulary_checks as checks
from backend.request_tracking import logger, request_id, record_error

PROMPT_VERSION = 'miri-local-vocab-ai-03.5-reading-repair-v1'


def checked_response(response, text, spans, source_language, meaning_language, remaining, seen):
    try:
        if not isinstance(response, dict) or response.get('stop_reason') != 'end_turn':
            raise ValueError()
        if not isinstance(response.get('model'), str) or not response['model'].strip():
            raise ValueError()
        blocks = response['content']
        if not isinstance(blocks, list):
            raise ValueError()
        raw = json.loads(''.join(b['text'] for b in blocks if b.get('type') == 'text'))
        more, issues = checks.checked_items(raw, text, spans=spans,
            source_language=source_language, meaning_language=meaning_language,
            word_count=remaining, seen=seen)
        # The AI validator omits sentence_id on early reading-format failures.
        # Recover it only from the matching candidate and a known source sentence.
        for issue in issues:
            index = issue.get('candidate_number')
            if issue.get('reason') == 'AI_INVALID_READING' and type(index) is int and 1 <= index <= len(raw['vocabulary']):
                candidate = raw['vocabulary'][index - 1]
                sid = candidate.get('sentence_id')
                if sid in spans:
                    issue['sentence_id'] = sid
        return raw, more, issues
    except (ValueError, TypeError, KeyError, AttributeError, vocab.AIError):
        raise HTTPException(502, 'AI 단어 생성 응답 형식이 올바르지 않습니다.') from None


async def generate(text, level, count, *, source_language, meaning_language, model, message,
                   allow_empty=False):
    started = time.monotonic()
    try:
        vocab.check_input(text, source_language, meaning_language, level, count)
    except vocab.AIError:
        raise HTTPException(422, '원문 언어, 뜻 언어 또는 단어 생성 설정이 올바르지 않습니다.') from None
    spans = checks.sentence_spans(text)
    if not spans:
        raise HTTPException(422, '분석할 원문이 없습니다.')
    items, warnings, seen = [], [], set()
    usage = {}
    candidates = 0
    actual_model = model
    first_hash = None
    for attempt in range(2):
        remaining = count - len(items)
        request = checks.build_request(text, spans=spans, source_language=source_language,
            meaning_language=meaning_language, level=level, word_count=remaining,
            model=model, max_tokens=2048)
        request['ollama_options'] = {'temperature': 0, 'num_ctx': 8192}
        if attempt:
            payload = json.loads(request['messages'][0]['content'])
            payload['already_selected'] = [item['lemma'] for item in items]
            repairs = [w for w in warnings if w.get('code') == 'candidate_skipped' and 'sentence_id' in w]
            if repairs:
                payload['candidates_to_correct'] = repairs
                request['system'] += '\nFirst correct the indicated candidates in their cited sentences, respecting each reason.'
                request['system'] += '\nFor AI_INVALID_READING, return a nonempty kana-only reading of the Japanese dictionary lemma, without kanji, Latin letters, or explanations. Do not copy surface_form into reading.'
            request['messages'][0]['content'] = json.dumps(payload, ensure_ascii=False)
            request['system'] += ('\nConsider additional useful words from across the passage, including later '
                                  'sentences. Exclude already_selected lemmas. Check each spelling and sentence ID.')
        else:
            first_hash = hashlib.sha256(request['system'].encode()).hexdigest()
        try:
            response = await message(request)
            raw, more, issues = checked_response(response, text, spans, source_language,
                                                 meaning_language, remaining, seen)
        except HTTPException as error:
            record_error('vocab_llm', error, 'AI_VALIDATION_FAILED' if error.status_code == 502 else None)
            logger.warning('request_id=%s stage=local_vocabulary attempt=%s status=%s',
                           request_id.get(), attempt + 1, error.status_code)
            if attempt and items and error.status_code in {502, 503, 504}:
                warnings.append({'code': 'refill_failed', 'attempt': attempt + 1,
                                 'http_status': error.status_code})
                break
            raise
        items.extend(more)
        warnings.extend(dict(w, attempt=attempt + 1) for w in issues)
        candidates += len(raw['vocabulary'])
        reasons = dict(Counter(w['reason'] for w in issues if w.get('code') == 'candidate_skipped' and isinstance(w.get('reason'), str)))
        logger.info('request_id=%s stage=vocabulary_validation attempt=%s requested=%s candidates=%s accepted=%s rejection_counts=%s',
                    request_id.get(), attempt + 1, count, len(raw['vocabulary']), len(more), json.dumps(reasons, sort_keys=True))
        actual_model = response['model']
        response_usage = response.get('usage', {})
        for key, value in (response_usage.items() if isinstance(response_usage, dict) else []):
            if type(value) is int:
                usage[key] = usage.get(key, 0) + value
        if len(items) == count or (len(spans) == 1 and not any('sentence_id' in w for w in issues)):
            break
    rejection_counts = dict(Counter(w['reason'] for w in warnings if w.get('code') == 'candidate_skipped' and isinstance(w.get('reason'), str)))
    error_code = ('VOCABULARY_ALL_REJECTED' if candidates else 'VOCABULARY_NO_CANDIDATES') if not items else None
    if not items:
        logger.warning('request_id=%s stage=vocabulary_result code=%s requested=%s candidates=%s accepted=0 rejection_counts=%s',
                       request_id.get(), error_code, count, candidates, json.dumps(rejection_counts, sort_keys=True))
        record_error('vocab_llm', HTTPException(422), error_code)
    if not items and not allow_empty:
        raise HTTPException(422, '원문에서 유효한 단어를 추출하지 못했습니다.')
    status = 'no_candidates' if not items else ('needs_review' if any(
        w['code'] in {'candidate_skipped', 'refill_failed'} for w in warnings) else 'ok')
    return {'extracted_text': text, 'vocabulary': items, 'metadata': {
        'schema_version': vocab.SCHEMA_VERSION, 'prompt_version': PROMPT_VERSION,
        'prompt_sha256': first_hash, 'vocabulary_version': 'ai-03.5',
        'requested_model': model, 'model': actual_model, 'source_language': source_language,
        'meaning_language': meaning_language, 'level': level, 'requested_word_count': count,
        'returned_word_count': len(items), 'missing_word_count': count - len(items),
        'model_candidate_count': candidates, 'model_calls': attempt + 1,
        'vocabulary_status': 'failed' if not items else 'partial' if len(items) < count else 'complete',
        'vocabulary_error_code': error_code,
        'vocabulary_error_message': '단어 생성에 실패했습니다. 다시 시도해 주세요.' if not items else None,
        'rejection_counts': rejection_counts,
        'validation_warnings': warnings, 'status': status, 'api_called': True,
        'llm_ms': round((time.monotonic() - started) * 1000), 'usage': usage}}
