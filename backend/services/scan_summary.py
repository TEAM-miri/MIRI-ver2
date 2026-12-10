"""Validate a client-returned scan summary before persisting it with a page."""
import json
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from ai import text_tools as ai
from backend.summary_schemas import SourceSegment, SummaryPoint, SummaryMetadata
from backend.services.text_cache import TextCache
from backend.services.text_language import matches_requested_script


class ScanSummary(BaseModel):
    model_config = ConfigDict(extra='forbid')
    summary_points: list[SummaryPoint] = Field(min_length=1, max_length=3)
    summary_source_segments: list[SourceSegment] = Field(min_length=1, max_length=12000)
    summary_warnings: list[str] = Field(max_length=100)
    summary_metadata: SummaryMetadata

    def checked_result(self, text, source_language):
        data = self.model_dump(mode='json')
        meta = data['summary_metadata']
        from backend.services.llm_service import provider_name
        from backend.services.summary_review import REVIEW_VERSION
        if provider_name() == 'ollama' and (meta.get('review_version') != REVIEW_VERSION or meta.get('review_status') != 'passed'):
            raise HTTPException(422, '검토가 완료된 최신 스캔 요약만 저장할 수 있습니다.')
        segments = ai.segment_text(text)
        summary = '\n'.join(p['text'] for p in data['summary_points'])
        if (len(text) > ai.MAX_INPUT_CHARS or len(summary) > 10000
                or meta['source_language'] != source_language
                or meta['schema_version'] != ai.SCHEMA_VERSION
                or meta['prompt_version'] != ai.PROMPT_VERSION
                or meta['prompt_sha256'] != ai.PROMPT_SHA256
                or not meta['requested_model'].strip() or len(meta['requested_model']) > 200
                or len(meta['model']) > 200
                or len(json.dumps(data, ensure_ascii=False).encode('utf-8')) > 450000
                or data['summary_source_segments'] != segments
                or meta['status'] != ('needs_review' if data['summary_warnings'] else 'ok')
                or any(len(w) > 10000 for w in data['summary_warnings'])):
            raise HTTPException(422, '스캔 요약의 원문, 언어 또는 메타데이터가 일치하지 않습니다.')
        try:
            if not matches_requested_script({'summary_points': data['summary_points']}, meta['target_language']):
                raise HTTPException(422, '스캔 요약이 요청 언어와 일치하지 않습니다.')
            ai.validate_output({'translation_segments': [], 'summary_points': data['summary_points'],
                                'warnings': data['summary_warnings']}, segments, 'summarize',
                               source_language, meta['target_language'])
        except ai.TextAIError:
            raise HTTPException(422, '스캔 요약의 형식 또는 원문 참조가 올바르지 않습니다.') from None
        return {**data, 'summary': summary}


async def save_scan_summary(user, page_id, text, language, data):
    meta = data['summary_metadata']
    cache = TextCache(user, page_id, model=meta['requested_model'], task='summarize',
                      target_language=meta['target_language'])
    await cache.validate_page(text, language)
    from backend.services.llm_service import provider_name
    if provider_name() == 'ollama':
        # Client-supplied review metadata is not proof of a server review.
        existing = await cache.load(text, language)
        if existing is not None:
            if existing['summary_points'] != data['summary_points'] or existing['warnings'] != data['summary_warnings']:
                raise HTTPException(409, '이 페이지에 다른 검토된 요약이 저장되어 있습니다.')
            return
        from backend.services.summary_review import review
        checked, review_meta, _ = await review({'translation_segments': [],
            'summary_points':data['summary_points'], 'warnings':data['summary_warnings']},
            data['summary_source_segments'], language, meta['target_language'], meta['requested_model'])
        if checked['summary_points'] != data['summary_points'] or checked['warnings'] != data['summary_warnings']:
            raise HTTPException(422, '요약 재검토 결과가 달라졌습니다. 요약을 다시 생성해 주세요.')
        data = {**data, 'summary_metadata':{**meta, **review_meta}}
    await cache.save(data)
    # The RPC is first-write-wins, including concurrent requests. Do not silently
    # report that this scan was stored when another summary won the same key.
    stored = await cache.load(text, language)
    if stored is None or stored['summary_points'] != data['summary_points'] or stored['warnings'] != data['summary_warnings']:
        raise HTTPException(409, '이 페이지에 다른 요약이 이미 저장되어 있습니다. 저장된 요약을 확인해 주세요.')
