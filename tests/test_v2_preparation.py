from datetime import datetime, timedelta, timezone
from uuid import uuid4
import httpx
import pytest
from pydantic import ValidationError
from backend import main
from backend.schemas import VocabularyItem
from backend.services.job_policy import AnalysisSpec, fingerprint, resolve_retry, validate_transition
from backend.services.recommendation_service import Candidate, LearningEvent, learning_view
from backend.services.quiz_submission import Submission, validate_answers, submission_fingerprint
from backend.services.quiz_service import QuizEntry, build_question
from backend.services.ocr_service import OCRResult
from tests.test_db_api import api, database, USER  # noqa: F401
from tests.test_backend import ITEM


def test_scan_preserves_optional_ai_position_and_pos():
    assert VocabularyItem(**ITEM).model_dump() == ITEM
    item = VocabularyItem(**ITEM, pos='verb', source_offset=0).model_dump()
    assert item['pos'] == 'verb' and item['source_offset'] == 0


def test_book_list_and_delete_are_user_scoped_and_cache_isolation(api, database):
    book = str(uuid4())
    cache = main.app.state.ocr_cache
    cache.put(cache.key(USER, b'own'), OCRResult('own'))
    cache.put(cache.key('other', b'other'), OCRResult('other'))
    deleted = False
    def handler(request):
        nonlocal deleted
        assert request.url.params['user_id'] == 'eq.' + USER
        if request.method == 'GET':
            assert request.url.params['limit'] == '10'
            return httpx.Response(200, json=[])
        assert request.headers['prefer'] == 'return=representation'
        assert request.url.params['id'] == 'eq.' + book
        result = [] if deleted else [{'id': book}]
        deleted = True
        return httpx.Response(200, json=result)
    database(handler)
    assert api.get('/api/v1/books?limit=10').status_code == 200
    assert api.delete('/api/v1/books/' + book).json()['data']['deleted'] is True
    assert cache.get(cache.key(USER, b'own')) is None
    assert cache.get(cache.key('other', b'other')).text == 'other'
    assert api.delete('/api/v1/books/' + book).json()['data']['deleted'] is False


def test_job_retry_identity_and_state_rules():
    spec = AnalysisSpec(book_id=uuid4(), page_number=248, image_sha256='a'*64,
                        level='intermediate', word_count=5, meaning_language='ko')
    owner = uuid4()
    resolve_retry(owner=owner, requester=owner, stored_hash=fingerprint(spec), spec=spec)
    with pytest.raises(ValueError, match='JOB_CONFLICT'):
        resolve_retry(owner=owner, requester=owner, stored_hash=fingerprint(spec),
                      spec=spec.model_copy(update={'meaning_language': 'en'}))
    with pytest.raises(ValueError, match='JOB_NOT_FOUND'):
        resolve_retry(owner=owner, requester=uuid4(), stored_hash=fingerprint(spec), spec=spec)
    validate_transition('pending', 'running')
    validate_transition('running', 'done')
    with pytest.raises(ValueError):
        validate_transition('done', 'running')
    with pytest.raises(ValueError):
        validate_transition('pending', 'done')


def test_recommendations_use_current_owned_history_and_language():
    now = datetime(2026, 11, 24, tzinfo=timezone.utc)
    a = Candidate(user_id='a', word_id='1', lemma='read', level='beginner', meaning_language='ko')
    foreign = a.model_copy(update={'user_id': 'b', 'word_id': '2'})
    other_language = a.model_copy(update={'word_id': '3', 'meaning_language': 'en'})
    params = dict(level='beginner', meaning_language='ko', now=now)
    first = learning_view('a', [a, foreign, other_language], [], **params)
    assert [r['word_id'] for r in first['recommendations']['recommendations']] == ['1']
    assert first['recommendations']['default_recommendation'] is True
    event = LearningEvent(user_id='a', word_id='1', correct=False,
                          reviewed_at=now-timedelta(days=1), next_review_at=now)
    latest = learning_view('a', [a], [event], **params)
    assert latest['recommendations']['default_recommendation'] is False
    assert latest['reviews']['words'][0]['word_id'] == '1'
    later = event.model_copy(update={'reviewed_at': now, 'correct': True,
                                    'next_review_at': now+timedelta(days=1)})
    assert learning_view('a', [a], [event, later], **params)['reviews']['words'] == []
    assert learning_view('a', [], [], **params)['empty_reason'] == 'CREATE_VOCABULARY_FIRST'


def test_submission_rejects_partial_foreign_duplicate_and_client_grades():
    entries = [QuizEntry(entry_id=uuid4(), lemma=str(i), context_meaning=str(i), example_sentence='source')
               for i in range(5)]
    questions = [build_question(e, entries).question for e in entries[:2]]
    answers = [{'question_id': q.question_id, 'choice_id': q.choices[0].choice_id} for q in questions]
    body = Submission(submission_id=uuid4(), answers=answers)
    validate_answers(body, questions)
    reordered = Submission(submission_id=body.submission_id, answers=list(reversed(answers)))
    assert submission_fingerprint(body) == submission_fingerprint(reordered)
    with pytest.raises(ValueError):
        validate_answers(Submission(submission_id=uuid4(), answers=answers[:1]), questions)
    with pytest.raises(ValidationError):
        Submission(submission_id=uuid4(), answers=[answers[0], answers[0]])
    with pytest.raises(ValidationError):
        Submission(submission_id=uuid4(), answers=[{**answers[0], 'is_correct': True}])
    with pytest.raises(ValueError, match='INVALID_CHOICE'):
        validate_answers(Submission(submission_id=uuid4(), answers=[
            {**answers[0], 'choice_id': uuid4()}, answers[1]]), questions)
