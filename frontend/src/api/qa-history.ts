// Past questions about a book. The server stores every answer that has sources (DB qa_logs).

import { historyKey } from './book-keys';
import { cache } from './cache';
import type { ApiResult } from './envelope';
import { requestJson } from './json-api';
import { HISTORY_LIMIT, toHistory, type QaEntry } from './qa-data';

const TIMEOUT_MS = 20_000;

/** The book's newest past questions, newest first. */
export function loadHistory(bookId: string, signal: AbortSignal): Promise<ApiResult<QaEntry[]>> {
  return requestJson({
    method: 'GET',
    path: `/api/v1/books/${encodeURIComponent(bookId)}/questions?limit=${HISTORY_LIMIT}`,
    parse: toHistory,
    signal,
    timeoutMs: TIMEOUT_MS,
  });
}

/** A question was answered, or a page was deleted: screens load it again. */
export function refreshHistory(bookId: string): void {
  cache.invalidate(historyKey(bookId));
}
