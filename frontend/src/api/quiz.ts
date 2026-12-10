// Quiz questions, submitting them once, and saved results (FE-06), as in the backend's
// V2_API_HANDOFF.md. Screens must check QUIZ_READY (config.ts): with a real server it's off
// until EXPO_PUBLIC_QUIZ is on.

import { USE_MOCK } from '@/config';
import { currentStrings } from '@/strings';

import { getSignedInClient } from './auth';
import { dbQuery, runDb } from './db-call';
import { apiFailure } from './envelope';
import { requestJson, type ApiResult } from './json-api';
import { lastBookId } from './last-book';
import { mockReviewDateRows } from './mock';
import {
  submissionBody,
  toQuiz,
  toReviewDates,
  toSavedAttempt,
  toSubmission,
  toSummaries,
  type Quiz,
  type QuizAttempt,
  type QuizSubmission,
  type QuizSummary,
} from './quiz-data';
import { loadStudySettings } from './study-settings';
import { settingsFields } from './study-settings-data';

// Making a quiz reads many lists first.
const TIMEOUT_MS = USE_MOCK ? 4_000 : 30_000;
const QUESTION_COUNT = 5;

// Cache keys (cache.ts).
export const QUIZ_HISTORY_KEY = 'quiz:history';
export const attemptKey = (attemptId: string) => `quiz:attempt:${attemptId}`;
// 'learning:' because it changes with every saved quiz (LEARNING_PREFIX).
export const reviewDatesKey = (attemptId: string) => `learning:dates:${attemptId}`;

const forever = () => new AbortController().signal;

/** New questions about a book's words (null = the book used last), without the right answers. */
export async function getQuiz(bookId: string | null): Promise<ApiResult<Quiz>> {
  const id = bookId ?? (await lastBookId());
  if (id === null) return { ok: true, data: { status: 'no_word_list' } };
  const loaded = await loadStudySettings(id, forever());
  if (!loaded.ok) return loaded;
  const settings = loaded.data;
  if (!settings) return { ok: true, data: { status: 'no_word_list' } };
  return requestJson({
    method: 'POST',
    path: '/api/v1/quiz',
    body: { ...settingsFields(id, settings), question_count: QUESTION_COUNT },
    parse: toQuiz,
    signal: forever(),
    timeoutMs: TIMEOUT_MS,
  });
}

/** Sends the whole quiz. The same ID must give the same result, however often it's sent. */
export function submitQuiz(attempt: QuizAttempt, submissionId: string): Promise<ApiResult<QuizSubmission>> {
  return requestJson({
    method: 'POST',
    path: `/api/v1/quiz/${encodeURIComponent(attempt.attemptId)}/submissions`,
    body: submissionBody(attempt, submissionId),
    parse: (data) => toSubmission(data, attempt, submissionId),
    signal: forever(),
    timeoutMs: TIMEOUT_MS,
  });
}

/** Whether an attempt was submitted; null = it wasn't. */
export async function checkAttempt(
  attemptId: string,
  signal: AbortSignal = forever(),
): Promise<ApiResult<QuizSubmission | null>> {
  const result = await requestJson({
    method: 'GET',
    path: `/api/v1/quiz/${encodeURIComponent(attemptId)}`,
    parse: (data) => toSavedAttempt(data, attemptId),
    signal,
    timeoutMs: TIMEOUT_MS,
  });
  if (result.ok) return { ok: true, data: result.data.saved };
  return result.error.kind === 'notFound' ? apiFailure('notFound', currentStrings().quiz.resultNotFound) : result;
}

/** One saved result. */
export async function getSubmission(attemptId: string, signal: AbortSignal): Promise<ApiResult<QuizSubmission>> {
  const result = await checkAttempt(attemptId, signal);
  if (!result.ok) return result;
  return result.data ? { ok: true, data: result.data } : apiFailure('notFound', currentStrings().quiz.resultNotFound);
}

/** Saved quizzes, newest first. */
export function getQuizHistory(signal: AbortSignal): Promise<ApiResult<QuizSummary[]>> {
  return requestJson({
    method: 'GET',
    path: '/api/v1/quiz-attempts?limit=100',
    parse: toSummaries,
    signal,
    timeoutMs: TIMEOUT_MS,
  });
}

/** When these words come up for review next: the server's dates, by word ID. */
export function getReviewDates(wordIds: string[], signal: AbortSignal): Promise<ApiResult<Record<string, string>>> {
  return runDb(
    signal,
    async (abort) =>
      toReviewDates(
        USE_MOCK
          ? await mockReviewDateRows(wordIds, abort)
          : await dbQuery(
              (await getSignedInClient())
                .from('user_words')
                .select('word_id, next_review_at')
                .in('word_id', wordIds)
                .abortSignal(abort),
            ),
      ),
    currentStrings().errors.generic,
  );
}
