// Preparing pages for questions, and asking about one book (FE-04). Like the other services,
// every function returns `{ ok, data }` or `{ ok: false, error }` and never throws.

import { USE_MOCK } from '@/config';
import { currentStrings } from '@/strings';

import { apiFailure } from './envelope';
import { requestJson, type ApiResult } from './json-api';
import { toAnswer, toIndexed, type QaAnswer } from './qa-data';
import type { Language } from './response-data';

// Not covered by the backend's 90-second limit: each can make two AI calls of up to 120
// seconds, one after the other.
const TIMEOUT_MS = USE_MOCK ? 6_000 : 240_000;

/** Prepares one page. Repeating it is safe: a prepared page isn't processed again. */
export function indexPage(bookId: string, pageId: string, signal: AbortSignal): Promise<ApiResult<true>> {
  return requestJson({
    method: 'POST',
    path: `/api/v1/books/${encodeURIComponent(bookId)}/pages/${encodeURIComponent(pageId)}/index`,
    parse: (data) => toIndexed(data, pageId),
    signal,
    timeoutMs: TIMEOUT_MS,
  });
}

/**
 * Asks one question. The same request ID again gives the answer the server already has; a
 * changed question or language needs a new one.
 */
export async function askBook(
  bookId: string,
  question: string,
  meaningLanguage: Language,
  signal: AbortSignal,
  requestId: string,
): Promise<ApiResult<QaAnswer>> {
  const result = await requestJson({
    method: 'POST',
    path: `/api/v1/books/${encodeURIComponent(bookId)}/questions`,
    body: { question, meaning_language: meaningLanguage, request_id: requestId },
    parse: (data) => toAnswer(data, bookId),
    signal,
    timeoutMs: TIMEOUT_MS,
  });
  if (result.ok) return result;
  const strings = currentStrings();
  if (result.error.kind === 'notFound') return apiFailure('notFound', strings.errors.codes.BOOK_NOT_FOUND);
  // A page's text changed while the answer was being made.
  if (result.error.kind === 'conflict') return apiFailure('conflict', strings.qa.changed);
  return result;
}
