import logging
import os
import time
import asyncio
from contextlib import asynccontextmanager
from uuid import UUID
from typing import Annotated
from backend.auth import AuthenticatedUser, get_current_user

from fastapi import Depends, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from backend.services.ocr_quality import RetakeRequired, inspect_exposure
from starlette.concurrency import run_in_threadpool

from backend import config  # noqa: F401
from backend.schemas import ScanResponse, ScanResponseData
from backend.services.llm_service import generate_vocabulary
from backend.services.reading_service import attach_summary
from backend.services.ocr_service import extract_text_from_image
from backend.services.ocr_cache import OCRCache
from backend.services.image_validation import validate_image
from backend.rate_limit import ScanRateLimiter, require_scan_access
from backend.request_tracking import RequestTrackingMiddleware, timed_stage, request_deadline
from backend.upload_limit import UploadLimitMiddleware
from backend.db_routes import router as db_router
from backend.summary_routes import router as summary_router
from backend.translation_routes import router as translation_router
from backend.book_routes import router as book_router
from backend.book_routes import BookPageInput, register_page
from backend.services.db_service import Database
from backend.services.job_progress import notify as job_progress
from backend.job_routes import router as job_router
from backend.learning_routes import router as learning_router

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app):
    if os.getenv('JOB_MAINTENANCE_ON_STARTUP', 'false').lower() == 'true':
        from backend.services.job_maintenance import expire_stale_jobs
        try:
            count = await expire_stale_jobs()
            logger.info('expired_analysis_jobs=%s', count)
        except RuntimeError:
            # Per-job GET still expires stale jobs; a maintenance outage must not
            # prevent unrelated API reads or expose server credentials.
            logger.warning('analysis_job_startup_maintenance_failed')
    yield
    from backend.job_routes import tasks
    running = list(tasks)
    for task in running:
        task.cancel()
    if running:
        await asyncio.gather(*running, return_exceptions=True)


app = FastAPI(title="MIRI Backend API", version="1.0.0", lifespan=lifespan)
app.state.ocr_cache = OCRCache()
@app.exception_handler(RetakeRequired)
async def retake_handler(request, exc: RetakeRequired):
    return JSONResponse(status_code=422, content={
        "detail": exc.detail, "status": "retake_required",
        "reason": exc.reason, "retake_required": True,
    })


app.include_router(db_router)
app.include_router(summary_router)
app.include_router(translation_router)
app.include_router(book_router)
app.include_router(job_router)
app.include_router(learning_router)
app.state.scan_limiter = ScanRateLimiter(limit=int(os.getenv("SCAN_REQUESTS_PER_MINUTE", "5")))
scan_timeout = float(os.getenv("SCAN_TIMEOUT_SECONDS", "90"))
if not 0 < scan_timeout < float("inf"):
    raise ValueError("SCAN_TIMEOUT_SECONDS must be finite and positive")
app.add_middleware(UploadLimitMiddleware)
app.add_middleware(RequestTrackingMiddleware, timeout_seconds=scan_timeout, summary_timeout_seconds=180)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[origin.strip() for origin in os.getenv("CORS_ORIGINS", "http://localhost:3000,http://localhost:5173").split(",") if origin.strip()],
    allow_credentials=False,
    allow_methods=["GET", "POST", "DELETE"],
    allow_headers=["Content-Type", "Authorization"],
    expose_headers=["X-Request-ID", "Retry-After"],
)

ALLOWED_MIME_TYPES = {"image/jpeg", "image/png", "image/webp"}
MAX_FILE_SIZE = 15 * 1024 * 1024


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.post("/api/v1/scan", response_model=ScanResponse, dependencies=[Depends(require_scan_access)])
async def process_image_to_vocabulary(
    file: UploadFile = File(..., description=(
        "분석할 최종 이미지 파일. 앱에서 영역을 잘랐다면 잘린 이미지를 보내세요. "
        "서버는 업로드된 영역만 검사·OCR 처리하며 별도 자르기 좌표는 받지 않습니다."
    )),
    level: str = Form("초급", pattern="^(초급|중급|고급|beginner|intermediate|advanced)$"),
    word_count: int = Form(10, ge=1, le=20),
    source_language: str | None = Form(None, pattern="^(en|ko|ja)$"),
    meaning_language: str = Form("ko", pattern="^(en|ko|ja)$"),
    include_summary: bool = Form(True),
    page_id: UUID | None = Form(None),
    book_id: Annotated[UUID | None, Form()] = None,
    page_number: Annotated[int | None, Form(ge=1, le=100000)] = None,
    user: AuthenticatedUser = Depends(get_current_user),
):
    started = time.monotonic()
    try:
        if (book_id is None) != (page_number is None) or (book_id is not None and page_id is not None):
            raise HTTPException(422, '책 ID와 페이지 번호를 함께 보내고, 기존 페이지 ID와는 함께 보내지 마세요.')
        if file.content_type not in ALLOWED_MIME_TYPES:
            raise HTTPException(415, "지원하지 않는 파일 형식입니다. JPG, PNG 또는 WEBP 파일만 업로드 가능합니다.")
        # Bound the in-memory copy even when the multipart upload is larger.
        file_bytes = await file.read(MAX_FILE_SIZE + 1)
        if len(file_bytes) > MAX_FILE_SIZE:
            raise HTTPException(413, "파일 용량이 너무 큽니다. 최대 15MB까지만 허용됩니다.")
        if not file_bytes:
            raise HTTPException(422, "빈 이미지 파일은 처리할 수 없습니다.")
        await run_in_threadpool(validate_image, file_bytes, file.content_type)
        await run_in_threadpool(inspect_exposure, file_bytes)

        await job_progress('ocr')
        async with timed_stage("ocr"):
            # Authentication and upload checks still run on every retry.
            # Only OCR is reused; vocabulary always uses the current learning settings.
            cache = app.state.ocr_cache
            cache_key = cache.key(user.id, file_bytes) if user is not None else None
            ocr_result = cache.get(cache_key) if cache_key is not None else None
            if ocr_result is None:
                ocr_result = await extract_text_from_image(file_bytes)
                if cache_key is not None:
                    cache.put(cache_key, ocr_result)
            extracted_text = ocr_result.text
        registered = None
        if book_id is not None:
            async with timed_stage('db_save'):
                db = Database(user)
                registered = await register_page(db, book_id, BookPageInput(
                    page_number=page_number, language=source_language or ocr_result.language,
                    ocr_text=extracted_text))
                page_id = UUID(registered['page_id'])
                saved = await db.get_page(page_id)
                extracted_text = saved['confirmed_text']
        await job_progress('vocabulary', str(page_id) if page_id else None)
        async with timed_stage("llm"):
            generated = await generate_vocabulary(extracted_text, level, word_count,
                source_language=source_language or ocr_result.language, meaning_language=meaning_language,
                allow_empty=include_summary)
        if include_summary:
            await job_progress('summary')
        async with timed_stage("summary"):
            generated = await attach_summary(generated, include_summary=include_summary,
                source_language=source_language or ocr_result.language, meaning_language=meaning_language,
                user=user, page_id=page_id,
                timeout_seconds=min(120, (request_deadline.get() or started + scan_timeout) - time.monotonic() - 2))
        generated['metadata']['pipeline_ms'] = round((time.monotonic() - started) * 1000)
        if registered is not None:
            generated['metadata']['book_page'] = {'book_id': str(book_id), 'page_number': page_number, **registered}
        return ScanResponse(data=ScanResponseData(**generated,
                                                ocr_review_required=ocr_result.review_required))
    except HTTPException:
        raise
    except Exception:
        logger.error("Unexpected scan pipeline failure")
        raise HTTPException(500, "이미지 처리 중 서버 내부 오류가 발생했습니다.") from None
    finally:
        await file.close()
