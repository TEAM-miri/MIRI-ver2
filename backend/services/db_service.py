"""User-scoped PostgREST calls. No admin key, automatic retry or raw error logging."""
import asyncio
import os
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException

from backend.auth import AuthenticatedUser


class Database:
    def __init__(self, user: AuthenticatedUser):
        self.user = user
        self.url = os.getenv('SUPABASE_URL', '').rstrip('/')
        self.key = os.getenv('SUPABASE_PUBLISHABLE_KEY', '')
        parsed = urlsplit(self.url)
        local = parsed.scheme == 'http' and parsed.hostname in {'localhost', '127.0.0.1', '::1'}
        if (not self.key or self.key.startswith('sb_secret_') or not parsed.hostname
                or parsed.username or parsed.query or parsed.fragment
                or not (parsed.scheme == 'https' or local)):
            raise HTTPException(503, 'DB 연결 설정이 준비되지 않았습니다.')

    async def request(self, method, path, *, body=None, params=None):
        try:
            return await self._request(method, path, body=body, params=params)
        except HTTPException as error:
            from backend.request_tracking import record_error
            writes = {'rpc/upsert_source_page', 'rpc/create_vocab_list', 'rpc/save_vocab_list', 'rpc/save_text_result',
                      'rpc/create_book', 'rpc/register_book_page', 'rpc/save_page_chunks',
                      'rpc/save_qa_log', 'rpc/create_analysis_job', 'rpc/update_analysis_job', 'rpc/submit_quiz'}
            record_error('db_save' if path in writes else 'other', error)
            raise

    async def _request(self, method, path, *, body=None, params=None):
        try:
            async with asyncio.timeout(12):
                async with httpx.AsyncClient(timeout=10) as client:
                    response = await client.request(method, self.url + '/rest/v1/' + path,
                        headers={'apikey': self.key, 'Authorization': 'Bearer ' + self.user.access_token,
                                 **({'Prefer': 'return=representation'} if method == 'DELETE' else {})},
                        json=body, params=params)
            if response.status_code == 401:
                raise HTTPException(401, '로그인이 필요하거나 토큰이 만료되었습니다.', headers={'WWW-Authenticate': 'Bearer'})
            if response.status_code == 403:
                raise HTTPException(403, 'DB 작업 권한이 없습니다.')
            if response.status_code == 429 or response.status_code >= 500:
                raise HTTPException(503, 'DB 서비스에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.')
            if response.status_code >= 400:
                try:
                    error = response.json()
                except ValueError:
                    error = {}
                message = error.get('message') if isinstance(error, dict) else None
                if not isinstance(message, str):
                    message = None
                if message in {'QA_CONFLICT', 'JOB_CONFLICT', 'SUBMISSION_CONFLICT', 'ALREADY_ANSWERED', 'INVALID_JOB_STATE'}:
                    raise HTTPException(409, message)
                if message == 'OUTDATED_VERSION':
                    raise HTTPException(409, '새 원문 버전이 있습니다. 최신 페이지로 다시 요청해 주세요.')
                if message == 'NOT_AUTHENTICATED':
                    raise HTTPException(401, '로그인이 필요하거나 토큰이 만료되었습니다.')
                if message in {'PAGE_NOT_FOUND', 'LIST_NOT_FOUND', 'BOOK_NOT_FOUND', 'JOB_NOT_FOUND', 'QUIZ_NOT_FOUND'}:
                    raise HTTPException(404, '요청한 데이터를 찾을 수 없습니다.')
                if message in {'INVALID_QA', 'INVALID_JOB', 'INVALID_QUIZ', 'INVALID_ANSWERS', 'INVALID_BOOK', 'PAGE_NOT_IN_BOOK', 'INVALID_CHUNKS', 'INVALID_EMBEDDING',
                               'INVALID_PAGE', 'EMPTY_TEXT', 'INVALID_SETTINGS', 'INVALID_ENTRIES',
                               'INVALID_TASK', 'INVALID_STATUS', 'INVALID_TEXT_RESULT',
                               'INVALID_ENTRY', 'NO_VALID_ENTRIES', 'MISSING_MODEL_INFO', 'LANGUAGE_MISMATCH'}:
                    raise HTTPException(422, '저장할 데이터 또는 설정이 올바르지 않습니다.')
                if isinstance(error, dict) and error.get('code') in {'PGRST202', '42883'}:
                    raise HTTPException(503, 'DB RPC 마이그레이션 적용이 필요합니다.')
                raise HTTPException(502, 'DB 요청을 처리하지 못했습니다.')
            if response.status_code != 200:
                raise HTTPException(502, 'DB 응답 형식이 올바르지 않습니다.')
            return response.json()
        except (httpx.RequestError, TimeoutError):
            raise HTTPException(503, 'DB 응답 시간이 초과되었거나 연결에 실패했습니다.') from None
        except ValueError:
            raise HTTPException(502, 'DB 응답 형식이 올바르지 않습니다.') from None

    async def ensure_contract(self):
        version = await self.request('POST', 'rpc/db_contract_version', body={})
        if type(version) is not int or version != 2:
            raise HTTPException(503, 'DB 보안 마이그레이션 적용이 필요합니다.')

    async def rpc(self, name, payload):
        await self.ensure_contract()
        data = await self.request('POST', 'rpc/' + name, body=payload)
        if name == 'create_book':
            return data  # This RPC returns a scalar UUID, unlike table-returning RPCs.
        if not isinstance(data, list) or any(not isinstance(row, dict) for row in data):
            raise HTTPException(502, 'DB 응답 형식이 올바르지 않습니다.')
        return data

    async def get_list(self, list_id):
        await self.ensure_contract()
        data = await self.request('GET', 'vocab_lists', params={
            'id': 'eq.' + str(list_id), 'user_id': 'eq.' + self.user.id, 'limit': '1',
            'select': 'id,title,saved_at,page_id,generation_id,vocab_entries(position,pos,source_offset,surface_form,context_meaning,example_sentence,in_source,meaning_check,words(lemma,reading))',
            'vocab_entries.order': 'position.asc',
        })
        if not isinstance(data, list):
            raise HTTPException(502, 'DB 응답 형식이 올바르지 않습니다.')
        if not data:
            raise HTTPException(404, '요청한 단어장을 찾을 수 없습니다.')
        if len(data) != 1 or not isinstance(data[0], dict):
            raise HTTPException(502, 'DB 응답 형식이 올바르지 않습니다.')
        return data[0]

    async def get_page(self, page_id):
        await self.ensure_contract()
        data = await self.request('GET', 'source_pages', params={
            'id': 'eq.' + str(page_id), 'user_id': 'eq.' + self.user.id, 'limit': '1',
            'select': 'language,confirmed_text',
        })
        if not isinstance(data, list) or any(not isinstance(row, dict) for row in data):
            raise HTTPException(502, 'DB 응답 형식이 올바르지 않습니다.')
        if not data:
            raise HTTPException(404, '요청한 본문을 찾을 수 없습니다.')
        if len(data) != 1 or data[0].get('language') not in {'en', 'ko', 'ja'} or not isinstance(data[0].get('confirmed_text'), str):
            raise HTTPException(502, 'DB 응답 형식이 올바르지 않습니다.')
        return data[0]
