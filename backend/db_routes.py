"""Explicit confirmed-text storage API; scan results are not silently persisted."""
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Path
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError, model_validator

from backend.auth import AuthenticatedUser, get_current_user
from backend.services.db_service import Database
from ai import vocabulary as vocabulary_contract
from backend.services.llm_service import require_valid_meanings
from backend.rate_limit import require_scan_access
from backend.services.scan_summary import ScanSummary, save_scan_summary

router = APIRouter(prefix='/api/v1', tags=['database'])
Text = Annotated[str, StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=15000)]
ShortText = Annotated[str, StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=200)]
Hash = Annotated[str, StringConstraints(pattern=r'^[0-9a-f]{64}$')]
Language = Literal['en', 'ko', 'ja']


class Input(BaseModel):
    model_config = ConfigDict(extra='forbid')


class PageInput(Input):
    language: Language
    ocr_text: Text
    confirmed_text: Text
    image_hash: Hash | None = None
    scan_summary: ScanSummary | None = Field(default=None, exclude=True)


class Settings(Input):
    llm_model: ShortText
    prompt_version: ShortText
    meaning_language: Language = 'ko'
    level: Literal['beginner', 'intermediate', 'advanced'] = 'beginner'
    requested_count: int = Field(default=10, ge=1, le=50, strict=True)


class Entry(Input):
    lemma: ShortText
    reading: ShortText | None = None
    pos: Annotated[str, StringConstraints(strict=True, pattern=r"^[a-z][a-z_ -]{0,49}$")] | None = None
    source_offset: int | None = Field(default=None, ge=0, le=2147483647, strict=True)
    surface_form: ShortText
    context_meaning: Text
    example_sentence: Text
    source_context: Text | None = Field(default=None, exclude=True)

    @model_validator(mode='after')
    def check_source_context(self):
        if self.source_context is not None and self.source_context != self.example_sentence:
            raise ValueError('example_sentence must equal source_context')
        return self


class CreateInput(Settings):
    entries: list[Entry] | None = Field(default=None, min_length=1, max_length=50)
    title: ShortText | None = None


class SaveInput(Input):
    title: ShortText | None = None


class PageResult(BaseModel):
    page_id: UUID
    content_hash: Hash
    is_new: bool


class FoundPage(BaseModel):
    page_id: UUID
    language: Language
    ocr_text: str
    confirmed_text: Text
    content_hash: Hash


class CachedEntry(Entry):
    model_config = ConfigDict(extra='ignore')
    in_source: bool
    meaning_check: Literal['unchecked', 'pass', 'fail']


class CacheResult(BaseModel):
    cache_hit: bool
    generation_id: UUID | None
    entries: list[CachedEntry] | None
    language: Language
    meaning_language: Language
    level: Literal['beginner', 'intermediate', 'advanced']
    requested_count: int = Field(ge=1, le=50)


class CreatedResult(BaseModel):
    list_id: UUID
    generation_id: UUID
    entry_count: int = Field(ge=1, le=50)
    cache_hit: bool


class SavedResult(BaseModel):
    list_id: UUID
    title: str
    saved_at: datetime


class WordResult(BaseModel):
    lemma: str
    reading: str | None


class StoredEntry(BaseModel):
    pos: str | None = None
    source_offset: int | None = None
    position: int
    surface_form: str
    context_meaning: str
    example_sentence: str
    in_source: bool
    meaning_check: Literal['unchecked', 'pass', 'fail']
    words: WordResult


class ListResult(BaseModel):
    id: UUID
    title: str
    saved_at: datetime | None
    page_id: UUID
    generation_id: UUID
    vocab_entries: list[StoredEntry]


def payload(value):
    return {'p_' + key: item for key, item in value.model_dump(mode='json').items()}


def result(model, data):
    try:
        return {'status': 'success', 'data': model.model_validate(data).model_dump(mode='json')}
    except ValidationError:
        raise HTTPException(502, 'DB 응답 형식이 올바르지 않습니다.') from None


def one(rows):
    if len(rows) != 1:
        raise HTTPException(502, 'DB 응답 형식이 올바르지 않습니다.')
    return rows[0]


@router.post('/pages')
async def create_page(body: PageInput, user: AuthenticatedUser = Depends(get_current_user)):
    summary = None
    if body.scan_summary is not None:
        if body.ocr_text != body.confirmed_text:
            raise HTTPException(422, '본문을 수정한 경우 기존 스캔 요약을 함께 저장할 수 없습니다.')
        summary = body.scan_summary.checked_result(body.confirmed_text, body.language)
    rows = await Database(user).rpc('upsert_source_page', payload(body))
    response = result(PageResult, one(rows))
    if summary is not None:
        await save_scan_summary(user, response['data']['page_id'], body.confirmed_text, body.language, summary)
    return response


@router.get('/pages/by-image/{image_hash}')
async def find_page(image_hash: Annotated[str, Path(pattern=r'^[0-9a-f]{64}$')],
                    user: AuthenticatedUser = Depends(get_current_user)):
    rows = await Database(user).rpc('find_page_by_image', {'p_image_hash': image_hash})
    return result(FoundPage, one(rows)) if rows else {'status': 'success', 'data': None}


@router.post('/pages/{page_id}/cache')
async def find_cache(page_id: UUID, body: Settings, user: AuthenticatedUser = Depends(get_current_user)):
    rows = await Database(user).rpc('get_cached_generation', {'p_page_id': str(page_id), **payload(body)})
    return result(CacheResult, one(rows))


@router.post('/pages/{page_id}/vocabulary', dependencies=[Depends(require_scan_access)])
async def create_list(page_id: UUID, body: CreateInput, user: AuthenticatedUser = Depends(get_current_user)):
    db = Database(user)
    page = await db.get_page(page_id)
    settings = Settings.model_validate(body.model_dump(include=set(Settings.model_fields)))
    cached = result(CacheResult, one(await db.rpc('get_cached_generation', {
        'p_page_id': str(page_id), **payload(settings),
    })))['data']
    entries = cached['entries'] if cached['cache_hit'] else [entry.model_dump() for entry in body.entries or []]
    if not entries or len(entries) > body.requested_count:
        raise HTTPException(422, '저장할 단어가 없거나 요청한 단어 수를 초과했습니다.')
    if cached['cache_hit'] and any(not entry['in_source'] for entry in entries):
        raise HTTPException(422, '캐시에 원문 확인이 필요한 항목이 있어 저장을 보류했습니다.')
    # A cache hit ignores supplied entries in the DB: validate what will be saved.
    vocabulary = [{key: entry.get(key) for key in Entry.model_fields if key not in {'source_context', 'pos', 'source_offset'}} | {
        'source_context': entry['example_sentence'],
    } for entry in entries]
    # Validate grounding before the separate model meaning review.
    try:
        vocabulary_contract.validate_output({'vocabulary': vocabulary}, page['confirmed_text'],
            source_language=page['language'], word_count=body.requested_count)
    except vocabulary_contract.AIError:
        raise HTTPException(422, '단어와 예문이 저장된 원문과 일치해야 합니다. 본문을 수정했다면 다시 생성해 주세요.') from None
    await require_valid_meanings({'extracted_text': page['confirmed_text'], 'vocabulary': vocabulary,
        'metadata': {'source_language': page['language'], 'meaning_language': body.meaning_language,
                     'model': body.llm_model, 'prompt_version': body.prompt_version}})
    rows = await db.rpc('create_vocab_list', {'p_page_id': str(page_id), **payload(body)})
    return result(CreatedResult, one(rows))


@router.get('/vocabulary/{list_id}')
async def get_list(list_id: UUID, user: AuthenticatedUser = Depends(get_current_user)):
    return result(ListResult, await Database(user).get_list(list_id))


@router.post('/vocabulary/{list_id}/save')
async def save_list(list_id: UUID, body: SaveInput, user: AuthenticatedUser = Depends(get_current_user)):
    rows = await Database(user).rpc('save_vocab_list', {'p_list_id': str(list_id), **payload(body)})
    return result(SavedResult, one(rows))


@router.get('/vocabulary/{list_id}/settings')
async def get_list_settings(list_id: UUID, user=Depends(get_current_user)):
    return {'status': 'success', 'data': one(await Database(user).rpc(
        'get_vocab_list_settings', {'p_list_id': str(list_id)}))}
