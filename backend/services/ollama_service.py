"""Optional local transport; retain the AI team's prompts and validators."""
import asyncio
import math
import os
import time
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException

from backend.request_tracking import request_deadline


from backend.services.inference_queue import InferenceQueue

def current_queue():
    # Lifecycle follows the ASGI loop; no registry retaining closed test loops.
    loop = asyncio.get_running_loop()
    if not hasattr(loop, '_miri_inference_queue'):
        loop._miri_inference_queue = InferenceQueue()
    return loop._miri_inference_queue


def queue_settings():
    try:
        size = int(os.getenv('OLLAMA_MAX_QUEUE', '4'))
        wait = float(os.getenv('OLLAMA_QUEUE_TIMEOUT_SECONDS', '10'))
        retries = int(os.getenv('OLLAMA_MAX_RETRIES', '0'))
        if size < 0 or not math.isfinite(wait) or wait <= 0 or not 0 <= retries <= 2:
            raise ValueError()
        return size, wait, retries
    except ValueError:
        raise HTTPException(500, '로컬 LLM 대기열 설정이 올바르지 않습니다.') from None


async def post_with_retry(client, url, body, retries):
    # Only explicit overload replies and connection establishment failures retry.
    # Never repeat an uncertain generation after read/write timeouts or bad JSON.
    for attempt in range(retries + 1):
        try:
            response = await client.post(url, json=body)
            if response.status_code not in (429, 503) or attempt == retries:
                return response
        except (httpx.ConnectError, httpx.ConnectTimeout):
            if attempt == retries:
                raise
        await asyncio.sleep(0.25 * (2 ** attempt))


def settings():
    try:
        base = os.getenv('OLLAMA_BASE_URL', 'http://127.0.0.1:11434').rstrip('/')
        url = urlsplit(base)
        if (url.scheme not in {'http', 'https'} or not url.hostname or url.username
                or url.password or url.query or url.fragment or url.path):
            raise ValueError()
        if url.port is not None and not 1 <= url.port <= 65535:
            raise ValueError()
        timeout = float(os.getenv('OLLAMA_TIMEOUT_SECONDS', '45'))
        limit = int(os.getenv('OLLAMA_MAX_CONCURRENT', '1'))
        if not math.isfinite(timeout) or timeout <= 0 or limit < 1:
            raise ValueError()
        return base, timeout, limit
    except ValueError:
        raise HTTPException(500, '로컬 LLM 환경 설정이 올바르지 않습니다.') from None


async def message(payload):
    base, timeout, limit = settings()
    # Internal request option, never copied from a client request body.
    timeout = payload.get('ollama_timeout_seconds', timeout)
    if type(timeout) not in (int, float) or not math.isfinite(timeout) or timeout <= 0:
        raise HTTPException(500, '로컬 LLM 호출 제한 시간이 올바르지 않습니다.')
    max_queue, wait_seconds, retries = queue_settings()
    deadline = request_deadline.get()
    if deadline is not None:
        timeout = min(timeout, deadline - time.monotonic())
    if timeout <= 0:
        raise HTTPException(504, 'AI 서버 응답 시간이 초과되었습니다.')
    body = {
        'model': payload['model'],
        'messages': [{'role': 'system', 'content': payload['system']}, *payload['messages']],
        'format': payload['output_config']['format']['schema'],
        'stream': False, 'think': False,
        'options': {**payload.get('ollama_options', {}), 'num_predict': payload['max_tokens']},
    }
    try:
        async with asyncio.timeout(timeout):
            async with current_queue().slot(limit, max_queue, wait_seconds):
                async with httpx.AsyncClient(timeout=timeout, follow_redirects=False,
                                             trust_env=False) as client:
                    response = await post_with_retry(client, base + '/api/chat', body, retries)
        if response.status_code != 200:
            raise HTTPException(502, '로컬 AI 서버 요청에 실패했습니다.')
        value = response.json()
        if not isinstance(value, dict) or value.get('done') is not True:
            raise ValueError()
        model, result = value.get('model'), value.get('message')
        if (not isinstance(model, str) or not model.strip() or not isinstance(result, dict)
                or result.get('role') != 'assistant'
                or not isinstance(result.get('content'), str) or not result['content'].strip()):
            raise ValueError()
        reason = value.get('done_reason')
        if reason not in ('stop', 'length'):
            raise ValueError()
        usage = {}
        for source, target in [('prompt_eval_count', 'input_tokens'), ('eval_count', 'output_tokens')]:
            count = value.get(source)
            if type(count) is int and count >= 0:
                usage[target] = count
        return {'model': model, 'stop_reason': 'end_turn' if reason == 'stop' else 'max_tokens',
                'content': [{'type': 'text', 'text': result['content']}], 'usage': usage}
    except (httpx.TimeoutException, TimeoutError):
        raise HTTPException(504, 'AI 서버 응답 시간이 초과되었습니다.') from None
    except httpx.RequestError:
        raise HTTPException(502, '로컬 AI 서버에 연결할 수 없습니다.') from None
    except ValueError:
        raise HTTPException(502, '로컬 AI 서버 응답 형식이 올바르지 않습니다.') from None
