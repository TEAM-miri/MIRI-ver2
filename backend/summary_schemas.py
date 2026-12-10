"""Request and response contract for the excerpt summary API."""
from uuid import UUID
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from ai.text_tools import MAX_INPUT_CHARS

Language = Literal['en', 'ko', 'ja']
NonEmpty = Annotated[str, StringConstraints(strict=True, min_length=1)]


class TextInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    text: Annotated[str, StringConstraints(strict=True, strip_whitespace=True,
                                          min_length=1, max_length=MAX_INPUT_CHARS)]
    source_language: Language
    target_language: Language = 'ko'
    page_id: UUID | None = None


class SummaryInput(TextInput):
    pass


class SourceSegment(BaseModel):
    source_id: NonEmpty
    text: NonEmpty


class SummaryPoint(BaseModel):
    text: NonEmpty
    source_ids: list[NonEmpty] = Field(min_length=1)


class TextMetadata(BaseModel):
    schema_version: str
    prompt_version: str
    prompt_sha256: str
    requested_model: str
    model: NonEmpty
    source_language: Language
    target_language: Language
    status: Literal['ok', 'needs_review']
    api_called: bool
    cache_hit: bool = False
    llm_ms: int
    usage: dict


class SummaryMetadata(TextMetadata):
    task: Literal['summarize']
    summary_scope: Literal['provided_excerpt_only']
    review_version: str | None = None
    review_status: Literal['passed', 'no_supported_points'] | None = None
    review_model_calls: int = Field(default=0, ge=0)


class SummaryData(BaseModel):
    extracted_text: str
    source_segments: list[SourceSegment]
    summary: NonEmpty | None
    summary_points: list[SummaryPoint] = Field(max_length=3)
    warnings: list[NonEmpty]
    metadata: SummaryMetadata


class SummaryResponse(BaseModel):
    status: Literal['success'] = 'success'
    data: SummaryData
