"""Offline checks of the supplied fin archive; no paid API or DB writes."""
import asyncio
import json
from pathlib import Path

import httpx
import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from ai import vocabulary, meaning_validation
from backend.db_routes import CreateInput, Entry, payload
from backend.schemas import ScanResponseData
from backend.services import llm_service
from tests.test_backend import GENERATED, mock_upstream  # noqa: F401

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize('language', ['en', 'ja', 'ko'])
def test_corrected_fin_format_examples(language):
    example = json.loads((ROOT / 'ai' / 'examples' / f'{language}_format_example.json').read_text(encoding='utf-8'))
    data = example['example_response']
    items = vocabulary.validate_output({'vocabulary': data['vocabulary']}, data['extracted_text'],
                                      source_language=language, word_count=10)
    for item in items:
        entry = Entry.model_validate(item).model_dump()
        assert entry['example_sentence'] == item['source_context']
        assert 'source_context' not in entry


def test_supplied_actual_v11_result_and_db_mapping():
    data = json.loads((ROOT / 'tests/fixtures/ai_fin_v11_ja.json').read_text(encoding='utf-8'))
    ScanResponseData.model_validate(data)
    prepared = meaning_validation.prepare_input(data)
    assert len(prepared['items']) == 5
    assert data['metadata']['prompt_version'] == 'miri-vocab-1.1.0'
    assert data['metadata']['prompt_sha256'] != vocabulary.PROMPT_SHA256
    for original in data['vocabulary']:
        entry = payload(Entry.model_validate(original))
        assert entry['p_example_sentence'] == original['source_context']
        assert entry['p_reading'] == original['reading']
    # N3 is an AI-only sample setting, not a DB enum. Never silently change a cache key.
    with pytest.raises(ValidationError):
        CreateInput(llm_model=data['metadata']['model'], prompt_version=data['metadata']['prompt_version'],
                    level=data['metadata']['level'], entries=data['vocabulary'])


@pytest.mark.parametrize('stop_reason', [[], {}, None, 3])
def test_malformed_review_stop_is_provider_error(mock_upstream, stop_reason):
    mock_upstream(lambda request: httpx.Response(200, json={
        'model': 'review-model', 'stop_reason': stop_reason, 'content': [],
    }))
    with pytest.raises(HTTPException) as error:
        asyncio.run(llm_service.require_valid_meanings(GENERATED))
    assert error.value.status_code == 502
