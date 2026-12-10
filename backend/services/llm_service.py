"""Async transport for the AI team's versioned prompts and strict validators."""
import asyncio
import os
import time

import httpx
from fastapi import HTTPException

from backend import config  # noqa: F401
from backend.request_tracking import logger, request_id, record_error
from ai import vocabulary as ai
from ai import meaning_validation as review

ANTHROPIC_API_KEY = os.getenv('ANTHROPIC_API_KEY')
ANTHROPIC_ENDPOINT = 'https://api.anthropic.com/v1/messages'
LEVELS = {'초급': 'beginner', '중급': 'intermediate', '고급': 'advanced'}


def provider_name():
    provider = os.getenv('LLM_PROVIDER', 'anthropic').strip().lower()
    if provider not in {'anthropic', 'ollama'}:
        raise HTTPException(500, 'LLM_PROVIDER 환경 설정이 올바르지 않습니다.')
    return provider


def model_name():
    if provider_name() == 'ollama':
        model = os.getenv('OLLAMA_MODEL', '').strip()
        if not model:
            raise HTTPException(500, 'OLLAMA_MODEL 환경 설정이 누락되었습니다.')
        return model
    return os.getenv('ANTHROPIC_MODEL') or os.getenv('CLAUDE_MODEL') or 'claude-haiku-5-5'


async def message(payload):
    if provider_name() == 'ollama':
        from backend.services.ollama_service import message as local_message
        return await local_message(payload)
    if not ANTHROPIC_API_KEY:
        raise HTTPException(500, 'LLM 환경 설정이 누락되었습니다.')
    try:
        # Bound the entire call, including a slowly streamed HTTP body.
        # No automatic retries of paid generations/reviews.
        async with asyncio.timeout(45):
            async with httpx.AsyncClient(timeout=40, follow_redirects=False) as client:
                response = await client.post(ANTHROPIC_ENDPOINT, json=payload, headers={
                    'x-api-key': ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01',
                })
        if response.status_code != 200:
            raise HTTPException(502, 'Claude API 요청에 실패했습니다.')
        value = response.json()
        if not isinstance(value, dict) or not isinstance(value.get('model'), str) or not value['model'].strip():
            raise ValueError('Missing actual model')
        return value
    except (httpx.TimeoutException, TimeoutError):
        raise HTTPException(504, 'AI 서버 응답 시간이 초과되었습니다.') from None
    except httpx.RequestError:
        raise HTTPException(502, 'AI 서버 통신 오류가 발생했습니다.') from None
    except ValueError:
        raise HTTPException(502, 'Claude API 응답 형식이 올바르지 않습니다.') from None


async def generate_vocabulary(extracted_text, level, word_count=10, *, source_language='en', meaning_language='ko', allow_empty=False):
    if len(extracted_text) > review.MAX_CHARS:
        raise HTTPException(422, '텍스트가 너무 많습니다. 12,000자 이하의 본문을 촬영해 주세요.')
    level = LEVELS.get(level, level)
    if level not in ai.LEVELS:
        raise HTTPException(422, '지원하지 않는 난이도입니다.')
    requested_model = model_name()
    if provider_name() == 'ollama':
        from backend.services.local_vocabulary import generate
        return await generate(extracted_text, level, word_count,
            source_language=source_language, meaning_language=meaning_language,
            model=requested_model, message=message, allow_empty=allow_empty)
    started = time.monotonic()
    try:
        payload = ai.build_request(extracted_text, source_language=source_language, level=level,
                                  word_count=word_count, model=requested_model, meaning_language=meaning_language)
        response = await message(payload)
        items = ai.parse_message(response, extracted_text, source_language=source_language, word_count=word_count)
    except ai.AIError as error:
        # Record only a fixed diagnostic code, never source text or provider output.
        known = {'AI_INVALID_TEXT', 'AI_UNSUPPORTED_LANGUAGE', 'AI_INVALID_LEVEL',
                 'AI_INVALID_WORD_COUNT', 'AI_MODEL_REQUIRED', 'AI_INVALID_MAX_TOKENS',
                 'AI_INVALID_SCHEMA', 'AI_INVALID_COUNT', 'AI_EMPTY_FIELD',
                 'AI_INVALID_READING', 'AI_UNGROUNDED_WORD', 'AI_EXAMPLE_NOT_SOURCE_CONTEXT',
                 'AI_DUPLICATE_LEMMA', 'AI_INVALID_RESPONSE', 'AI_TRUNCATED', 'AI_REFUSAL',
                 'AI_UNEXPECTED_STOP', 'AI_EMPTY_RESPONSE', 'AI_INVALID_JSON'}
        code = error.code if error.code in known else 'AI_VALIDATION_FAILED'
        logger.warning('request_id=%s stage=llm_validation reason=%s', request_id.get(), code)
        record_error('vocab_llm', HTTPException(502), 'AI_VALIDATION_FAILED')
        raise HTTPException(502, 'AI가 잘못된 형식 또는 원문과 일치하지 않는 단어를 반환했습니다.') from None
    if not items and not allow_empty:
        raise HTTPException(422, 'AI가 단어를 추출하지 못했습니다.')
    return {'extracted_text': extracted_text, 'vocabulary': items, 'metadata': {
        'schema_version': ai.SCHEMA_VERSION, 'prompt_version': ai.PROMPT_VERSION,
        'prompt_sha256': ai.PROMPT_SHA256, 'requested_model': requested_model,
        'model': response['model'], 'source_language': source_language, 'meaning_language': meaning_language,
        'level': level, 'requested_word_count': word_count, 'status': 'ok' if items else 'no_candidates', 'api_called': True,
        'llm_ms': round((time.monotonic() - started) * 1000), 'usage': response.get('usage', {}),
    }}


async def require_valid_meanings(result):
    """Only server-created judgments are accepted; no partial writes on failure."""
    try:
        validation_model = (model_name() if provider_name() == 'ollama'
                            else os.getenv('CLAUDE_VALIDATION_MODEL') or model_name())
        request = review.build_request(result, model=validation_model)
        if provider_name() == 'ollama':
            # Match the AI team's local_ai.py defaults for a comparable review.
            request['max_tokens'] = 2048
            request['ollama_options'] = {'temperature': 0, 'num_ctx': 8192}
            request['ollama_timeout_seconds'] = 120
    except review.MeaningValidationError:
        raise HTTPException(422, '단어와 원문 문장이 확인한 본문에 일치해야 합니다. 본문을 수정했다면 다시 분석해 주세요.') from None
    try:
        response = await message(request)
        rows = review.parse_message(response, len(result['vocabulary']))
    except review.MeaningValidationError:
        error = HTTPException(502, 'AI 의미 검증 응답이 올바르지 않습니다.')
        record_error('vocab_llm', error, 'MEANING_REVIEW_INVALID')
        logger.warning('request_id=%s stage=meaning_review outcome=invalid_response', request_id.get())
        raise error from None
    if any(row['status'] != 'pass' for row in rows):
        # Capture the actual request's verdicts, not a nondeterministic later re-review.
        # Never log generated reasons, words, source text or bearer credentials.
        failed = [row['item_index'] for row in rows if row['status'] == 'fail']
        uncertain = [row['item_index'] for row in rows if row['status'] == 'uncertain']
        logger.warning('request_id=%s stage=meaning_review outcome=rejected failed_indices=%s uncertain_indices=%s',
                       request_id.get(), failed, uncertain)
        error = HTTPException(422, '뜻이 틀리거나 불확실한 항목이 있어 저장을 보류했습니다. 단어장을 다시 생성해 주세요.')
        record_error('vocab_llm', error, 'MEANING_REVIEW_REJECTED')
        raise error
