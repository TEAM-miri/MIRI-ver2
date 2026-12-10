import asyncio
import logging
from contextlib import asynccontextmanager
from contextvars import ContextVar
from time import perf_counter, monotonic
from uuid import uuid4

from starlette.responses import JSONResponse

logger = logging.getLogger("uvicorn.error.miri")
request_id: ContextVar[str] = ContextVar("request_id", default="untracked")
request_deadline: ContextVar[float | None] = ContextVar("request_deadline", default=None)
error_context: ContextVar[dict | None] = ContextVar("error_context", default=None)


def bind_log_user(user):
    context = error_context.get()
    if context is not None:
        context['user'] = user


def record_error(stage, error, code=None):
    """Only internal fixed codes/technical facts; never exception messages or bodies."""
    context = error_context.get()
    if context is None or len(context['events']) >= 4:
        return
    status = getattr(error, 'status_code', 504 if isinstance(error, TimeoutError) else 500)
    if type(status) is not int or not 400 <= status <= 599:
        status = 500
    # Caller-supplied code must be from our small, explicit internal vocabulary.
    allowed = {'AI_VALIDATION_FAILED', 'TEXT_GENERATION_FAILED', 'TEXT_TIMEOUT',
               'MEANING_REVIEW_INVALID', 'MEANING_REVIEW_REJECTED',
               'VOCABULARY_ALL_REJECTED', 'VOCABULARY_NO_CANDIDATES'}
    safe_code = code if code in allowed else f'HTTP_{status}'
    stages = {'ocr', 'vocab_llm', 'text_llm', 'db_save', 'other'}
    event = {'stage': stage if stage in stages else 'other', 'code': safe_code, 'status': status}
    if event not in context['events']:
        context['events'].append(event)


@asynccontextmanager
async def timed_stage(name):
    started = perf_counter()
    outcome = "error"
    context = error_context.get()
    count = len(context['events']) if context is not None else 0
    try:
        yield
        outcome = "success"
    except Exception as error:
        if context is None or len(context['events']) == count:
            record_error({'llm': 'vocab_llm', 'summary': 'text_llm', 'translation': 'text_llm'}.get(name, name), error)
        raise
    finally:
        logger.info("request_id=%s stage=%s outcome=%s duration_ms=%.1f",
                    request_id.get(), name, outcome, (perf_counter() - started) * 1000)


class RequestTrackingMiddleware:
    def __init__(self, app, timeout_seconds=90.0, summary_timeout_seconds=None):
        self.app = app
        self.timeout_seconds = timeout_seconds
        self.summary_timeout_seconds = summary_timeout_seconds

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        identifier = str(uuid4())  # Never trust a caller-controlled logging ID.
        token = request_id.set(identifier)
        path_parts = scope['path'].strip('/').split('/')
        vocabulary_save = (scope['method'] == 'POST' and len(path_parts) == 5
                           and path_parts[:3] == ['api', 'v1', 'pages']
                           and path_parts[4] == 'vocabulary')
        # Allow the 120-second local meaning review plus auth/DB overhead.
        timeout_seconds = max(self.timeout_seconds, 130) if vocabulary_save else self.timeout_seconds
        if self.summary_timeout_seconds is not None and scope['method'] == 'POST' and scope['path'] in {'/api/v1/text/summary', '/api/v1/scan'}:
            timeout_seconds = max(timeout_seconds, self.summary_timeout_seconds)
        deadline_token = request_deadline.set(monotonic() + timeout_seconds)
        context = {'user': None, 'events': []}
        context_token = error_context.set(context)
        scope.setdefault("state", {})["request_id"] = identifier
        started = perf_counter()
        response_started = False
        status = 500

        async def tracked_send(message):
            nonlocal response_started, status
            if message["type"] == "http.response.start":
                response_started = True
                status = message["status"]
                headers = list(message.get("headers", []))
                headers.append((b"x-request-id", identifier.encode("ascii")))
                message = {**message, "headers": headers}
            await send(message)

        try:
            if vocabulary_save or (scope["path"].rstrip('/') in {"/api/v1/scan", "/api/v1/text/summary", "/api/v1/text/translation"} and scope["method"] == "POST"):
                async with asyncio.timeout(timeout_seconds):
                    await self.app(scope, receive, tracked_send)
            else:
                await self.app(scope, receive, tracked_send)
        except TimeoutError:
            if response_started:
                raise
            await JSONResponse({"detail": "전체 분석 제한 시간이 초과되었습니다."}, status_code=504)(scope, receive, tracked_send)
        except Exception:
            if response_started:
                raise
            await JSONResponse({"detail": "서버 내부 오류가 발생했습니다."}, status_code=500)(scope, receive, tracked_send)
        finally:
            # No raw path, query, body, token, provider exception or user ID.
            logger.info("request_id=%s status=%s duration_ms=%.1f", identifier, status, (perf_counter() - started) * 1000)
            try:
                if status >= 400 and not context['events']:
                    from fastapi import HTTPException
                    record_error('other', HTTPException(status))
                if context['user'] is not None and context['events']:
                    from backend.services.error_log_service import write_error_logs
                    await write_error_logs(context['user'], identifier, context['events'],
                                           round((perf_counter() - started) * 1000))
            finally:
                error_context.reset(context_token)
                request_id.reset(token)
                request_deadline.reset(deadline_token)
