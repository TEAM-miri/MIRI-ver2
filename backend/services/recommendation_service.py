"""BE-04 trusted snapshot adapter for AI-06 and authenticated DB history.

Inputs must be loaded from authenticated DB records, never the HTTP request.
No result cache: a fresh snapshot makes completed learning visible immediately.
"""
from datetime import datetime, timezone
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, AwareDatetime


class Candidate(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)
    user_id: str = Field(min_length=1)
    word_id: str = Field(min_length=1)
    lemma: str = Field(min_length=1)
    level: Literal['beginner', 'intermediate', 'advanced']
    meaning_language: Literal['ko', 'en', 'ja']


class LearningEvent(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)
    user_id: str = Field(min_length=1)
    word_id: str = Field(min_length=1)
    correct: bool = Field(strict=True)
    reviewed_at: AwareDatetime
    next_review_at: AwareDatetime | None = None


def learning_view(user_id: str, candidates: list[Candidate], history: list[LearningEvent], *,
                  level: Literal['beginner', 'intermediate', 'advanced'],
                  meaning_language: Literal['ko', 'en', 'ja'], limit=10, now=None):
    from ai.recommend_ai import recommend
    if not user_id or type(limit) is not int or not 1 <= limit <= 100:
        raise ValueError('INVALID_SETTINGS')
    if level not in ('beginner', 'intermediate', 'advanced') or meaning_language not in ('ko', 'en', 'ja'):
        raise ValueError('INVALID_SETTINGS')
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError('TIMEZONE_REQUIRED')
    # Only the caller's saved candidate words in the requested meaning language.
    owned = {c.word_id: c for c in candidates
             if c.user_id == user_id and c.meaning_language == meaning_language}
    events = [e for e in history if e.user_id == user_id and e.word_id in owned and e.reviewed_at <= now]
    result = recommend(user_id, [c.model_dump() for c in owned.values()],
                       [e.model_dump(mode='json') for e in events], {'level': level, 'limit': limit}, now=now)
    latest = {}
    for event in events:
        if event.word_id not in latest or event.reviewed_at > latest[event.word_id].reviewed_at:
            latest[event.word_id] = event
    due = sorted((e for e in latest.values() if e.next_review_at and e.next_review_at <= now),
                 key=lambda e: (e.next_review_at, e.word_id))[:limit]
    return {'recommendations': result,
            'reviews': {'words': [{'word_id': e.word_id, 'lemma': owned[e.word_id].lemma,
                                   'next_review_at': e.next_review_at.isoformat()} for e in due]},
            'empty_reason': None if owned else 'CREATE_VOCABULARY_FIRST'}
