"""Summarize caller-confirmed OCR text without another image/OCR request."""
from fastapi import APIRouter, Depends

from backend.auth import AuthenticatedUser, get_current_user
from backend.rate_limit import require_scan_access
from backend.request_tracking import timed_stage
from backend.services.summary_service import summarize_text
from backend.summary_schemas import SummaryInput, SummaryResponse


router = APIRouter(prefix='/api/v1/text', tags=['summary'])


@router.post('/summary', response_model=SummaryResponse, dependencies=[Depends(require_scan_access)])
async def create_summary(body: SummaryInput, user: AuthenticatedUser = Depends(get_current_user)):
    async with timed_stage('summary'):
        data = await summarize_text(body.text, source_language=body.source_language,
                                    target_language=body.target_language, user=user, page_id=body.page_id)
    return {'status': 'success', 'data': data}
