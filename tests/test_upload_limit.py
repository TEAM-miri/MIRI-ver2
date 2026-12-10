import asyncio
from uuid import UUID

import pytest
from fastapi import FastAPI, File, UploadFile
from fastapi.testclient import TestClient
from starlette import formparsers

from backend.request_tracking import RequestTrackingMiddleware
from backend.upload_limit import UploadLimitMiddleware


def application(limit, calls):
    app = FastAPI()

    @app.post('/api/v1/scan')
    async def scan(file: UploadFile = File(...)):
        calls.append(True)
        return {'size': len(await file.read())}

    app.add_middleware(UploadLimitMiddleware, max_bytes=limit)
    app.add_middleware(RequestTrackingMiddleware)
    return app


def test_declared_oversize_rejected_before_reading_body():
    calls = []
    app = application(256, calls)
    with TestClient(app) as client:
        response = client.post('/api/v1/scan', content=b'', headers={'Content-Length': '257'})
    assert response.status_code == 413
    UUID(response.headers['x-request-id'])
    assert not calls


@pytest.mark.parametrize('declared_length', [None, b'1', b'invalid'])
def test_streamed_oversize_closes_partial_upload(monkeypatch, declared_length):
    opened = []
    factory = formparsers.SpooledTemporaryFile

    def track_file(*args, **kwargs):
        handle = factory(*args, **kwargs)
        opened.append(handle)
        return handle

    monkeypatch.setattr(formparsers, 'SpooledTemporaryFile', track_file)
    calls = []
    app = application(256, calls)
    chunks = iter([
        b'--boundary\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\n'
        b'Content-Type: image/png\r\n\r\n' + b'x' * 50,
        b'x' * 200,
        b'\r\n--boundary--\r\n',
    ])
    received = []
    sent = []

    async def receive():
        chunk = next(chunks)
        received.append(chunk)
        return {'type': 'http.request', 'body': chunk, 'more_body': True}

    async def send(message):
        sent.append(message)

    headers = [(b'content-type', b'multipart/form-data; boundary=boundary')]
    if declared_length is not None:
        headers.append((b'content-length', declared_length))
    scope = {'type': 'http', 'asgi': {'version': '3.0'}, 'http_version': '1.1',
             'method': 'POST', 'scheme': 'http', 'path': '/api/v1/scan',
             'query_string': b'', 'headers': headers, 'server': ('test', 80),
             'client': ('test', 123)}
    asyncio.run(app(scope, receive, send))
    assert sent[0]['status'] == 413
    assert len(received) == 2
    assert not calls
    assert opened and all(handle.closed for handle in opened)


def test_body_at_limit_is_accepted():
    body = (b'--b\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\n'
            b'Content-Type: image/png\r\n\r\nabc\r\n--b--\r\n')
    calls = []
    with TestClient(application(len(body), calls)) as client:
        response = client.post('/api/v1/scan', content=body,
                               headers={'Content-Type': 'multipart/form-data; boundary=b'})
    assert response.status_code == 200
    assert response.json() == {'size': 3}
    assert calls == [True]
