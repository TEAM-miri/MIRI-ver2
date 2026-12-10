"""Bounded FIFO admission for a single ASGI event loop (one worker per GPU)."""
import asyncio
from collections import deque
from contextlib import asynccontextmanager

from fastapi import HTTPException


class InferenceQueue:
    def __init__(self):
        self.active = 0
        self.waiters = deque()
        self.condition = asyncio.Condition()

    @asynccontextmanager
    async def slot(self, limit, max_waiters, wait_seconds):
        ticket = object()
        acquired = False
        async with self.condition:
            if self.active >= limit or self.waiters:
                if len(self.waiters) >= max_waiters:
                    raise HTTPException(503, 'AI 대기열이 가득 찼습니다. 잠시 후 다시 시도해 주세요.',
                                        headers={'Retry-After': '2'})
            self.waiters.append(ticket)
            try:
                async with asyncio.timeout(wait_seconds):
                    while self.waiters[0] is not ticket or self.active >= limit:
                        await self.condition.wait()
                    self.active += 1
                    acquired = True
            except TimeoutError:
                raise HTTPException(503, 'AI 대기 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요.',
                                    headers={'Retry-After': '2'}) from None
            finally:
                self.waiters.remove(ticket)
                self.condition.notify_all()
        try:
            yield
        finally:
            if acquired:
                async with self.condition:
                    self.active -= 1
                    self.condition.notify_all()
