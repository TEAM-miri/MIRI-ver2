"""Verify access tokens with this project's Supabase Auth server."""
import asyncio
import os
from dataclasses import dataclass, field
from urllib.parse import urlsplit
from uuid import UUID

import httpx
from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from backend import config  # noqa: F401

bearer = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class AuthenticatedUser:
    id: str
    access_token: str = field(repr=False)


def unauthorized():
    return HTTPException(401, "로그인이 필요하거나 토큰이 만료되었습니다.", headers={"WWW-Authenticate": "Bearer"})


async def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
) -> AuthenticatedUser:
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise unauthorized()
    endpoint = os.getenv("SUPABASE_URL", "").rstrip("/")
    key = os.getenv("SUPABASE_PUBLISHABLE_KEY", "")
    parsed = urlsplit(endpoint)
    local = parsed.scheme == "http" and parsed.hostname in {"localhost", "127.0.0.1", "::1"}
    if not key or not parsed.hostname or not (parsed.scheme == "https" or local):
        raise HTTPException(503, "서버의 인증 설정이 준비되지 않았습니다.")
    try:
        async with asyncio.timeout(10):
            async with httpx.AsyncClient(timeout=8.0) as client:
                response = await client.get(
                    f"{endpoint}/auth/v1/user",
                    headers={"apikey": key, "Authorization": f"Bearer {credentials.credentials}"},
                )
        if response.status_code in {401, 403}:
            raise unauthorized()
        if response.status_code != 200:
            raise HTTPException(503, "인증 서버에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.")
        data = response.json()
        user_id = str(UUID(data["id"]))
        if data.get("role") != "authenticated":
            raise unauthorized()
        user = AuthenticatedUser(user_id, credentials.credentials)
        from backend.request_tracking import bind_log_user
        bind_log_user(user)
        return user
    except (httpx.RequestError, TimeoutError):
        raise HTTPException(503, "인증 서버에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.") from None
    except (ValueError, KeyError, TypeError, AttributeError):
        raise HTTPException(502, "인증 서버의 응답 형식이 올바르지 않습니다.") from None
