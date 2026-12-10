"""Persist only backend-grounded answers; history failure never discards an answer."""
from fastapi import HTTPException
from uuid import UUID


async def find_saved_answer(db, book_id, request_id, question):
    """A retry can reuse a completed answer without another inference call.

    The caller must allocate a new request ID when changing question/language.
    The DB contract does not store the requested answer language.
    """
    rows = await db.request('GET', 'qa_logs', params={
        'user_id': 'eq.' + db.user.id, 'request_id': 'eq.' + request_id, 'limit': '1',
        'select': 'id,book_id,question,answer,llm_model,qa_log_sources(rank,paragraph_id,page_id,page_number,version,similarity,page_chunks(content,chunk_index))'})
    if not isinstance(rows, list):
        raise HTTPException(502, '질문 이력 응답 형식이 올바르지 않습니다.')
    if not rows:
        return None
    try:
        row = rows[0]
        if row['book_id'] != str(book_id) or row['question'] != question:
            raise HTTPException(409, 'QA_CONFLICT')
        pages = await db.rpc('get_book_pages', {'p_book_id': str(book_id)})
        latest = {p['page_id'] for p in pages}
        sources = []
        for source in sorted(row['qa_log_sources'], key=lambda s: s['rank']):
            if source['paragraph_id'] is None or source['page_chunks'] is None:
                raise HTTPException(409, '이전 답변의 원문이 삭제되었습니다. 질문 이력에서 확인해 주세요.')
            sources.append({**{k: source[k] for k in ('page_id','page_number','version','similarity')},
                'paragraph_id': str(source['paragraph_id']), 'book_id': str(book_id),
                **source['page_chunks'], 'is_latest': source['page_id'] in latest})
        return {'book_id': str(book_id), 'answer': row['answer'], 'sources': sources,
            'request_id': request_id, 'metadata': {'status': 'ok', 'model': row['llm_model'],
                'api_called': False, 'history_replay': True, 'pending_pages': []},
            'history': {'saved': True, 'qa_id': row['id'], 'is_new': False}}
    except (KeyError, TypeError, ValueError):
        raise HTTPException(502, '질문 이력 응답 형식이 올바르지 않습니다.') from None


async def save_answer(db, book_id, request_id, question, data):
    model = data['metadata'].get('model')
    if not model:
        return {'saved': False, 'reason': 'missing_model'}
    try:
        rows = await db.rpc('save_qa_log', {'p_request_id': request_id, 'p_book_id': str(book_id),
            'p_question': question, 'p_answer': data['answer'], 'p_llm_model': model,
            'p_sources': [{'paragraph_id': int(s['paragraph_id']), 'similarity': s.get('similarity')}
                          for s in data['sources']]})
        if len(rows) != 1 or type(rows[0]['is_new']) is not bool or rows[0]['source_count'] != len(data['sources']):
            raise ValueError()
        return {'saved': True, 'qa_id': str(UUID(rows[0]['qa_id'])), 'is_new': rows[0]['is_new']}
    except HTTPException as exc:
        return {'saved': False, 'reason': 'QA_CONFLICT' if exc.status_code == 409 else 'history_unavailable'}
    except (KeyError, TypeError, ValueError):
        return {'saved': False, 'reason': 'invalid_history_response'}
