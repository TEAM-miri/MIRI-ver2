"""BE-05 pure domain logic. Inputs must come from owned, validated DB records.

No HTTP endpoint or persistence is provided until the quiz RPC contract exists.
Never accept QuizSnapshot or ReviewState from an untrusted client.
"""
import random
import unicodedata
from datetime import datetime, timedelta, timezone
from typing import Annotated
from uuid import UUID, uuid4

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

Text = Annotated[str, StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=12000)]


def normalized(value: str) -> str:
    return ' '.join(unicodedata.normalize('NFKC', value).casefold().split())


class Record(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)


class QuizEntry(Record):
    entry_id: UUID
    lemma: Text
    context_meaning: Text
    example_sentence: Text


class Choice(Record):
    choice_id: UUID
    text: Text


class PublicQuestion(Record):
    question_id: UUID
    lemma: Text
    example_sentence: Text
    choices: tuple[Choice, ...] = Field(min_length=2, max_length=4)


class QuizSnapshot(Record):
    question: PublicQuestion
    entry_id: UUID
    correct_choice_id: UUID

    @model_validator(mode='after')
    def check_choices(self):
        choices = self.question.choices
        ids = {c.choice_id for c in choices}
        if (len(ids) != len(choices) or self.correct_choice_id not in ids
                or len({normalized(c.text) for c in choices}) != len(choices)):
            raise ValueError('Invalid question snapshot')
        return self


class InsufficientChoices(ValueError):
    """Tell the caller more distinct vocabulary is needed; do not invent options."""


def build_question(target: QuizEntry, candidates: list[QuizEntry], *, choice_count=4) -> QuizSnapshot:
    if type(choice_count) is not int or not 2 <= choice_count <= 4:
        raise ValueError('choice_count must be between 2 and 4')
    seen = {normalized(target.context_meaning)}
    meanings = []
    # Candidates must share the target's meaning language and authorized scope.
    for candidate in candidates:
        key = normalized(candidate.context_meaning)
        if (candidate.entry_id == target.entry_id or normalized(candidate.lemma) == normalized(target.lemma)
                or key in seen):
            continue
        seen.add(key)
        meanings.append(candidate.context_meaning)
    if len(meanings) < choice_count - 1:
        raise InsufficientChoices('Not enough distinct meanings for this question')
    rng = random.SystemRandom()
    correct = Choice(choice_id=uuid4(), text=target.context_meaning)
    choices = [correct, *(Choice(choice_id=uuid4(), text=text)
                         for text in rng.sample(meanings, choice_count - 1))]
    rng.shuffle(choices)
    return QuizSnapshot(entry_id=target.entry_id, correct_choice_id=correct.choice_id,
        question=PublicQuestion(question_id=uuid4(), lemma=target.lemma,
                                example_sentence=target.example_sentence, choices=tuple(choices)))


class ReviewPolicy(Record):
    # Provisional intervals; inject a new policy after evaluation without changing grading.
    correct_intervals_days: tuple[Annotated[int, Field(strict=True, ge=1, le=365)], ...] = (1, 3, 7, 14, 30)
    incorrect_interval_minutes: int = Field(default=10, strict=True, ge=1, le=10080)

    @model_validator(mode='after')
    def check_intervals(self):
        values = self.correct_intervals_days
        if (not values or any(type(x) is not int or not 1 <= x <= 365 for x in values)
                or any(a >= b for a, b in zip(values, values[1:]))):
            raise ValueError('Review intervals must be strictly increasing positive days')
        return self


class ReviewState(Record):
    consecutive_correct: int = Field(default=0, strict=True, ge=0, le=1000000)


class GradeResult(Record):
    question_id: UUID
    selected_choice_id: UUID
    correct_choice_id: UUID
    is_correct: bool
    consecutive_correct: int
    next_review_at: datetime


def grade_answer(snapshot: QuizSnapshot, selected_choice_id: UUID, state: ReviewState,
                 *, answered_at: datetime, policy: ReviewPolicy | None = None) -> GradeResult:
    """Use a server timestamp and saved answer/state inside the future DB transaction."""
    if answered_at.tzinfo is None or answered_at.utcoffset() is None:
        raise ValueError('answered_at must include timezone')
    if selected_choice_id not in {c.choice_id for c in snapshot.question.choices}:
        raise ValueError('Choice does not belong to this question')
    policy = policy or ReviewPolicy()
    correct = selected_choice_id == snapshot.correct_choice_id
    streak = min(state.consecutive_correct + 1, 1000000) if correct else 0
    delay = (timedelta(days=policy.correct_intervals_days[min(streak - 1, len(policy.correct_intervals_days) - 1)])
             if correct else timedelta(minutes=policy.incorrect_interval_minutes))
    return GradeResult(question_id=snapshot.question.question_id, selected_choice_id=selected_choice_id,
        correct_choice_id=snapshot.correct_choice_id, is_correct=correct, consecutive_correct=streak,
        next_review_at=answered_at.astimezone(timezone.utc) + delay)
