"""Request-local optional callback; synchronous scan requests need no job writes."""
from contextvars import ContextVar

callback = ContextVar('job_progress_callback', default=None)


async def notify(stage, page_id=None):
    handler = callback.get()
    if handler is not None:
        await handler(stage, page_id)
