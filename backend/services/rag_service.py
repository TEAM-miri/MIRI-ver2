"""Request-scoped bridge to YONG-RAG's synchronous index_page/ask_book functions."""
from functools import partial
from types import SimpleNamespace
from uuid import UUID

import anyio
from fastapi import HTTPException

from ai import rag_ai
from backend.services.ollama_service import current_queue, settings, queue_settings
from backend.request_tracking import timed_stage

MODEL = 'qwen3-embedding:0.6b'


async def get_pages(db, book_id):
    rows = await db.rpc('get_book_pages', {'p_book_id': str(book_id), 'p_embed_model': MODEL})
    try:
        if not isinstance(rows, list):
            raise ValueError()
        seen = set()
        for row in rows:
            UUID(row['page_id'])
            if (type(row['page_number']) is not int or not 1 <= row['page_number'] <= 100000
                    or type(row['version']) is not int or row['version'] < 1
                    or type(row['indexed']) is not bool or row['page_number'] in seen):
                raise ValueError()
            seen.add(row['page_number'])
        return rows
    except (KeyError, TypeError, ValueError, AttributeError):
        raise HTTPException(502, '페이지 목록 응답 형식이 올바르지 않습니다.') from None


class RpcClient:
    """Only usable inside an AnyIO worker; JWT stays in the async Database instance."""
    def __init__(self, db):
        self.db = db
        self.hits = []

    async def call(self, name, params):
        if name not in {'get_book_pages', 'save_page_chunks', 'match_book_paragraphs'}:
            raise HTTPException(500, '지원하지 않는 RAG DB 작업입니다.')
        rows = await self.db.rpc(name, params)
        if name == 'match_book_paragraphs':
            if not isinstance(rows, list):
                raise HTTPException(502, '검색 응답 형식이 올바르지 않습니다.')
            self.hits = rows
        return rows

    def rpc(self, name, params):
        return SimpleNamespace(execute=lambda: SimpleNamespace(
            data=anyio.from_thread.run(self.call, name, params)))


async def run_ai(function, *args, **kwargs):
    _, _, limit = settings()
    max_queue, wait, _ = queue_settings()
    async with current_queue().slot(limit, max_queue, wait):
        try:
            # Do not abandon a blocking worker on cancellation: it may still be
            # using the GPU. Keep the slot until it exits (upstream timeout=120s).
            async with timed_stage('rag'):
                return await anyio.to_thread.run_sync(partial(function, *args, **kwargs))
        except HTTPException:
            raise
        except (TimeoutError, OSError):
            raise HTTPException(503, 'RAG 모델 서버에 연결하지 못했거나 응답이 지연되었습니다.') from None
        except (ValueError, KeyError, TypeError, RuntimeError, AttributeError):
            raise HTTPException(502, 'RAG 처리 결과 또는 출처 형식이 올바르지 않습니다.') from None


async def index_page(db, book_id, page_id):
    pages = await get_pages(db, book_id)
    current = next((p for p in pages if p['page_id'] == str(page_id)), None)
    if current is None:
        raise HTTPException(409, '선택한 책의 최신 페이지로 다시 요청해 주세요.')
    rows = await db.request('GET', 'source_pages', params={
        'id': 'eq.' + str(page_id), 'book_id': 'eq.' + str(book_id),
        'user_id': 'eq.' + db.user.id, 'select': 'id,confirmed_text', 'limit': '1',
    })
    if (not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict)
            or not isinstance(rows[0].get('confirmed_text'), str)):
        raise HTTPException(404, '색인할 원문을 찾을 수 없습니다.')
    # Use persisted text even if register_book_page deduplicated normalized text.
    if current['indexed']:
        return {'page_id': str(page_id), 'indexed': True, 'is_new': False,
                'saved_count': current['paragraph_count']}
    parts = rag_ai.segment_text(rows[0]['confirmed_text'])
    if not parts or len(parts) > 500 or any(len(p['text']) > 4000 for p in parts):
        raise HTTPException(422, '문단은 1~500개, 문단당 4,000자 이하여야 합니다. 문단 분할 규칙 확인이 필요합니다.')
    result = await run_ai(rag_ai.index_page, RpcClient(db), str(page_id), rows[0]['confirmed_text'])
    try:
        if (not isinstance(result, list) or len(result) != 1
                or type(result[0]['saved_count']) is not int or result[0]['saved_count'] < 1
                or type(result[0]['is_new']) is not bool or result[0]['dims'] != 1024):
            raise ValueError()
    except (TypeError, KeyError, ValueError):
        raise HTTPException(502, '문단 저장 응답 형식이 올바르지 않습니다.') from None
    latest = await get_pages(db, book_id)
    if not any(p['page_id'] == str(page_id) for p in latest):
        raise HTTPException(409, '색인 중 원문이 변경되었습니다. 최신 페이지를 다시 색인해 주세요.')
    return {'page_id': str(page_id), 'indexed': True, **result[0]}


async def ask_book(db, book_id, question, language):
    initial = await get_pages(db, book_id)  # Reject a foreign book before model access.
    client = RpcClient(db)
    result = await run_ai(rag_ai.ask_book, client, str(book_id), question, language=language)
    try:
        if (not isinstance(result, dict) or not isinstance(result.get('sources'), list)
                or not isinstance(result.get('source_ids'), list)
                or result.get('answer') is not None and not isinstance(result['answer'], str)):
            raise ValueError()
        known = {str(row['paragraph_id']): row for row in client.hits}
        ids = list(dict.fromkeys(result['source_ids']))
        if any(not isinstance(sid, str) or sid not in known for sid in ids):
            raise ValueError()
        if bool(ids) != bool((result.get('answer') or '').strip()):
            raise ValueError()
        # Rebuild sources from DB results, never trust generated page labels/text.
        latest = await get_pages(db, book_id)
        snapshot = lambda pages: {(p['page_id'], p['version'], p['indexed']) for p in pages}
        if snapshot(initial) != snapshot(latest):
            raise HTTPException(409, '답변 생성 중 페이지 또는 색인 상태가 변경되었습니다. 다시 질문해 주세요.')
        current = {p['page_id']: p for p in latest}
        sources = []
        for sid in ids:
            row = known[sid]
            page = current.get(row['page_id'])
            if page is None or not page['indexed'] or page['version'] != row['version']:
                raise HTTPException(409, '답변 생성 중 원문이 변경되었습니다. 다시 질문해 주세요.')
            sources.append({'book_id': str(book_id), 'paragraph_id': sid,
                'page_id': str(UUID(row['page_id'])), 'page_number': page['page_number'],
                'version': row['version'], 'chunk_index': row['chunk_index'], 'content': row['content'],
                'similarity': row.get('similarity')})
        meta = result['metadata']
        if not isinstance(meta, dict) or meta.get('status') not in {'ok', 'no_evidence', 'index_pending'}:
            raise ValueError()
        if (meta['status'] == 'ok') != bool(sources):
            raise ValueError()
        pending = [p['page_number'] for p in latest if not p['indexed']]
        # State can change while a worker runs. Derive an empty answer's state
        # from the authoritative latest page snapshot, not stale model metadata.
        status = 'ok' if sources else ('index_pending' if pending else 'no_evidence')
        return {'book_id': str(book_id), 'answer': result['answer'], 'sources': sources,
                'metadata': {**meta, 'status': status, 'pending_pages': pending}}
    except (KeyError, TypeError, ValueError, AttributeError):
        raise HTTPException(502, 'RAG 답변 또는 출처 형식이 올바르지 않습니다.') from None
