"""Single-process, fixed-window quota. Use shared storage before scaling out."""
import math
from threading import Lock
from time import monotonic

from fastapi import Depends, HTTPException, Request

from backend.auth import AuthenticatedUser, get_current_user


class ScanRateLimiter:
    def __init__(self, limit=5, window_seconds=60, max_users=10000, clock=monotonic):
        if limit < 1 or window_seconds <= 0 or max_users < 1:
            raise ValueError("Rate limits must be positive")
        self.limit, self.window_seconds, self.max_users = limit, window_seconds, max_users
        self.clock = clock
        self.entries = {}
        self.lock = Lock()

    def check(self, user_id):
        with self.lock:
            now = self.clock()
            self.entries = {key: value for key, value in self.entries.items() if value[0] > now}
            expires, count = self.entries.get(user_id, (now + self.window_seconds, 0))
            if count >= self.limit:
                raise HTTPException(429, "분석 요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.",
                                    headers={"Retry-After": str(max(1, math.ceil(expires - now)))})
            if user_id not in self.entries and len(self.entries) >= self.max_users:
                raise HTTPException(503, "서버가 혼잡합니다. 잠시 후 다시 시도해 주세요.")
            self.entries[user_id] = (expires, count + 1)


async def require_scan_access(request: Request, user: AuthenticatedUser = Depends(get_current_user)):
    request.app.state.scan_limiter.check(user.id)
    return user
