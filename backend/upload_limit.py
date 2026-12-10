"""Limit multipart bytes before the parser can spool an unbounded upload."""

from starlette.formparsers import MultiPartException
from starlette.responses import JSONResponse


class UploadLimitMiddleware:
    def __init__(self, app, max_bytes=16 * 1024 * 1024):
        self.app = app
        self.max_bytes = max_bytes  # 15 MiB file plus multipart overhead.

    async def __call__(self, scope, receive, send):
        if (scope["type"] != "http" or scope["method"] != "POST"
                or not scope["path"].startswith("/api/v1/")):
            return await self.app(scope, receive, send)

        limit = self.max_bytes if scope["path"].rstrip("/") == "/api/v1/scan" else 2 * 1024 * 1024

        async def reject():
            await JSONResponse({"detail": "업로드 요청 용량이 너무 큽니다."}, status_code=413)(scope, receive, send)

        for name, value in scope.get("headers", []):
            if name == b"content-length":
                try:
                    length = int(value)
                except ValueError:
                    continue  # Still enforce the actual received byte count.
                if length > limit:
                    return await reject()

        size = 0
        exceeded = False
        rejected = False

        async def limited_receive():
            nonlocal size, exceeded
            message = await receive()
            if message["type"] == "http.request":
                size += len(message.get("body", b""))
                if size > limit:
                    exceeded = True
                    # Starlette closes temporary upload files on MultiPartException.
                    raise MultiPartException("Upload request exceeds the byte limit")
            return message

        async def limited_send(message):
            nonlocal rejected
            if exceeded:
                if not rejected:
                    rejected = True
                    await reject()
            else:
                await send(message)

        await self.app(scope, limited_receive, limited_send)
