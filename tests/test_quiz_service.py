from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest

from backend.services.quiz_service import (
    QuizEntry, ReviewPolicy, ReviewState, InsufficientChoices, build_question, grade_answer,
)


def entry(lemma, meaning):
    return QuizEntry(entry_id=uuid4(), lemma=lemma, context_meaning=meaning,
                     example_sentence=f'This is {lemma}.')


@pytest.fixture
def question():
    return build_question(entry('book', '책'), [entry('pen', '펜'), entry('apple', '사과'), entry('sky', '하늘')])


def test_public_projection_has_no_answer_marker(question):
    public = question.question.model_dump(mode='json')
    assert set(public) == {'question_id', 'lemma', 'example_sentence', 'choices'}
    assert len(public['choices']) == 4
    assert all(set(c) == {'choice_id', 'text'} for c in public['choices'])
    assert all('entry_id' not in c for c in public['choices'])
    assert len({c['choice_id'] for c in public['choices']}) == 4


def test_repeated_or_same_lemma_options_do_not_fill_count():
    with pytest.raises(InsufficientChoices):
        build_question(entry('book', 'Book'), [entry('a', 'ＢＯＯＫ'), entry('b', ' book '),
            entry('Book', '다른 뜻'), entry('c', '펜'), entry('d', '펜')])


@pytest.mark.parametrize('count', [True, 1, 5, '4'])
def test_invalid_choice_count(count):
    with pytest.raises(ValueError):
        build_question(entry('a', '뜻'), [], choice_count=count)


@pytest.mark.parametrize('streak,days', [(0, 1), (1, 3), (2, 7), (3, 14), (4, 30), (100, 30)])
def test_correct_schedule_and_determinism(question, streak, days):
    now = datetime(2026, 11, 20, 15, tzinfo=timezone(timedelta(hours=9)))
    state = ReviewState(consecutive_correct=streak)
    result = grade_answer(question, question.correct_choice_id, state, answered_at=now)
    assert result == grade_answer(question, question.correct_choice_id, state, answered_at=now)
    assert result.is_correct and result.consecutive_correct == streak + 1
    assert result.next_review_at == now + timedelta(days=days)
    assert result.next_review_at.tzinfo == timezone.utc
    assert state.consecutive_correct == streak


def test_wrong_answer_resets_streak(question):
    wrong = next(c.choice_id for c in question.question.choices if c.choice_id != question.correct_choice_id)
    now = datetime(2026, 11, 20, tzinfo=timezone.utc)
    result = grade_answer(question, wrong, ReviewState(consecutive_correct=3), answered_at=now,
                          policy=ReviewPolicy(incorrect_interval_minutes=20))
    assert not result.is_correct and result.consecutive_correct == 0
    assert result.next_review_at == now + timedelta(minutes=20)


def test_foreign_choice_and_naive_timestamp_rejected(question):
    with pytest.raises(ValueError):
        grade_answer(question, uuid4(), ReviewState(), answered_at=datetime.now(timezone.utc))
    with pytest.raises(ValueError):
        grade_answer(question, question.correct_choice_id, ReviewState(), answered_at=datetime(2026, 1, 1))


@pytest.mark.parametrize('days', [(), (1, 1), (3, 1), (0, 2), (True, 2), (1, 366)])
def test_invalid_policy(days):
    with pytest.raises(ValueError):
        ReviewPolicy(correct_intervals_days=days)
