import pytest


@pytest.fixture(autouse=True)
def default_test_provider(monkeypatch):
    # Unit fixtures model the legacy provider by default; Ollama tests override
    # this explicitly. A developer's live .env must not select test transports.
    monkeypatch.setenv('LLM_PROVIDER', 'anthropic')


@pytest.fixture(autouse=True)
def isolated_ocr_cache():
    from backend.main import app
    app.state.ocr_cache.clear()
    yield
    app.state.ocr_cache.clear()
