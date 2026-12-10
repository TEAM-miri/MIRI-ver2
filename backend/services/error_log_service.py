"""Best-effort diagnostic RPC, after the response. Never retries or logs payloads."""
import asyncio
import os
from urllib.parse import urlsplit

import httpx

from backend.request_tracking import logger


async def write_error_logs(user, identifier, events, duration_ms):
    url = os.getenv('SUPABASE_URL', '').rstrip('/')
    key = os.getenv('SUPABASE_PUBLISHABLE_KEY', '')
    parsed = urlsplit(url)
    local = parsed.scheme == 'http' and parsed.hostname in {'localhost', '127.0.0.1', '::1'}
    if (not key or key.startswith('sb_secret_') or not parsed.hostname
            or parsed.username or parsed.query or parsed.fragment
            or not (parsed.scheme == 'https' or local)):
        logger.warning('request_id=%s stage=error_log outcome=unconfigured', identifier)
        return
    try:
        # One short total budget for all error records; failures cannot replace the response.
        async with asyncio.timeout(2):
            async with httpx.AsyncClient(timeout=1.5, follow_redirects=False) as client:
                for event in events[:4]:
                    response = await client.post(url + '/rest/v1/rpc/log_error', headers={
                        'apikey': key, 'Authorization': 'Bearer ' + user.access_token,
                    }, json={'p_stage': event['stage'], 'p_error_code': event['code'],
                             'p_details': {'request_id': identifier, 'http_status': event['status'],
                                           'duration_ms': duration_ms}})
                    if response.status_code != 200:
                        raise ValueError('RPC failed')
                    value = response.json()
                    if value is not None and (type(value) is not int or value <= 0):
                        raise ValueError('Invalid receipt')
                    logger.info('request_id=%s stage=error_log outcome=%s log_id=%s', identifier,
                                'recorded' if value is not None else 'rate_limited', value)
    except Exception:
        # Do not expose the response, token or provider exception; no recursive logging RPC.
        logger.warning('request_id=%s stage=error_log outcome=unavailable', identifier)
