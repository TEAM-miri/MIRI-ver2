"""Validate a whole submission before the DB's single grading/write RPC.

This is not persistence or an HTTP endpoint. DB must check ownership, submission
uniqueness and already-answered questions atomically with grading/history updates.
"""
from hashlib import sha256
import json
from uuid import UUID
from pydantic import BaseModel, ConfigDict, Field, model_validator
from backend.services.quiz_service import PublicQuestion


class Answer(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)
    question_id: UUID
    choice_id: UUID


class Submission(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)
    submission_id: UUID
    answers: tuple[Answer, ...] = Field(min_length=1, max_length=100)

    @model_validator(mode='after')
    def unique_questions(self):
        if len({a.question_id for a in self.answers}) != len(self.answers):
            raise ValueError('DUPLICATE_QUESTION')
        return self


def validate_answers(submission: Submission, questions: list[PublicQuestion]):
    known = {q.question_id: q for q in questions}
    if len(known) != len(questions) or set(known) != {a.question_id for a in submission.answers}:
        raise ValueError('INCOMPLETE_OR_FOREIGN_SUBMISSION')
    for answer in submission.answers:
        if answer.choice_id not in {c.choice_id for c in known[answer.question_id].choices}:
            raise ValueError('INVALID_CHOICE')


def submission_fingerprint(submission: Submission) -> str:
    # Choice IDs are authoritative. Reordering answers does not change their meaning.
    rows = sorted((str(a.question_id), str(a.choice_id)) for a in submission.answers)
    return sha256(json.dumps(rows, separators=(',', ':')).encode()).hexdigest()
