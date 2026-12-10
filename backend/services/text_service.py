"""Shared async transport for excerpt translation and summary."""
import time
import copy
import json

from fastapi import HTTPException

from ai import text_tools as ai
from backend.services import llm_service
from backend.services.text_cache import TextCache
from backend.services.text_language import matches_requested_script


async def generate_text(text, *, source_language, target_language='ko', task, user=None, page_id=None):
    model = llm_service.model_name()
    try:
        request = ai.build_request(text, source_language=source_language,
                                   target_language=target_language, task=task, model=model)
    except ai.TextAIError:
        raise HTTPException(422, '처리할 본문 또는 언어 설정이 올바르지 않습니다.') from None
    segments = ai.segment_text(text)
    if not segments:
        raise HTTPException(422, '처리할 본문을 입력해 주세요.')
    cache = None
    if page_id is not None:
        if user is None:
            raise HTTPException(401, '로그인이 필요합니다.')
        cache = TextCache(user, page_id, model=model, task=task, target_language=target_language)
        hit = await cache.load(text, source_language)
        if hit is not None:
            return hit
    started = time.monotonic()
    local_summary = task == 'summarize' and llm_service.provider_name() == 'ollama'
    if local_summary:
        request = copy.deepcopy(request)
        request.update(max_tokens=2048, ollama_options={'temperature':0, 'num_ctx':8192},
                       ollama_timeout_seconds=60)
        schema = request['output_config']['format']['schema']
        fields = {'summary_points': {**schema['properties']['summary_points'], 'maxItems':3},
                  'warnings':schema['properties']['warnings']}
        request['output_config']['format']['schema'] = {**schema, 'properties':fields,
            'required':list(fields), 'additionalProperties':False}
        target = {'ko':'Korean (한국어)', 'ja':'Japanese (日本語)', 'en':'English'}[target_language]
        request['system'] += (f'\nWrite every summary point and warning in {target}. '
            'Output only summary_points and warnings. Omit translation_segments. '
            'Preserve original book titles and names when unsure. '
            'Use an empty warnings array unless a specific ambiguity impairs the summary. '
            'A sentence ending in a noun can express a completed event. '
            'Do not question outcomes explicitly stated in the passage.')
    for attempt in range(2):
        response = await llm_service.message(request)
        try:
            if local_summary and response.get('stop_reason') == 'end_turn':
                raw = json.loads(''.join(b['text'] for b in response['content'] if b['type']=='text'))
                if isinstance(raw, dict):
                    raw.setdefault('translation_segments', [])
                    response = {**response, 'content':[{'type':'text','text':json.dumps(raw)}]}
            data = ai.parse_message(response, segments, task, source_language, target_language)
        except (ai.TextAIError, ValueError, KeyError, TypeError):
            raise HTTPException(502, 'AI 본문 처리 응답의 형식 또는 원문 참조가 올바르지 않습니다.') from None
        if matches_requested_script(data, target_language):
            break
        if attempt:
            raise HTTPException(502, 'AI가 요청한 언어와 다른 언어로 본문 결과를 반환했습니다.')
        request = {**request, 'system': request['system'] + '\nAll summary and translation text MUST be in '
                   + {'ko':'Korean (한국어)', 'ja':'Japanese (日本語)', 'en':'English'}[target_language]
                   + '. Do not output the result in another language.'}
    review_meta = {}
    review_usage = {}
    if local_summary:
        from backend.services.summary_review import review
        data, review_meta, review_usage = await review(data, segments, source_language, target_language, model)
    usage = dict(response.get('usage', {}))
    for key, count in review_usage.items():
        usage[key] = usage.get(key, 0) + count
    result = {
        'extracted_text': text, 'source_segments': segments,
        'translation': '\n\n'.join(part['text'] for part in data['translation_segments']) or None,
        'translation_segments': data['translation_segments'],
        'summary': '\n'.join(point['text'] for point in data['summary_points']) or None,
        'summary_points': data['summary_points'], 'warnings': data['warnings'],
        'metadata': {
            'schema_version': ai.SCHEMA_VERSION, 'prompt_version': ai.PROMPT_VERSION,
            'prompt_sha256': ai.PROMPT_SHA256, 'requested_model': model, 'model': response['model'],
            'source_language': source_language, 'target_language': target_language,
            'task': task,
            **({'summary_scope': 'provided_excerpt_only'} if task == 'summarize' else {}),
            'status': 'needs_review' if data['warnings'] else 'ok', 'api_called': True,
            'llm_ms': round((time.monotonic() - started) * 1000), 'usage': usage, **review_meta,
        },
    }

    if cache is not None:
        await cache.save(result)
    return result
