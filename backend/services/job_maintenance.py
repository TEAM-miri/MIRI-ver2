"""Run at server startup: python -m backend.services.job_maintenance.

No public HTTP route. Only the fixed stale-job RPC receives a server credential.
"""
import asyncio
import os
import httpx
from backend import config  # noqa: F401
from urllib.parse import urlsplit


async def expire_stale_jobs():
    key = os.getenv('SUPABASE_SECRET_KEY', '').strip() or os.getenv('SUPABASE_SERVICE_ROLE_KEY', '').strip()
    url = os.getenv('SUPABASE_URL', '').rstrip('/')
    parsed = urlsplit(url)
    if not key or not parsed.hostname or parsed.scheme != 'https' or parsed.username or parsed.query or parsed.fragment:
        raise RuntimeError('JOB_MAINTENANCE_NOT_CONFIGURED')
    try:
        async with httpx.AsyncClient(timeout=12) as client:
            r = await client.post(url + '/rest/v1/rpc/expire_stale_analysis_jobs',
                headers={'apikey': key, **({} if key.startswith('sb_secret_') else {'Authorization': 'Bearer ' + key})},
                json={})
        if r.status_code != 200 or type(r.json()) is not int or r.json() < 0:
            raise RuntimeError('JOB_MAINTENANCE_FAILED')
        return r.json()
    except (httpx.RequestError, ValueError):
        raise RuntimeError('JOB_MAINTENANCE_FAILED') from None


if __name__ == '__main__':
    print('expired_jobs=' + str(asyncio.run(expire_stale_jobs())))
