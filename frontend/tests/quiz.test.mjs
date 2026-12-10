import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isComplete,
  matchesAttempt,
  newAttempt,
  parseAttempt,
  submissionBody,
  toQuiz,
  toReviewDates,
  toSavedAttempt,
  toSubmission,
  toSummaries,
} from '../src/api/quiz-data.ts';
import { createQuizStore } from '../src/api/quiz-store.ts';

// get_quiz rows (quiz_jobs.sql).
const row = (id = 'q1', extra = {}) => ({
  attempt_id: 'a1', book_id: 'b1', attempt_status: 'open',
  question_id: id, question_no: Number(id.slice(1)), word_id: Number(id.slice(1)) + 10,
  prompt: 'harsh\nin the harshest weather.',
  choices: [{ id: `${id}a`, text: '혹독한' }, { id: `${id}b`, text: '꺼리는' }],
  selected_choice_id: null, correct_choice_id: null, is_correct: null,
  ...extra,
});
const reply = (questions = [row('q1'), row('q2')]) => ({ attempt_id: 'a1', questions });
const graded = (id, selected, correct, extra = {}) =>
  row(id, { attempt_status: 'submitted', selected_choice_id: selected, correct_choice_id: correct, is_correct: selected === correct, ...extra });
const saved1 = (rows = [graded('q1', 'q1a', 'q1a'), graded('q2', 'q2b', 'q2a')]) => toSavedAttempt(reply(rows), 'a1');
// submit_quiz rows.
const result1 = (id, selected, correct, extra = {}) => ({
  question_id: id, word_id: 1, selected_choice_id: selected, correct_choice_id: correct, is_correct: selected === correct,
  correct_count: 1, question_count: 2, is_new: true, ...extra,
});
const submitReply = (submissionId = 's1', results = [result1('q2', 'q2b', 'q2a'), result1('q1', 'q1a', 'q1a')]) => ({
  attempt_id: 'a1', submission_id: submissionId, results,
});

// --- responses ----------------------------------------------------------------

test('questions are read in order, the prompt split into word and sentence', () => {
  const quiz = toQuiz(reply([row('q2'), row('q1')]));
  assert.equal(quiz.attemptId, 'a1');
  assert.equal(quiz.bookId, 'b1');
  assert.deepEqual(quiz.questions.map((q) => q.id), ['q1', 'q2']);
  assert.deepEqual(quiz.questions[0], {
    id: 'q1', wordId: '11', lemma: 'harsh', sentence: 'in the harshest weather.',
    choices: [{ id: 'q1a', text: '혹독한' }, { id: 'q1b', text: '꺼리는' }],
  });
  assert.equal(toQuiz(reply([row('q1', { prompt: 'harsh' })])).questions[0].sentence, '');
  assert.deepEqual(toQuiz({ status: 'not_enough_words', questions: [] }), { status: 'not_enough_words' });
});

test('broken questions are refused', () => {
  const choices = row().choices;
  for (const bad of [
    reply([]),
    reply([row('q1'), row('q1')]),
    reply([row('q1', { choices: choices.slice(0, 1) })]),
    reply([row('q1', { choices: [choices[0], choices[0]] })]),
    reply([row('q1', { prompt: ' ' })]),
    reply([row('q1', { word_id: null })]),
    reply([row('q1', { attempt_id: 'other' })]),
    reply([row('q1'), row('q2', { attempt_status: 'submitted' })]),
    reply([row('q1', { attempt_status: 'submitted' })]),
    { questions: [row('q1')] },
    null,
  ]) assert.equal(toQuiz(bad), undefined);
});

test('the app never keeps a right answer before the submission', () => {
  assert.equal(JSON.stringify(toQuiz(reply([row('q1', { correct_choice_id: 'q1a' })]))).includes('correct'), false);
});

test('a saved attempt shows the server grades; a contradicting one is refused', () => {
  assert.deepEqual(saved1().saved.grades.map((g) => g.isCorrect), [true, false]);
  assert.equal(saved1().saved.grades[1].correctId, 'q2a');
  assert.deepEqual(toSavedAttempt(reply(), 'a1'), { saved: null }, 'not submitted yet');
  assert.equal(toSavedAttempt(reply(), 'a2'), undefined, 'another attempt');
  assert.equal(saved1([graded('q1', 'q1a', 'q1a', { is_correct: false })]), undefined);
  assert.equal(saved1([graded('q1', 'x', 'q1a')]), undefined, 'a choice that is not there');
  assert.equal(saved1([graded('q1', 'q1a', null)]), undefined, 'no right answer');
  assert.equal(saved1([graded('q1', null, 'q1a')]).saved.grades[0].selectedId, null, 'skipped = wrong');
  assert.equal(saved1([graded('q1', null, 'q1a', { is_correct: true })]), undefined);
});

test('past quizzes are read, newest first, without unfinished ones', () => {
  const item = (id, at, extra = {}) => ({ id, book_id: 'b1', status: 'submitted', question_count: 5, correct_count: 3, submission_id: 's', created_at: at, submitted_at: at, ...extra });
  const open = item('0', '2026-11-03T00:00:00Z', { status: 'open', correct_count: null, submission_id: null, submitted_at: null });
  assert.deepEqual(toSummaries({ attempts: [item('1', '2026-11-01T00:00:00Z'), open, item('2', '2026-11-02T00:00:00Z')] }).map((s) => s.id), ['2', '1']);
  assert.deepEqual(toSummaries({ attempts: [] }), []);
  assert.equal(toSummaries({ attempts: [item('1', '2026-11-01T00:00:00Z', { correct_count: 6 })] }), undefined);
  assert.equal(toSummaries({ attempts: [item('1', null)] }), undefined);
});

test('next review dates come from the words; a word without one is left out', () => {
  const at = '2026-11-25T00:00:00+00:00';
  assert.deepEqual(toReviewDates([{ word_id: 11, next_review_at: at }, { word_id: 12, next_review_at: null }]), { 11: at });
  assert.deepEqual(toReviewDates([]), {});
  assert.equal(toReviewDates([{ next_review_at: at }]), undefined);
  assert.equal(toReviewDates(null), undefined);
});

// --- the attempt on the phone -----------------------------------------------------

const answered = (extra = {}) => ({ ...newAttempt(toQuiz(reply())), answers: { q1: 'q1a', q2: 'q2b' }, ...extra });

test('an attempt survives storage; a broken one is thrown away', () => {
  const attempt = answered({ submissionId: 's1', sent: true });
  assert.deepEqual(parseAttempt(JSON.stringify(attempt)), attempt);
  const open = { ...answered(), answers: { q1: 'q1a', q2: 'gone', zz: 'x' } };
  assert.deepEqual(parseAttempt(JSON.stringify(open)).answers, { q1: 'q1a' }, 'unknown choices are dropped');
  assert.equal(parseAttempt(null), undefined);
  assert.equal(parseAttempt('nope'), undefined);
  assert.equal(parseAttempt(JSON.stringify({ ...attempt, submissionId: null })), undefined, 'sent without an ID');
  assert.equal(parseAttempt(JSON.stringify({ ...attempt, answers: {} })), undefined, 'sent without answers');
  assert.equal(parseAttempt(JSON.stringify({ ...attempt, attemptId: undefined })), undefined, 'from before attempts');
});

test('the body has every answer once, and a result must match it', () => {
  assert.deepEqual(submissionBody(answered(), 's1'), {
    submission_id: 's1',
    answers: [{ question_id: 'q1', selected_choice_id: 'q1a' }, { question_id: 'q2', selected_choice_id: 'q2b' }],
  });
  assert.equal(isComplete(answered()), true);
  assert.equal(isComplete(newAttempt(toQuiz(reply()))), false);
  const sent = toSubmission(submitReply(), answered(), 's1');
  assert.deepEqual(sent, saved1().saved, 'the same as reading it again');
  assert.equal(matchesAttempt(sent, answered()), true);
  assert.equal(matchesAttempt(sent, answered({ answers: { q1: 'q1b', q2: 'q2b' } })), false);
  assert.equal(matchesAttempt(saved1([graded('q1', 'q1a', 'q1a')]).saved, answered()), false);
});

test('an answer to a submission must be about that submission, with every question', () => {
  assert.equal(toSubmission(submitReply('s2'), answered(), 's1'), undefined);
  assert.equal(toSubmission({ ...submitReply(), attempt_id: 'a2' }, answered(), 's1'), undefined);
  assert.equal(toSubmission(submitReply('s1', [result1('q1', 'q1a', 'q1a')]), answered(), 's1'), undefined);
  assert.equal(toSubmission(submitReply('s1', [result1('q1', 'q1a', 'q1a'), result1('q1', 'q1a', 'q1a')]), answered(), 's1'), undefined);
  assert.equal(toSubmission(submitReply('s1', [result1('q1', 'q1a', 'q1a'), result1('q2', 'q2b', 'q2a', { is_correct: true })]), answered(), 's1'), undefined);
});

// --- sending it once ----------------------------------------------------------------

const ok = (data) => ({ ok: true, data });
const fail = (kind) => ({ ok: false, error: { kind, message: kind } });

// `submits` / `checks`: the server's answers, in order. `stored` = the phone's storage.
function fake({ submits = [], checks = [], stored, quizzes = [ok(toQuiz(reply()))] } = {}) {
  const log = [];
  const saved = [];
  let storage = stored;
  let ids = 0;
  const store = createQuizStore({
    load: async (bookId) => { log.push(`load ${bookId}`); return quizzes.length > 1 ? quizzes.shift() : quizzes[0]; },
    submit: async (attempt, id) => { log.push(`submit ${id} stored:${storage?.submissionId}`); return submits.shift(); },
    check: async (id) => { log.push(`check ${id}`); return checks.shift(); },
    read: async () => storage,
    write: async (attempt) => { storage = attempt ?? undefined; },
    onSaved: (item) => saved.push(item.id),
    newId: () => `s${++ids}`,
    now: () => 0,
    mismatch: () => ({ kind: 'server', message: 'mismatch' }),
  });
  const answerAll = () => { store.answer('q1', 'q1a'); store.answer('q2', 'q2b'); };
  return { store, log, saved, answerAll, storage: () => storage };
}
const result = () => ok(saved1().saved);

test('answers are sent once; done only with the saved result', async () => {
  const { store, log, saved, answerAll, storage } = fake({ submits: [result()] });
  await store.open('b1');
  store.answer('q1', 'q1a');
  await store.submit();
  assert.equal(store.get().step, 'answering', 'not before every question is answered');
  answerAll();
  await Promise.all([store.submit(), store.submit(), store.submit()]);
  assert.deepEqual(log, ['load b1', 'submit s1 stored:s1'], 'sent once, and the ID was stored before');
  assert.equal(store.get().step, 'done');
  assert.deepEqual(saved, ['a1']);
  assert.equal(storage(), undefined);
});

test('a lost answer is checked: saved means done, without sending again', async () => {
  for (const kind of ['network', 'timeout', 'busy', 'server']) {
    const { store, log, answerAll } = fake({ submits: [fail(kind)], checks: [result()] });
    await store.open('b1');
    answerAll();
    await store.submit();
    assert.equal(store.get().step, 'done', kind);
    assert.deepEqual(log, ['load b1', 'submit s1 stored:s1', 'check a1']);
  }
});

test('not saved: sending again is offered, with the same ID', async () => {
  const { store, log, answerAll, saved } = fake({ submits: [fail('busy'), result()], checks: [ok(null)] });
  await store.open('b1');
  answerAll();
  await store.submit();
  assert.equal(store.get().step, 'notSaved');
  assert.deepEqual(saved, []);
  await store.submit();
  assert.equal(store.get().step, 'done');
  assert.deepEqual(log.filter((l) => l.startsWith('submit')), ['submit s1 stored:s1', 'submit s1 stored:s1']);
});

test('while nobody knows, it cannot be sent again: only checked', async () => {
  const { store, log, answerAll } = fake({ submits: [fail('network')], checks: [fail('network'), result()] });
  await store.open('b1');
  answerAll();
  await store.submit();
  assert.equal(store.get().step, 'unclear');
  await store.submit();
  store.answer('q1', 'q1b');
  assert.equal(store.get().attempt.answers.q1, 'q1a', 'locked');
  assert.equal(log.filter((l) => l.startsWith('submit')).length, 1);
  await store.check();
  assert.equal(store.get().step, 'done');
});

test('after a restart, a sent quiz is checked before anything else', async () => {
  const stored = answered({ submissionId: 's9', sent: true });
  const saved = fake({ stored, checks: [result()] });
  await saved.store.open('b1');
  assert.equal(saved.store.get().step, 'done');
  assert.deepEqual(saved.log, ['check a1'], 'no new questions, nothing sent');

  const lost = fake({ stored, checks: [ok(null)], submits: [result()] });
  await lost.store.open('b1');
  assert.equal(lost.store.get().step, 'notSaved');
  await lost.store.submit();
  assert.equal(lost.store.get().step, 'done');
  assert.deepEqual(lost.log, ['check a1', 'submit s9 stored:s9']);
});

test('after a restart, an unfinished quiz continues where it was', async () => {
  const stored = answered({ answers: { q1: 'q1b' } });
  const { store, log } = fake({ stored });
  await store.open('b1');
  assert.equal(store.get().step, 'answering');
  assert.equal(store.get().resumed, true);
  assert.deepEqual(store.get().attempt.answers, { q1: 'q1b' });
  assert.deepEqual(log, []);
});

test('a refusal is never done; only a sign-in problem can be sent again', async () => {
  for (const [kind, canRetry] of [['invalid', false], ['notFound', false], ['auth', true]]) {
    const { store, saved, answerAll } = fake({ submits: [fail(kind)] });
    await store.open('b1');
    answerAll();
    await store.submit();
    assert.equal(store.get().step, 'refused', kind);
    assert.equal(store.get().canRetry, canRetry, kind);
    assert.deepEqual(saved, []);
  }
});

test('a result that is not what was answered does not look saved', async () => {
  const other = ok(saved1([graded('q1', 'q1b', 'q1a'), graded('q2', 'q2b', 'q2a')]).saved);
  const { store, saved, answerAll } = fake({ submits: [other] });
  await store.open('b1');
  answerAll();
  await store.submit();
  assert.equal(store.get().step, 'refused');
  assert.deepEqual(saved, []);
});

test('discarding starts a new quiz with a new ID', async () => {
  const { store, log, answerAll } = fake({ submits: [fail('network'), result()], checks: [fail('network')] });
  await store.open('b1');
  answerAll();
  await store.submit();
  await store.restart();
  assert.equal(store.get().step, 'answering');
  assert.deepEqual(store.get().attempt.answers, {});
  answerAll();
  await store.submit();
  assert.equal(store.get().step, 'done');
  assert.deepEqual(log, ['load b1', 'submit s1 stored:s1', 'check a1', 'load b1', 'submit s2 stored:s2']);
});

test('saved while the screen was closed: the result is shown first, then a new quiz', async () => {
  const { store, log, answerAll } = fake({ submits: [result()] });
  await store.open('b1');
  answerAll();
  await store.submit();
  await store.open('b1');
  assert.equal(store.get().step, 'done', 'not replaced by new questions');
  store.finish();
  await store.open('b1');
  assert.equal(store.get().step, 'answering');
  assert.equal(log.filter((l) => l === 'load b1').length, 2);
});

test('no questions: not enough words and failures are told apart, and can be tried again', async () => {
  const { store } = fake({ quizzes: [fail('busy'), ok({ status: 'not_enough_words' }), ok({ status: 'no_word_list' }), ok(toQuiz(reply()))] });
  await store.open('b1');
  assert.equal(store.get().step, 'failed');
  await store.open('b1');
  assert.deepEqual(store.get(), { step: 'notEnough', noList: false });
  await store.open('b1');
  assert.deepEqual(store.get(), { step: 'notEnough', noList: true });
  await store.open('b1');
  assert.equal(store.get().step, 'answering');
});

test('already submitted: the server is asked; the same answers count as saved, others never', async () => {
  const mine = fake({ submits: [fail('conflict')], checks: [result()] });
  await mine.store.open('b1');
  mine.answerAll();
  await mine.store.submit();
  assert.equal(mine.store.get().step, 'done');
  assert.deepEqual(mine.log, ['load b1', 'submit s1 stored:s1', 'check a1']);

  const other = fake({ submits: [fail('conflict')], checks: [ok(saved1([graded('q1', null, 'q1a'), graded('q2', null, 'q2a')]).saved)] });
  await other.store.open('b1');
  other.answerAll();
  await other.store.submit();
  assert.equal(other.store.get().step, 'refused');
  assert.equal(other.store.get().canRetry, false);
  assert.deepEqual(other.saved, []);
});

test('a quiz that is gone can only be replaced, with questions about the same book', async () => {
  const { store, log, answerAll } = fake({ submits: [fail('network')], checks: [fail('notFound')] });
  await store.open('b1');
  answerAll();
  await store.submit();
  assert.equal(store.get().step, 'refused');
  await store.restart();
  assert.equal(store.get().step, 'answering');
  assert.equal(log.at(-1), 'load b1');
});

test('an unfinished quiz continues, also when another book was chosen', async () => {
  const { store, log } = fake({ stored: answered({ answers: { q1: 'q1b' } }) });
  await store.open('b2');
  assert.equal(store.get().step, 'answering');
  assert.equal(store.get().attempt.bookId, 'b1');
  assert.deepEqual(log, []);
});
