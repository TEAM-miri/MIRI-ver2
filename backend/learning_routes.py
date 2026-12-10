"""Quiz/review HTTP adapters for migration 20261124112809. DB owns grading."""
from typing import Annotated, Literal
import asyncio
from uuid import UUID, uuid4
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator
from backend.auth import get_current_user
from backend.rate_limit import require_scan_access
from backend.services.db_service import Database
from backend.services import quiz_database
from backend.services.quiz_service import QuizEntry, build_question, InsufficientChoices

router = APIRouter(prefix='/api/v1', tags=['learning'])
Language = Literal['ko', 'en', 'ja']


class QuizInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    book_id: UUID
    meaning_language: Language = 'ko'
    question_count: int = Field(default=5, ge=1, le=20, strict=True)
    llm_model: str = Field(min_length=1, max_length=200)
    prompt_version: str = Field(min_length=1, max_length=200)
    level: Literal['beginner','intermediate','advanced'] = 'beginner'
    requested_count: int = Field(default=10, ge=1, le=20, strict=True)


class Answer(BaseModel):
    model_config = ConfigDict(extra='forbid')
    question_id: UUID
    selected_choice_id: Annotated[str, StringConstraints(strict=True, min_length=1, max_length=50)] | None


class SubmitInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    submission_id: UUID
    answers: list[Answer] = Field(min_length=1, max_length=50)

    @model_validator(mode='after')
    def unique(self):
        if len({x.question_id for x in self.answers}) != len(self.answers):
            raise ValueError('INVALID_ANSWERS')
        return self


def success(data):
    return {'status': 'success', 'data': data}


async def candidates(db, book_id, language, level, llm_model, prompt_version, requested_count):
    pages = await db.rpc('get_book_pages', {'p_book_id': str(book_id)})
    latest = {p['page_id'] for p in pages}
    # Read authoritative settings for each saved list using the user-scoped RPC.
    lists = await db.request('GET', 'vocab_lists', params={
        'user_id': 'eq.' + db.user.id, 'saved_at': 'not.is.null',
        'source_pages.book_id': 'eq.' + str(book_id),
        'select': 'id,page_id,generation_id,saved_at,source_pages!inner(book_id),vocab_entries(word_id,context_meaning,example_sentence,in_source,words(lemma,reading))',
        'order': 'saved_at.desc,id.asc', 'limit': '20'})
    if not isinstance(lists, list):
        raise HTTPException(502, '학습 후보 응답 형식이 올바르지 않습니다.')
    words = {}
    try:
        semaphore = asyncio.Semaphore(4)
        async def saved_settings(row):
            async with semaphore:
                result = await db.rpc('get_vocab_list_settings', {'p_list_id': row['id']})
                if len(result) != 1 or result[0]['list_id'] != row['id'] or result[0]['page_id'] != row['page_id']:
                    raise HTTPException(502, '생성 설정 응답 형식이 올바르지 않습니다.')
                return row['id'], result[0]
        matched = dict(await asyncio.gather(*(saved_settings(r) for r in lists if r['page_id'] in latest)))
        expected = {'meaning_language': language, 'level': level, 'llm_model': llm_model,
                    'prompt_version': prompt_version, 'requested_count': requested_count}
        for row in lists:
            if row['page_id'] not in latest:
                continue
            stored = matched[row['id']]
            if stored['generation_id'] != row['generation_id'] or any(stored[k] != v for k, v in expected.items()):
                continue
            for entry in row['vocab_entries']:
                if entry['in_source'] and 1 <= len(entry['context_meaning'].strip()) <= 500:
                    words.setdefault(entry['word_id'], {**entry, 'level': level})
        return list(words.values())
    except (KeyError, TypeError):
        raise HTTPException(502, '학습 후보 응답 형식이 올바르지 않습니다.') from None


@router.post('/quiz', dependencies=[Depends(require_scan_access)])
async def new_quiz(body: QuizInput, user=Depends(get_current_user)):
    db = Database(user)
    rows = await candidates(db, body.book_id, body.meaning_language, body.level,
                            body.llm_model, body.prompt_version, body.requested_count)
    entries = [(row, QuizEntry(entry_id=uuid4(), lemma=row['words']['lemma'],
                context_meaning=row['context_meaning'], example_sentence=row['example_sentence'])) for row in rows]
    questions = []
    for row, entry in entries:
        try:
            built = build_question(entry, [e for _, e in entries])
        except InsufficientChoices:
            continue
        questions.append({'word_id': row['word_id'],
            'prompt': f'{entry.lemma}\n{entry.example_sentence}'[:1000],
            'choices': [{'id': str(c.choice_id), 'text': c.text} for c in built.question.choices],
            'correct_choice_id': str(built.correct_choice_id)})
        if len(questions) == body.question_count:
            break
    if not questions:
        return success({'status': 'not_enough_words', 'questions': []})
    attempt = await quiz_database.create_quiz(db, body.book_id, questions)
    return success({'attempt_id': attempt, 'questions': await db.rpc('get_quiz', {'p_attempt_id': attempt})})


@router.get('/quiz/{attempt_id}')
async def get_quiz(attempt_id: UUID, user=Depends(get_current_user)):
    return success({'attempt_id': str(attempt_id), 'questions': await Database(user).rpc(
        'get_quiz', {'p_attempt_id': str(attempt_id)})})


@router.get('/quiz-attempts')
async def quiz_history(book_id: UUID | None = None, limit: int = Query(20, ge=1, le=100),
                       offset: int = Query(0, ge=0), user=Depends(get_current_user)):
    db = Database(user)
    await db.ensure_contract()
    params = {'user_id':'eq.' + user.id,
              'select':'id,book_id,status,question_count,correct_count,submission_id,created_at,submitted_at',
              'order':'created_at.desc,id.asc', 'limit':str(limit), 'offset':str(offset)}
    if book_id is not None:
        await db.rpc('get_book_pages', {'p_book_id':str(book_id)})
        params['book_id'] = 'eq.' + str(book_id)
    rows = await db.request('GET','quiz_attempts',params=params)
    if not isinstance(rows,list):
        raise HTTPException(502,'퀴즈 이력 응답 형식이 올바르지 않습니다.')
    return success({'attempts':rows,'limit':limit,'offset':offset})


@router.post('/quiz/{attempt_id}/submissions')
async def submit_quiz(attempt_id: UUID, body: SubmitInput, user=Depends(get_current_user)):
    # One RPC, including idempotency, ownership, full answer set, grading and review updates.
    rows = await Database(user).rpc('submit_quiz', {'p_attempt_id': str(attempt_id),
        'p_submission_id': str(body.submission_id),
        'p_answers': [a.model_dump(mode='json') for a in body.answers]})
    return success({'attempt_id': str(attempt_id), 'submission_id': str(body.submission_id), 'results': rows})


@router.get('/reviews/due')
async def due_words(book_id: UUID | None = None, limit: int = Query(20, ge=1, le=100),
                    user=Depends(get_current_user)):
    rows = await Database(user).rpc('get_review_words', {'p_book_id': str(book_id) if book_id else None, 'p_limit': limit})
    return success({'words': rows})


@router.get('/recommendations')
async def recommendations(book_id: UUID, meaning_language: Language = 'ko',
                          level: Literal['beginner','intermediate','advanced'] = 'beginner',
                          llm_model: str = Query(..., min_length=1, max_length=200),
                          prompt_version: str = Query(..., min_length=1, max_length=200),
                          requested_count: int = Query(10, ge=1, le=20),
                          limit: int = Query(10, ge=1, le=100), user=Depends(get_current_user)):
    from backend.services.recommendation_service import Candidate, LearningEvent, learning_view
    db = Database(user)
    rows = await candidates(db, book_id, meaning_language, level, llm_model, prompt_version, requested_count)
    choices = [Candidate(user_id=user.id, word_id=str(r['word_id']), lemma=r['words']['lemma'],
                         level=r['level'], meaning_language=meaning_language) for r in rows]
    events = []
    # Paginate actual answer events; never fabricate empty history when DB is unavailable.
    owned = {c.word_id for c in choices}
    offset = 0
    while owned:
        batch = await db.request('GET', 'quiz_answers', params={
            'user_id':'eq.' + user.id,
            'select':'id,is_correct,answered_at,quiz_questions!inner(word_id)',
            'order':'id.asc', 'offset':str(offset), 'limit':'500'})
        if not isinstance(batch, list):
            raise HTTPException(502, '학습 이력 응답 형식이 올바르지 않습니다.')
        for row in batch:
            word = str(row['quiz_questions']['word_id'])
            if word in owned:
                events.append(LearningEvent(user_id=user.id, word_id=word,
                    correct=row['is_correct'], reviewed_at=row['answered_at']))
        if len(batch) < 500:
            break
        offset += len(batch)
    # Review due dates are authoritative DB state; apply only to the latest event.
    states = {}
    keys = sorted(owned, key=int)
    for start in range(0, len(keys), 100):
        batch = await db.request('GET', 'user_words', params={'user_id':'eq.' + user.id,
            'word_id':'in.(' + ','.join(keys[start:start+100]) + ')',
            'select':'word_id,next_review_at'})
        states.update({str(r['word_id']): r['next_review_at'] for r in batch})
    latest = {}
    for index, event in enumerate(events):
        if event.word_id not in latest or event.reviewed_at >= events[latest[event.word_id]].reviewed_at:
            latest[event.word_id] = index
    for word, index in latest.items():
        events[index] = LearningEvent.model_validate({**events[index].model_dump(), 'next_review_at':states.get(word)})
    try:
        view = learning_view(user.id, choices, events, level=level, meaning_language=meaning_language, limit=limit)
    except ModuleNotFoundError:
        raise HTTPException(503, 'AI 추천 모듈 배포가 필요합니다.') from None
    return success({**view['recommendations'], 'empty_reason':view['empty_reason'],
                    'candidate_scope':'latest_20_saved_lists_in_book_matching_settings'})


@router.get('/study/streak')
async def study_streak(user=Depends(get_current_user)):
    rows = await Database(user).rpc('get_study_streak', {})
    if len(rows) != 1:
        raise HTTPException(502, '학습 연속일 응답 형식이 올바르지 않습니다.')
    return success(rows[0])
