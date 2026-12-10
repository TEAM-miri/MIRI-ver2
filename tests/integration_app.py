"""Loopback-only test fixture: real backend/AI code, fake external HTTP services.

Never deploy this module. It contains test credentials and mocked providers.
"""
import json
import os

import httpx

os.environ["SUPABASE_URL"] = "https://auth.test"
os.environ["SUPABASE_PUBLISHABLE_KEY"] = "test-public-key"

from backend.main import app  # noqa: E402
from backend.services import ocr_service, llm_service  # noqa: E402

ocr_service.AZURE_VISION_ENDPOINT = "https://ocr.test"
ocr_service.AZURE_VISION_KEY = "test-key"
llm_service.ANTHROPIC_API_KEY = "test-key"
factory = httpx.AsyncClient
calls = []


def upstream(request):
    calls.append((request.url.host, request.method))
    if request.url.host == "auth.test":
        if request.headers.get("authorization") != "Bearer integration-token":
            return httpx.Response(401)
        return httpx.Response(200, json={"id": "00000000-0000-4000-8000-000000000001", "role": "authenticated"})
    if request.url.host == "ocr.test":
        if request.method == "POST":
            return httpx.Response(202, headers={"Operation-Location": "https://ocr.test/result"})
        return httpx.Response(200, json={"status": "succeeded", "analyzeResult": {"readResults": [{
            "width": 1000, "height": 1000, "lines": [
                {"text": "makes reading enjoyable.", "boundingBox": [100,225,800,225,800,245,100,245]},
                {"text": "Learning new words", "boundingBox": [100,200,800,200,800,220,100,220]},
            ]
        }]}})
    if request.url.host == "api.anthropic.com":
        payload = json.loads(request.content)
        assert "Learning new words makes reading enjoyable." in payload["messages"][0]["content"]
        if json.loads(payload['messages'][0]['content']).get('task') == 'summarize':
            return httpx.Response(200, json={'model': 'test-model', 'stop_reason': 'end_turn', 'content': [
                {'type': 'text', 'text': json.dumps({'translation_segments': [], 'summary_points': [
                    {'text': '새 단어 학습으로 독서를 즐긴다.', 'source_ids': ['p1']}], 'warnings': []})}]})
        return httpx.Response(200, json={"model": "test-model", "stop_reason": "end_turn", "content": [{"type": "text", "text": json.dumps({
            "vocabulary": [{"lemma": "learn", "surface_form": "Learning", "reading": None, "context_meaning": "학습", "example_sentence": "Learning new words makes reading enjoyable.", "source_context": "Learning new words makes reading enjoyable."}]
        })}]})
    raise AssertionError("Unexpected external service")


httpx.AsyncClient = lambda **kwargs: factory(transport=httpx.MockTransport(upstream), **kwargs)


@app.get('/test/calls')
async def test_calls():
    return calls
