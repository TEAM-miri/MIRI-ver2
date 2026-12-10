// Quizzes (FE-06): response checks and the quiz kept on this phone while it's being answered.
// Follows backend/V2_API_HANDOFF.md and the rows of get_quiz / submit_quiz (quiz_jobs.sql).
// No Expo dependencies, so Node tests can run it.

import { isObject } from './envelope.ts';

export type QuizChoice = { id: string; text: string };
export type QuizQuestion = { id: string; wordId: string; lemma: string; sentence: string; choices: QuizChoice[] };

/** Questions to answer, or why there are none. Never includes the right answers. */
export type Quiz =
  | { status: 'ok'; attemptId: string; bookId: string; questions: QuizQuestion[] }
  | { status: 'not_enough_words' }
  | { status: 'no_word_list' }; // no list saved in this book on this phone (study-settings.ts)

/** One graded question. The grade comes from the server only. selectedId null = skipped. */
export type QuizGrade = { question: QuizQuestion; selectedId: string | null; correctId: string; isCorrect: boolean };
export type QuizSubmission = { id: string; bookId: string; grades: QuizGrade[] }; // id = the attempt's
export type QuizSummary = { id: string; submittedAt: string; total: number; correct: number };

/** The quiz being answered. `sent`: it was sent at least once, so it may be saved already. */
export type QuizAttempt = {
  attemptId: string;
  bookId: string;
  questions: QuizQuestion[];
  answers: Record<string, string>; // question ID → choice ID
  // Made once, just before the first send, and kept for every retry.
  submissionId: string | null;
  sent: boolean;
};

export function newAttempt({ attemptId, bookId, questions }: Extract<Quiz, { status: 'ok' }>): QuizAttempt {
  return { attemptId, bookId, questions, answers: {}, submissionId: null, sent: false };
}

export function isComplete(attempt: QuizAttempt): boolean {
  return attempt.questions.every((question) => attempt.answers[question.id] !== undefined);
}

// ---------------------------------------------------------------------------
// Response checks. Each returns undefined if the data isn't shaped as expected.
// ---------------------------------------------------------------------------

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isDate(value: unknown): value is string {
  return isText(value) && !Number.isNaN(Date.parse(value));
}

// word_id is words.id, a number.
function toWordId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isInteger(value)) return String(value);
  return isText(value) ? value : undefined;
}

function toChoices(raw: unknown): QuizChoice[] | undefined {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 6) return undefined;
  const choices: QuizChoice[] = [];
  for (const choice of raw) {
    if (!isObject(choice) || !isText(choice.id) || !isText(choice.text)) return undefined;
    if (choices.some((other) => other.id === choice.id)) return undefined;
    choices.push({ id: choice.id, text: choice.text });
  }
  return choices;
}

// The server sends the word and its sentence as one prompt: "harsh\nin the harshest weather."
function toQuestion(raw: Record<string, unknown>): QuizQuestion | undefined {
  const wordId = toWordId(raw.word_id);
  const choices = toChoices(raw.choices);
  if (!isText(raw.question_id) || !isText(raw.prompt) || !wordId || !choices) return undefined;
  const [lemma, ...rest] = raw.prompt.trim().split('\n');
  return { id: raw.question_id, wordId, lemma: lemma.trim(), sentence: rest.join('\n').trim(), choices };
}

function unique(ids: string[]): boolean {
  return new Set(ids).size === ids.length;
}

type Row = { question: QuizQuestion; raw: Record<string, unknown>; bookId: string; no: number };

// get_quiz rows in question order: all of this attempt, all in the same state.
function toRows(data: unknown, attemptId: string): { open: boolean; rows: Row[] } | undefined {
  if (!Array.isArray(data) || data.length === 0) return undefined;
  const rows: Row[] = [];
  for (const raw of data) {
    if (!isObject(raw) || raw.attempt_id !== attemptId || !isText(raw.book_id)) return undefined;
    if (raw.attempt_status !== data[0].attempt_status || typeof raw.question_no !== 'number') return undefined;
    const question = toQuestion(raw);
    if (!question) return undefined;
    rows.push({ question, raw, bookId: raw.book_id, no: raw.question_no });
  }
  const status = rows[0].raw.attempt_status;
  if (status !== 'open' && status !== 'submitted') return undefined;
  if (!unique(rows.map((row) => row.question.id))) return undefined;
  return { open: status === 'open', rows: rows.sort((a, b) => a.no - b.no) };
}

/** POST /api/v1/quiz: { status: "not_enough_words" } or { attempt_id, questions: get_quiz rows } */
export function toQuiz(data: unknown): Quiz | undefined {
  if (!isObject(data)) return undefined;
  if (data.status === 'not_enough_words') return { status: 'not_enough_words' };
  if (!isText(data.attempt_id)) return undefined;
  const quiz = toRows(data.questions, data.attempt_id);
  if (!quiz?.open) return undefined;
  return {
    status: 'ok',
    attemptId: data.attempt_id,
    bookId: quiz.rows[0].bookId,
    questions: quiz.rows.map((row) => row.question),
  };
}

// Nothing is graded here: a grade that contradicts itself is refused.
function toGrade(question: QuizQuestion, raw: Record<string, unknown>): QuizGrade | undefined {
  const { selected_choice_id: selected, correct_choice_id: correct, is_correct: isCorrect } = raw;
  const known = (choice: unknown): choice is string => question.choices.some((item) => item.id === choice);
  if (!(selected === null || known(selected)) || !known(correct)) return undefined;
  if (typeof isCorrect !== 'boolean' || isCorrect !== (selected === correct)) return undefined;
  return { question, selectedId: selected, correctId: correct, isCorrect };
}

/** GET /api/v1/quiz/{attempt_id}: { questions: get_quiz rows }. null = not submitted yet. */
export function toSavedAttempt(data: unknown, attemptId: string): { saved: QuizSubmission | null } | undefined {
  const quiz = isObject(data) ? toRows(data.questions, attemptId) : undefined;
  if (!quiz) return undefined;
  if (quiz.open) return { saved: null };
  const grades: QuizGrade[] = [];
  for (const { question, raw } of quiz.rows) {
    const grade = toGrade(question, raw);
    if (!grade) return undefined;
    grades.push(grade);
  }
  return { saved: { id: attemptId, bookId: quiz.rows[0].bookId, grades } };
}

/**
 * POST /api/v1/quiz/{attempt_id}/submissions: { submission_id, results: submit_quiz rows }.
 * The rows only have IDs, so the questions come from the attempt that was sent.
 */
export function toSubmission(data: unknown, attempt: QuizAttempt, submissionId: string): QuizSubmission | undefined {
  if (!isObject(data) || data.attempt_id !== attempt.attemptId || data.submission_id !== submissionId) return undefined;
  if (!Array.isArray(data.results) || data.results.length !== attempt.questions.length) return undefined;
  const results: unknown[] = data.results;
  const grades: QuizGrade[] = [];
  for (const question of attempt.questions) {
    const raw = results.find((row) => isObject(row) && row.question_id === question.id);
    const grade = isObject(raw) ? toGrade(question, raw) : undefined;
    if (!grade) return undefined;
    grades.push(grade);
  }
  return { id: attempt.attemptId, bookId: attempt.bookId, grades };
}

/** Whether a submission holds exactly what was answered: anything else must not look saved. */
export function matchesAttempt(submission: QuizSubmission, attempt: QuizAttempt): boolean {
  return (
    submission.id === attempt.attemptId &&
    submission.grades.length === attempt.questions.length &&
    submission.grades.every((grade) => attempt.answers[grade.question.id] === grade.selectedId)
  );
}

/** GET /api/v1/quiz-attempts: { attempts }. Open ones are left out: they were never finished. */
export function toSummaries(data: unknown): QuizSummary[] | undefined {
  if (!isObject(data) || !Array.isArray(data.attempts)) return undefined;
  const list: QuizSummary[] = [];
  for (const raw of data.attempts) {
    if (!isObject(raw) || !isText(raw.id)) return undefined;
    if (raw.status === 'open') continue;
    const { question_count: total, correct_count: correct } = raw;
    if (raw.status !== 'submitted' || !isDate(raw.submitted_at)) return undefined;
    if (typeof total !== 'number' || typeof correct !== 'number') return undefined;
    if (!Number.isInteger(total) || !Number.isInteger(correct) || total < 1 || correct < 0 || correct > total) return undefined;
    list.push({ id: raw.id, submittedAt: raw.submitted_at, total, correct });
  }
  return list.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
}

/** user_words rows: when each word comes up for review next. Words without a date are left out. */
export function toReviewDates(rows: unknown): Record<string, string> | undefined {
  if (!Array.isArray(rows)) return undefined;
  const dates: Record<string, string> = {};
  for (const row of rows) {
    const wordId = isObject(row) ? toWordId(row.word_id) : undefined;
    if (!isObject(row) || !wordId) return undefined;
    if (isDate(row.next_review_at)) dates[wordId] = row.next_review_at;
  }
  return dates;
}

export function submissionBody(attempt: QuizAttempt, submissionId: string) {
  return {
    submission_id: submissionId,
    answers: attempt.questions.map((question) => ({
      question_id: question.id,
      selected_choice_id: attempt.answers[question.id] ?? null,
    })),
  };
}

// ---------------------------------------------------------------------------
// The quiz kept on this phone
// ---------------------------------------------------------------------------

/** A stored attempt, or undefined when there is none or it's broken. */
export function parseAttempt(json: string | null): QuizAttempt | undefined {
  let raw: unknown;
  try {
    raw = json === null ? undefined : JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!isObject(raw) || !Array.isArray(raw.questions) || !isObject(raw.answers) || typeof raw.sent !== 'boolean') return undefined;
  // Quizzes stored before the server kept attempts have neither ID.
  if (!isText(raw.attemptId) || !isText(raw.bookId)) return undefined;
  if (raw.submissionId !== null && !isText(raw.submissionId)) return undefined;
  if (raw.sent && raw.submissionId === null) return undefined;
  const questions: QuizQuestion[] = [];
  for (const item of raw.questions) {
    if (!isObject(item) || !isText(item.id) || !isText(item.wordId) || !isText(item.lemma)) return undefined;
    const choices = toChoices(item.choices);
    if (!choices || typeof item.sentence !== 'string') return undefined;
    questions.push({ id: item.id, wordId: item.wordId, lemma: item.lemma, sentence: item.sentence, choices });
  }
  if (questions.length === 0 || !unique(questions.map((question) => question.id))) return undefined;
  // Answers to questions or choices that aren't there are dropped.
  const answers: Record<string, string> = {};
  for (const question of questions) {
    const choice = raw.answers[question.id];
    if (typeof choice === 'string' && question.choices.some((item) => item.id === choice)) answers[question.id] = choice;
  }
  const { attemptId, bookId, submissionId, sent } = raw as { attemptId: string; bookId: string; submissionId: string | null; sent: boolean };
  const attempt: QuizAttempt = { attemptId, bookId, questions, answers, submissionId, sent };
  // A sent quiz with missing answers can't be what was sent.
  return attempt.sent && !isComplete(attempt) ? undefined : attempt;
}
