"""The only privileged DB operation: creating trusted quiz questions.

All reads/submissions retain the caller JWT. Never accept user_id or answers
from the HTTP creation request. Keys are not logged or returned.
"""
import os
import httpx
from fastapi import HTTPException


async def create_quiz(db, book_id, questions):
    key = (os.getenv('SUPABASE_SECRET_KEY', '').strip()
           or os.getenv('SUPABASE_SERVICE_ROLE_KEY', '').strip())
    if not key:
        raise HTTPException(503, 'QUIZ_SERVER_KEY_NOT_CONFIGURED')
    # Ownership is checked with the user's JWT before crossing the privileged boundary.
    await db.rpc('get_book_pages', {'p_book_id': str(book_id)})
    try:
        async with httpx.AsyncClient(timeout=12) as client:
            response = await client.post(db.url + '/rest/v1/rpc/create_quiz',
                headers={'apikey': key, **({} if key.startswith('sb_secret_') else {'Authorization':'Bearer ' + key})},
                json={'p_user_id': db.user.id, 'p_book_id': str(book_id), 'p_questions': questions})
        if response.status_code != 200:
            raise HTTPException(503 if response.status_code in (401, 403, 429) or response.status_code >= 500 else 502,
                                '퀴즈 생성 DB 요청을 처리하지 못했습니다.')
        rows = response.json()
        from uuid import UUID
        if not isinstance(rows, list) or len(rows) != 1 or rows[0]['question_count'] != len(questions):
            raise ValueError()
        return str(UUID(rows[0]['attempt_id']))
    except (httpx.RequestError, TimeoutError):
        raise HTTPException(503, '퀴즈 DB 연결이 지연되었습니다.') from None
    except (ValueError, KeyError, TypeError):
        raise HTTPException(502, '퀴즈 생성 응답 형식이 올바르지 않습니다.') from None
