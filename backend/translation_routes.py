"""Translate previously extracted text; no OCR; optional confirmed-page cache."""
from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from backend.auth import AuthenticatedUser, get_current_user
from backend.rate_limit import require_scan_access
from backend.request_tracking import timed_stage
from backend.services.text_service import generate_text
from backend.summary_schemas import TextInput, TextMetadata, SourceSegment, NonEmpty


class TranslationMetadata(TextMetadata):
    task: Literal['translate']


class TranslationData(BaseModel):
    extracted_text: str
    source_segments: list[SourceSegment]
    translation: NonEmpty
    translation_segments: list[SourceSegment] = Field(min_length=1)
    warnings: list[NonEmpty]
    metadata: TranslationMetadata


class TranslationResponse(BaseModel):
    status: Literal['success'] = 'success'
    data: TranslationData


router = APIRouter(prefix='/api/v1/text', tags=['translation'])


@router.post('/translation', response_model=TranslationResponse, dependencies=[Depends(require_scan_access)])
async def create_translation(body: TextInput, user: AuthenticatedUser = Depends(get_current_user)):
    async with timed_stage('translation'):
        data = await generate_text(body.text, source_language=body.source_language,
                                   target_language=body.target_language, task='translate', user=user, page_id=body.page_id)
    return {'status': 'success', 'data': data}
