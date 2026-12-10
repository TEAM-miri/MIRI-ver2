"""User-scoped text RPC adapter; only confirmed, owned pages enter the cache."""
from fastapi import HTTPException
from ai import text_tools as ai
from backend.services.db_service import Database
from backend.services.text_language import matches_requested_script


def one(rows):
    if len(rows) != 1:
        raise HTTPException(502, 'DB 본문 결과 형식이 올바르지 않습니다.')
    return rows[0]


class TextCache:
    def __init__(self, user, page_id, *, model, task, target_language):
        from backend.services.llm_service import provider_name
        from backend.services.summary_review import REVIEW_VERSION
        self.review_required = task == 'summarize' and provider_name() == 'ollama'
        self.db = Database(user)
        self.key = {'p_page_id': str(page_id), 'p_task': task,
                    'p_llm_model': model, 'p_prompt_version': ai.PROMPT_VERSION + '-lang1',
                    'p_target_language': target_language}
        if self.review_required:
            self.key['p_prompt_version'] += '-' + REVIEW_VERSION

    async def validate_page(self, text, source_language):
        page = await self.db.get_page(self.key['p_page_id'])
        # Exact equality keeps paragraph IDs and grounding aligned with the cache.
        if page['language'] != source_language or page['confirmed_text'].strip() != text.strip():
            raise HTTPException(422, '저장된 확인 본문 또는 언어와 요청이 일치하지 않습니다.')

    async def load(self, text, source_language):
        await self.validate_page(text, source_language)
        row = one(await self.db.rpc('get_cached_text_result', self.key))
        if type(row.get('cache_hit')) is not bool or row.get('target_language') != self.key['p_target_language']:
            raise HTTPException(502, 'DB 캐시 응답 형식이 올바르지 않습니다.')
        if not row['cache_hit']:
            return None
        task = self.key['p_task']
        try:
            if row['status'] not in ('ok', 'needs_review') or not row['result_id']:
                raise ValueError()
            details = row['details']
            segments = ai.segment_text(text)
            stored_segments = details.get('source_segments', details.get('summary_source_segments'))
            if stored_segments != segments:
                raise ValueError()
            payload = {'translation_segments': details.get('translation_segments', []),
                       'summary_points': details.get('summary_points', []),
                       'warnings': details.get('warnings', details.get('summary_warnings', []))}
            ai.validate_output(payload, segments, task, source_language, self.key['p_target_language'])
            if not matches_requested_script(payload, self.key['p_target_language']):
                raise ValueError()
            translation = '\n\n'.join(p['text'] for p in payload['translation_segments']) or None
            summary = '\n'.join(p['text'] for p in payload['summary_points']) or None
            if row['translation'] != translation or row['summary'] != summary:
                raise ValueError()
            meta = details.get('metadata', details.get('summary_metadata', {}))
            if self.review_required:
                from backend.services.summary_review import REVIEW_VERSION
                if meta.get('review_version') != REVIEW_VERSION or meta.get('review_status') != 'passed':
                    raise ValueError()
            model = meta.get('model', self.key['p_llm_model'])
            if not isinstance(model, str) or not model.strip():
                raise ValueError()
            return {'extracted_text': text, 'source_segments': segments, **payload,
                    'translation': translation, 'summary': summary,
                    'metadata': {'schema_version': ai.SCHEMA_VERSION, 'prompt_version': ai.PROMPT_VERSION,
                        'prompt_sha256': ai.PROMPT_SHA256, 'requested_model': self.key['p_llm_model'],
                        'model': model, 'source_language': source_language,
                        'target_language': self.key['p_target_language'], 'task': task,
                        **({'summary_scope': 'provided_excerpt_only'} if task == 'summarize' else {}),
                        'status': row['status'], 'api_called': False, 'cache_hit': True,
                        'llm_ms': 0, 'usage': {},
                        **{k:meta[k] for k in ('review_version','review_status','review_model_calls') if k in meta}}}
        except (KeyError, TypeError, ValueError, AttributeError, ai.TextAIError):
            raise HTTPException(502, '저장된 본문 결과의 형식 또는 원문 참조가 올바르지 않습니다.') from None

    async def save(self, result):
        # Reading pipeline status must come from summary_metadata, never vocabulary metadata.
        integrated = 'summary_metadata' in result
        meta = result['summary_metadata'] if integrated else result['metadata']
        if meta.get('status') not in ('ok', 'needs_review'):
            return
        if self.review_required:
            from backend.services.summary_review import REVIEW_VERSION
            if meta.get('review_version') != REVIEW_VERSION or meta.get('review_status') != 'passed':
                return
        task = self.key['p_task']
        translation = result.get('translation') if task == 'translate' else None
        summary = result.get('summary') if task == 'summarize' else None
        if not (translation if task == 'translate' else summary):
            return  # An empty needs_review summary is valid AI output but not DB content.
        fields = ('summary_points', 'summary_source_segments', 'summary_warnings', 'summary_metadata') if integrated else (
            'translation_segments', 'summary_points', 'source_segments', 'warnings', 'metadata')
        details = {k: result[k] for k in fields if k in result}
        row = one(await self.db.rpc('save_text_result', {**self.key,
            'p_status': meta['status'], 'p_translation': translation,
            'p_summary': summary, 'p_details': details}))
        if not isinstance(row.get('result_id'), str) or type(row.get('is_new')) is not bool:
            raise HTTPException(502, 'DB 저장 응답 형식이 올바르지 않습니다.')
