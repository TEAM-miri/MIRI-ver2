from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints
from backend.summary_schemas import SourceSegment, SummaryPoint

NonEmptyString = Annotated[str, StringConstraints(strict=True, strip_whitespace=True, min_length=1)]


class VocabularyItem(BaseModel):
    lemma: NonEmptyString
    surface_form: NonEmptyString
    reading: NonEmptyString | None
    context_meaning: NonEmptyString
    example_sentence: NonEmptyString
    source_context: NonEmptyString
    pos: NonEmptyString | None = Field(default=None, exclude_if=lambda value: value is None)
    source_offset: int | None = Field(default=None, ge=0, strict=True, exclude_if=lambda value: value is None)


class ScanResponseData(BaseModel):
    extracted_text: str
    vocabulary: list[VocabularyItem]
    metadata: dict
    ocr_review_required: bool = False
    summary: str | None = None
    summary_points: list[SummaryPoint] = Field(default_factory=list, max_length=3)
    summary_source_segments: list[SourceSegment] = Field(default_factory=list)
    summary_warnings: list[str] = Field(default_factory=list)
    summary_metadata: dict = Field(default_factory=dict)


class ScanResponse(BaseModel):
    status: Literal["success"] = "success"
    data: ScanResponseData
