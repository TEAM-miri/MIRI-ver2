"""Async adaptation of the AI reading pipeline; summary failure preserves vocabulary."""
import asyncio
import time

from fastapi import HTTPException

from ai import text_tools
from ai.reading_pipeline import PIPELINE_VERSION
from backend.services.llm_service import model_name
from backend.services.summary_service import summarize_text
from backend.services.text_cache import TextCache
from backend.request_tracking import record_error


async def attach_summary(generated, *, include_summary, source_language, meaning_language, timeout_seconds, user=None, page_id=None):
    result = {**generated, 'metadata': {**generated['metadata'],
        'pipeline_version': PIPELINE_VERSION, 'include_summary': include_summary},
        'summary': None, 'summary_points': [], 'summary_source_segments': [], 'summary_warnings': []}
    meta = {'schema_version': text_tools.SCHEMA_VERSION, 'prompt_version': text_tools.PROMPT_VERSION,
            'prompt_sha256': text_tools.PROMPT_SHA256, 'target_language': meaning_language,
            'source_language': source_language, 'task': 'summarize',
            'summary_scope': 'provided_excerpt_only', 'requested_model': model_name()}
    if not include_summary:
        result['summary_metadata'] = {**meta, 'status': 'disabled', 'api_called': False,
                                      'model': None, 'llm_ms': 0, 'usage': {}}
        return result
    started = time.monotonic()
    try:
        if timeout_seconds <= 0:
            raise TimeoutError
        async with asyncio.timeout(timeout_seconds):
            cache = None
            summary = None
            if page_id is not None:
                if user is None:
                    raise HTTPException(401, '로그인이 필요합니다.')
                cache = TextCache(user, page_id, model=model_name(), task='summarize', target_language=meaning_language)
                summary = await cache.load(generated['extracted_text'], source_language)
            cache_hit = summary is not None
            if summary is None:
                summary = await summarize_text(generated['extracted_text'], source_language=source_language,
                                               target_language=meaning_language)
            result.update(summary=summary['summary'], summary_points=summary['summary_points'],
                          summary_source_segments=summary['source_segments'], summary_warnings=summary['warnings'],
                          summary_metadata=summary['metadata'])
            if cache is not None and not cache_hit:
                await cache.save(result)
    except (HTTPException, TimeoutError) as error:
        code = 'TEXT_TIMEOUT' if isinstance(error, TimeoutError) or error.status_code == 504 else 'TEXT_GENERATION_FAILED'
        record_error('text_llm', error, code)
        result['summary_metadata'] = {**meta, 'status': 'error', 'error_code': code,
                                      'llm_ms': round((time.monotonic() - started) * 1000)}
        result.update(summary=None, summary_points=[], summary_source_segments=[])
        result['summary_warnings'] = ['요약을 생성하지 못했습니다. 단어장 결과는 사용할 수 있습니다.']
    return result
