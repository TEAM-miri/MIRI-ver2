"""User-scoped book, page, RAG and persisted question-history endpoints."""
from typing import Annotated, Literal
from uuid import UUID, uuid4
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError

from backend.auth import get_current_user
from backend.rate_limit import require_scan_access
from backend.services.db_service import Database
from backend.services import rag_service

router = APIRouter(prefix='/api/v1/books', tags=['books-rag'])
Text = Annotated[str, StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=15000)]
Language = Literal['en', 'ko', 'ja']


class Input(BaseModel):
    model_config = ConfigDict(extra='forbid')


class BookInput(Input):
    title: Annotated[str, StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=200)]
    language: Language | None = None


class BookPageInput(Input):
    page_number: int = Field(strict=True, ge=1, le=100000)
    language: Language
    ocr_text: Text
    confirmed_text: Text | None = None
    image_hash: Annotated[str, StringConstraints(pattern=r'^[0-9a-f]{64}$')] | None = None


class PageResult(BaseModel):
    page_id: UUID
    version: int = Field(ge=1, strict=True)
    content_hash: Annotated[str, StringConstraints(pattern=r'^[0-9a-f]{64}$')]
    is_new: bool = Field(strict=True)


class QuestionInput(Input):
    request_id: UUID | None = None
    question: Annotated[str, StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=2000)]
    meaning_language: Language = 'ko'


async def register_page(db, book_id, body):
    result = await db.rpc('register_book_page', {
        'p_book_id': str(book_id), 'p_page_number': body.page_number, 'p_language': body.language,
        'p_ocr_text': body.ocr_text, 'p_confirmed_text': body.confirmed_text or body.ocr_text,
        'p_image_hash': body.image_hash,
    })
    try:
        if not isinstance(result, list) or len(result) != 1:
            raise ValueError()
        return PageResult.model_validate(result[0]).model_dump(mode='json')
    except (ValidationError, ValueError):
        raise HTTPException(502, '페이지 등록 응답 형식이 올바르지 않습니다.') from None


@router.post('')
async def create_book(body: BookInput, user=Depends(get_current_user)):
    value = await Database(user).rpc('create_book', {'p_title': body.title, 'p_language': body.language})
    try:
        book_id = str(UUID(value))
    except (TypeError, ValueError, AttributeError):
        raise HTTPException(502, '책 생성 응답 형식이 올바르지 않습니다.') from None
    return {'status': 'success', 'data': {'book_id': book_id}}


@router.get('')
async def list_books(limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0),
                     user=Depends(get_current_user)):
    db = Database(user)
    await db.ensure_contract()
    rows = await db.request('GET', 'books', params={'user_id': 'eq.' + user.id,
        'select': 'id,title,language,created_at', 'order': 'created_at.desc,id.asc',
        'limit': str(limit), 'offset': str(offset)})
    if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
        raise HTTPException(502, '책 목록 응답 형식이 올바르지 않습니다.')
    return {'status': 'success', 'data': {'books': rows, 'limit': limit, 'offset': offset}}


@router.delete('/{book_id}')
async def delete_book(book_id: UUID, request: Request, user=Depends(get_current_user)):
    db = Database(user)
    await db.ensure_contract()
    rows = await db.request('DELETE', 'books', params={
        'id': 'eq.' + str(book_id), 'user_id': 'eq.' + user.id, 'select': 'id'})
    if not isinstance(rows, list) or rows not in ([], [{'id': str(book_id)}]):
        raise HTTPException(502, '책 삭제 응답 형식이 올바르지 않습니다.')
    # Cascade is owned by the DB transaction. Clear only this user's transient OCR.
    request.app.state.ocr_cache.clear_user(user.id)
    return {'status': 'success', 'data': {'book_id': str(book_id), 'deleted': bool(rows)}}


@router.get('/{book_id}/pages')
async def list_pages(book_id: UUID, user=Depends(get_current_user)):
    return {'status': 'success', 'data': await rag_service.get_pages(Database(user), book_id)}


@router.post('/{book_id}/pages')
async def create_page(book_id: UUID, body: BookPageInput, user=Depends(get_current_user)):
    return {'status': 'success', 'data': await register_page(Database(user), book_id, body)}


@router.post('/{book_id}/pages/{page_id}/index', dependencies=[Depends(require_scan_access)])
async def index_page(book_id: UUID, page_id: UUID, user=Depends(get_current_user)):
    return {'status': 'success', 'data': await rag_service.index_page(Database(user), book_id, page_id)}


@router.post('/{book_id}/questions', dependencies=[Depends(require_scan_access)])
async def ask_book(book_id: UUID, body: QuestionInput, user=Depends(get_current_user)):
    db = Database(user)
    if body.request_id is not None:
        from backend.services.qa_history import find_saved_answer
        previous = await find_saved_answer(db, book_id, str(body.request_id), body.question)
        if previous is not None:
            return {'status': 'success', 'data': previous}
    data = await rag_service.ask_book(db, book_id, body.question, body.meaning_language)
    request_id = str(body.request_id or uuid4())
    data['request_id'] = request_id
    data['history'] = {'saved': False, 'reason': 'no_answer'}
    if data['answer']:
        from backend.services.qa_history import save_answer
        data['history'] = await save_answer(db, book_id, request_id, body.question, data)
    return {'status': 'success', 'data': data}


@router.get('/{book_id}/questions')
async def question_history(book_id: UUID, limit: int = Query(20, ge=1, le=100),
                           before: datetime | None = None, user=Depends(get_current_user)):
    if before is not None and before.tzinfo is None:
        raise HTTPException(422, '조회 기준 시각에 시간대가 필요합니다.')
    rows = await Database(user).rpc('get_qa_logs', {'p_book_id': str(book_id),
        'p_limit': limit, 'p_before': before.isoformat() if before else None})
    return {'status': 'success', 'data': {'logs': rows,
        'next_before': rows[-1]['created_at'] if len(rows) == limit else None}}
