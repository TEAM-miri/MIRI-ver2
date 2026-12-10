"""Run the AI-owned synchronous reviewer through the backend's queued transport."""
import copy
import json
import time
from types import FunctionType
import anyio
from fastapi import HTTPException
from backend.services import llm_service
from backend.services.text_language import matches_requested_script

REVIEW_VERSION = 'miri-summary-review-edc0b40'


async def review(data, segments, source_language, target_language, model):
    from ai import local_ai, text_tools
    reviewed = copy.deepcopy(data)
    meta = {'model_calls':0, 'load_ms':0, 'total_ms':0}
    usage = {}
    deadline = time.monotonic() + 90

    async def call(req, requested_model, options):
        remaining = deadline - time.monotonic()
        if remaining <= 0 or meta['model_calls'] > 12:
            raise HTTPException(504, '요약 검토 시간이 초과되었습니다.')
        started = time.monotonic()
        result = await llm_service.message({**req, 'model':requested_model, 'max_tokens':2048,
            'ollama_options':options, 'ollama_timeout_seconds':min(45, remaining)})
        if result.get('stop_reason') != 'end_turn':
            raise HTTPException(502, '요약 검토 응답이 완성되지 않았습니다.')
        try:
            value = json.loads(''.join(b['text'] for b in result['content'] if b['type']=='text'))
        except (ValueError, KeyError, TypeError):
            raise HTTPException(502, '요약 검토 응답 형식이 올바르지 않습니다.') from None
        for key, count in result.get('usage', {}).items():
            if type(count) is int:
                usage[key] = usage.get(key, 0) + count
        return value, {'load_duration':0, 'total_duration':(time.monotonic()-started)*1e9}

    def bridge(req, requested_model, options):
        return anyio.from_thread.run(call, req, requested_model, options)

    # Per-request globals: never monkeypatch AI module state shared by concurrent users.
    original = local_ai.review_summary
    runner = FunctionType(original.__code__, {**original.__globals__, 'call_model':bridge},
                          original.__name__, original.__defaults__, original.__closure__)
    runner.__kwdefaults__ = original.__kwdefaults__
    if reviewed['summary_points']:
        await anyio.to_thread.run_sync(lambda: runner(reviewed, segments,
            {'ko':'Korean (한국어)', 'ja':'Japanese (日本語)', 'en':'English'}[target_language],
            target_language, model, {'temperature':0, 'num_ctx':8192}, meta, debug_review=False))
    if any(issue.get('reason') in {'ValueError','KeyError','TypeError','AttributeError','OSError'}
           for issue in meta.get('review_issues', [])):
        raise HTTPException(502, '요약 검토 중 응답 오류가 발생했습니다.')
    try:
        text_tools.validate_output(reviewed, segments, 'summarize', source_language, target_language)
        if not matches_requested_script(reviewed, target_language):
            raise ValueError()
    except (text_tools.TextAIError, ValueError):
        raise HTTPException(502, '검토된 요약의 언어 또는 원문 참조가 올바르지 않습니다.') from None
    return reviewed, {'review_version':REVIEW_VERSION,
        'review_status':'passed' if reviewed['summary_points'] else 'no_supported_points',
        'review_model_calls':meta['model_calls']}, usage
