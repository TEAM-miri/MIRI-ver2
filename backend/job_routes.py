"""Durable job identity/result references; bounded single-process execution.

The DB stores state, not uploaded images. Abrupt process loss cannot replay an
image; a failed/interrupted job must be retried with a new request_id.
"""
import asyncio
import hashlib
import io
import logging
import time
from uuid import UUID
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from starlette.datastructures import Headers
from starlette.concurrency import run_in_threadpool
from backend.auth import get_current_user
from backend.rate_limit import require_scan_access
from backend.services.db_service import Database
from backend.services.image_validation import validate_image
from backend.request_tracking import request_deadline, error_context, record_error, request_id
from backend.services.job_progress import callback

router = APIRouter(prefix='/api/v1/jobs', tags=['analysis-jobs'])
tasks = set()
admission = asyncio.Lock()
logger = logging.getLogger('uvicorn.error.miri')


async def update(db, job_id, status, **values):
    return await db.rpc('update_analysis_job', {'p_job_id': job_id, 'p_status': status,
                                              **{'p_' + k: v for k, v in values.items()}})


async def execute_job(user, job_id, content, content_type, options):
    from backend.main import process_image_to_vocabulary
    from backend.db_routes import create_list, CreateInput
    from backend.services.rag_service import index_page
    db = Database(user)
    deadline = request_deadline.set(time.monotonic() + 360)
    context = error_context.set({'user': user, 'events': []})
    progress_state = {'stage': 'ocr'}
    progress_lock = asyncio.Lock()
    async def progress(stage, page_id):
        async with progress_lock:
            await update(db, job_id, 'running', stage=stage, **({'page_id':page_id} if page_id else {}))
            progress_state['stage'] = stage
    async def heartbeat():
        while True:
            await asyncio.sleep(120)
            async with progress_lock:
                try:
                    await update(db, job_id, 'running', stage=progress_state['stage'])
                except HTTPException as exc:
                    logger.warning('job_id=%s heartbeat_failed status=%s', job_id, exc.status_code)
                    if exc.status_code == 409:
                        return
    pulse = asyncio.create_task(heartbeat())
    progress_token = callback.set(progress)
    started = time.monotonic()
    try:
        async with asyncio.timeout(360):
            await update(db, job_id, 'running', stage='ocr')
            file = UploadFile(io.BytesIO(content), filename='upload', headers=Headers({'content-type': content_type}))
            scan = await process_image_to_vocabulary(file=file, page_id=None, user=user, **options)
            data = scan.data.model_dump(mode='json')
            page_id = data['metadata']['book_page']['page_id']
            refs = {'page_id': page_id, 'vocabulary_list_id': None,
                    'entry_count': 0, 'summary_status': data['summary_metadata'].get('status', 'disabled'),
                    'summary_available': bool(data.get('summary_points')),
                    'summary_review_status': data['summary_metadata'].get('review_status'),
                    'settings': {k:options[k] for k in ('level','meaning_language')},
                    'llm_model': data['metadata'].get('model'),
                    'prompt_version': data['metadata'].get('prompt_version'),
                    'requested_count': options['word_count']}
            # Persist bounded diagnostics, not source text or raw model responses.
            meta = data['metadata']
            refs['vocabulary_status'] = meta.get('vocabulary_status') or ('complete' if data['vocabulary'] else 'failed')
            refs['vocabulary_error_code'] = meta.get('vocabulary_error_code') or ('VOCABULARY_NO_CANDIDATES' if not data['vocabulary'] else None)
            refs['vocabulary_error_message'] = '단어 생성에 실패했습니다. 다시 시도해 주세요.' if not data['vocabulary'] else None
            refs['vocabulary_diagnostics'] = {k: meta[k] for k in (
                'model_candidate_count', 'returned_word_count', 'missing_word_count', 'model_calls', 'rejection_counts') if k in meta}
            await progress('vocabulary', page_id)
            await update(db, job_id, 'running', result=refs)
            if data['vocabulary']:
                fields = {'lemma', 'reading', 'surface_form', 'context_meaning', 'example_sentence', 'source_context', 'pos', 'source_offset'}
                result = await create_list(UUID(page_id), CreateInput(
                    llm_model=data['metadata']['model'], prompt_version=data['metadata']['prompt_version'],
                    meaning_language=options['meaning_language'], level=options['level'],
                    requested_count=options['word_count'],
                    entries=[{k:v for k,v in entry.items() if k in fields} for entry in data['vocabulary']]), user)
                refs.update(vocabulary_list_id=result['data']['list_id'], entry_count=result['data']['entry_count'])
            await progress('indexing', page_id)
            await update(db, job_id, 'running', result=refs)
            indexed = await index_page(db, options['book_id'], UUID(page_id))
            await update(db, job_id, 'done', result={**refs, 'indexed': indexed['indexed']})
    except BaseException as exc:
        if not isinstance(exc, (Exception, asyncio.CancelledError)):
            raise
        code = 'JOB_INTERRUPTED' if isinstance(exc, asyncio.CancelledError) else (
            'JOB_TIMEOUT' if isinstance(exc, TimeoutError) else
            exc.reason if hasattr(exc, 'reason') and exc.reason in {'IMAGE_TOO_DARK','IMAGE_TOO_BRIGHT','MULTIPLE_PAGES_SUSPECTED','NO_TEXT','LOW_OCR_CONFIDENCE'} else
            f'HTTP_{exc.status_code}' if isinstance(exc, HTTPException) else 'JOB_FAILED')
        if not error_context.get()['events']:
            record_error('other', HTTPException(getattr(exc, 'status_code', 500)), code)
        try:
            await update(db, job_id, 'failed', error_code=code,
                         error_message='분석 작업이 완료되지 않았습니다. 새 요청 ID로 다시 시도해 주세요.')
        except Exception:
            logger.error('job_id=%s status_update_failed code=%s', job_id, code)
        if isinstance(exc, asyncio.CancelledError):
            raise
    finally:
        pulse.cancel()
        await asyncio.gather(pulse, return_exceptions=True)
        try:
            events = error_context.get()['events']
            if user is not None and events:
                from backend.services.error_log_service import write_error_logs
                await write_error_logs(user, request_id.get(), events, round((time.monotonic()-started)*1000))
        finally:
            callback.reset(progress_token)
            request_deadline.reset(deadline)
            error_context.reset(context)


@router.post('', status_code=202, dependencies=[Depends(require_scan_access)])
async def create_job(file: UploadFile = File(...), request_id: UUID = Form(...),
                     book_id: UUID = Form(...), page_number: int = Form(..., ge=1, le=100000),
                     level: str = Form('beginner', pattern='^(beginner|intermediate|advanced)$'),
                     word_count: int = Form(10, ge=1, le=20),
                     meaning_language: str = Form('ko', pattern='^(ko|en|ja)$'),
                     source_language: str | None = Form(None, pattern='^(ko|en|ja)$'),
                     include_summary: bool = Form(True), user=Depends(get_current_user)):
    try:
        if file.content_type not in {'image/jpeg', 'image/png', 'image/webp'}:
            raise HTTPException(415, '지원하지 않는 이미지 형식입니다.')
        content = await file.read(15 * 1024 * 1024 + 1)
        if len(content) > 15 * 1024 * 1024:
            raise HTTPException(413, '이미지 크기는 15MB 이하여야 합니다.')
        await run_in_threadpool(validate_image, content, file.content_type)
        options = dict(book_id=book_id, page_number=page_number, level=level, word_count=word_count,
                       meaning_language=meaning_language, source_language=source_language, include_summary=include_summary)
        async with admission:
            if len(tasks) >= 4:
                raise HTTPException(503, '분석 대기 작업이 가득 찼습니다.', headers={'Retry-After':'10'})
            db = Database(user)
            rows = await db.rpc('create_analysis_job', {'p_request_id': str(request_id), 'p_book_id': str(book_id),
                'p_request': {**options, 'book_id': str(book_id), 'image_sha256': hashlib.sha256(content).hexdigest()}})
            if len(rows) != 1 or rows[0].get('status') not in {'pending','running','done','failed'} or type(rows[0].get('is_new')) is not bool:
                raise HTTPException(502, '작업 생성 응답 형식이 올바르지 않습니다.')
            try:
                job_id = str(UUID(rows[0]['job_id']))
            except (ValueError, KeyError, TypeError):
                raise HTTPException(502, '작업 ID 응답 형식이 올바르지 않습니다.') from None
            if rows[0]['is_new']:
                task = asyncio.create_task(execute_job(user, job_id, content, file.content_type, options))
                tasks.add(task)
                task.add_done_callback(tasks.discard)
        return {'status':'success', 'data': rows[0]}
    finally:
        await file.close()


@router.get('/{job_id}')
async def get_job(job_id: UUID, user=Depends(get_current_user)):
    rows = await Database(user).rpc('get_analysis_job', {'p_job_id': str(job_id)})
    if len(rows) != 1:
        raise HTTPException(502, '작업 조회 응답 형식이 올바르지 않습니다.')
    return {'status':'success', 'data': rows[0]}
