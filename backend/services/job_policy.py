"""BE-02 request identity and state rules matching DB migration 10.

The DB must atomically enforce (user_id, request_id) uniqueness and transitions.
The HTTP adapter uses create/update/get_analysis_job for durable state.
"""
from hashlib import sha256
import json
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from typing import Annotated


class AnalysisSpec(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)
    book_id: UUID
    page_number: int = Field(strict=True, ge=1, le=100000)
    image_sha256: Annotated[str, StringConstraints(pattern=r'^[0-9a-f]{64}$')]
    level: Literal['beginner', 'intermediate', 'advanced']
    word_count: int = Field(strict=True, ge=1, le=20)
    meaning_language: Literal['ko', 'en', 'ja']
    include_summary: bool = Field(default=True, strict=True)
    source_language: Literal['ko', 'en', 'ja'] | None = None


def fingerprint(spec: AnalysisSpec) -> str:
    encoded = json.dumps(spec.model_dump(mode='json'), sort_keys=True, separators=(',', ':'))
    return sha256(encoded.encode()).hexdigest()


def resolve_retry(*, owner: UUID, requester: UUID, stored_hash: str, spec: AnalysisSpec):
    if owner != requester:
        raise ValueError('JOB_NOT_FOUND')
    if stored_hash != fingerprint(spec):
        raise ValueError('JOB_CONFLICT')
    # Return the existing job ID at the persistence layer; do not re-run inference.


JobStatus = Literal['pending', 'running', 'done', 'failed']
TRANSITIONS = {'pending': {'running', 'failed'}, 'running': {'running', 'done', 'failed'},
               'done': set(), 'failed': set()}


def validate_transition(before: JobStatus, after: JobStatus):
    if before not in TRANSITIONS or after not in TRANSITIONS[before]:
        raise ValueError('INVALID_JOB_TRANSITION')
