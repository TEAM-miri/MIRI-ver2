// Questions about a book (FE-04): response checks and input rules, for answers and for the
// history the server keeps. Follows backend/book_routes.py, rag_service.py and qa_history.py.
// No Expo dependencies, so Node tests can run it.

import type { BookPage } from './books-data';
import { isObject } from './envelope.ts';

/** The limit the backend enforces. */
export const MAX_QUESTION_LENGTH = 2000;
/** How many past questions are shown. */
export const HISTORY_LIMIT = 50;

/** A paragraph the answer is based on, identified by its IDs. */
export type QaSource = {
  pageId: string;
  paragraphId: string;
  pageNumber: number;
  version: number;
  chunkIndex: number | null; // the paragraph's place in the page, from 0; null = not told (history)
  content: string;
  // False when the page's text was changed after the answer was made.
  isLatest?: boolean;
};

/** A paragraph that was deleted after the answer was made (history): only its page is known. */
export type GoneSource = { gone: true; pageNumber: number; version: number };

// pendingPages: pages that weren't searched because they aren't prepared yet.
// historyId: its ID in the server's history; null = it couldn't be stored there; undefined = not told.
export type QaAnswer =
  | { status: 'ok'; answer: string; sources: (QaSource | GoneSource)[]; pendingPages: number[]; historyId?: string | null }
  | { status: 'no_evidence'; pendingPages: number[] }
  | { status: 'index_pending'; pendingPages: number[] };

/** One question with its answer, as kept in the history. */
export type QaEntry = { id: string; question: string; askedAt: string; answer: QaAnswer };

export type QuestionProblem = 'empty' | 'tooLong';

export function questionProblem(input: string): QuestionProblem | undefined {
  const length = [...input.trim()].length;
  if (length === 0) return 'empty';
  return length > MAX_QUESTION_LENGTH ? 'tooLong' : undefined;
}

// ---------------------------------------------------------------------------
// Response checks. Each returns undefined if the data isn't shaped as expected.
// ---------------------------------------------------------------------------

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isWhole(value: unknown, min: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min;
}

function toSource(raw: unknown): QaSource | undefined {
  if (!isObject(raw)) return undefined;
  const { page_id, paragraph_id, page_number, version, chunk_index, content } = raw;
  if (!isText(page_id) || !isText(paragraph_id) || !isText(content)) return undefined;
  if (!isWhole(page_number, 1) || !isWhole(version, 1) || !isWhole(chunk_index, 0)) return undefined;
  return {
    pageId: page_id,
    paragraphId: paragraph_id,
    pageNumber: page_number,
    version,
    chunkIndex: chunk_index,
    content,
    // Only an answer that was made before says this.
    ...(typeof raw.is_latest === 'boolean' ? { isLatest: raw.is_latest } : {}),
  };
}

// Whether the answer is in the server's history.
function toHistoryId(history: unknown): string | null | undefined {
  if (!isObject(history)) return undefined;
  if (history.saved === false) return null;
  return history.saved === true && isText(history.qa_id) ? history.qa_id : undefined;
}

/**
 * POST /api/v1/books/{book_id}/questions. An answer is only accepted with its sources, and
 * only with sources from the book that was asked about.
 */
export function toAnswer(data: unknown, bookId: string): QaAnswer | undefined {
  if (!isObject(data) || data.book_id !== bookId || !isObject(data.metadata) || !Array.isArray(data.sources)) return undefined;
  const { status, pending_pages } = data.metadata;
  if (!Array.isArray(pending_pages) || !pending_pages.every((page) => isWhole(page, 1))) return undefined;
  const pendingPages = [...(pending_pages as number[])].sort((a, b) => a - b);

  if (status === 'ok') {
    const sources: QaSource[] = [];
    for (const raw of data.sources) {
      const source = isObject(raw) && raw.book_id === bookId ? toSource(raw) : undefined;
      if (!source) return undefined;
      sources.push(source);
    }
    if (!isText(data.answer) || sources.length === 0) return undefined;
    const historyId = toHistoryId(data.history);
    return { status, answer: data.answer, sources, pendingPages, ...(historyId === undefined ? {} : { historyId }) };
  }
  if (status !== 'no_evidence' && status !== 'index_pending') return undefined;
  // Text without a basis must not be shown as an answer.
  if (isText(data.answer) || data.sources.length > 0) return undefined;
  return { status, pendingPages };
}

/** POST /api/v1/books/{book_id}/pages/{page_id}/index */
export function toIndexed(data: unknown, pageId: string): true | undefined {
  return isObject(data) && data.page_id === pageId && data.indexed === true ? true : undefined;
}

// ---------------------------------------------------------------------------
// The server's history
// ---------------------------------------------------------------------------

function toHistorySource(raw: unknown): QaSource | GoneSource | undefined {
  if (!isObject(raw)) return undefined;
  const { page_id, paragraph_id, page_number, version, content, is_latest } = raw;
  if (!isWhole(page_number, 1) || !isWhole(version, 1)) return undefined;
  if (paragraph_id === null || content === null) return { gone: true, pageNumber: page_number, version };
  if (!isWhole(paragraph_id, 1) && !isText(paragraph_id)) return undefined;
  if (!isText(page_id) || !isText(content) || typeof is_latest !== 'boolean') return undefined;
  return {
    pageId: page_id,
    paragraphId: String(paragraph_id),
    pageNumber: page_number,
    version,
    chunkIndex: null,
    content,
    isLatest: is_latest,
  };
}

/**
 * GET /api/v1/books/{book_id}/questions, newest first. A broken entry, or an answer without a
 * basis, is left out: it must not hide the others.
 */
export function toHistory(data: unknown): QaEntry[] | undefined {
  if (!isObject(data) || !Array.isArray(data.logs)) return undefined;
  return data.logs.flatMap((row): QaEntry[] => {
    if (!isObject(row) || !Array.isArray(row.sources) || row.sources.length === 0) return [];
    if (!isText(row.qa_id) || !isText(row.question) || !isText(row.answer) || !isText(row.created_at)) return [];
    const sources: (QaSource | GoneSource)[] = [];
    for (const raw of row.sources) {
      const source = toHistorySource(raw);
      if (!source) return [];
      sources.push(source);
    }
    const answer: QaAnswer = { status: 'ok', answer: row.answer, sources, pendingPages: [], historyId: row.qa_id };
    return [{ id: row.qa_id, question: row.question, askedAt: row.created_at, answer }];
  });
}

/** Whether the answer is based on this page. */
export function quotesPage(answer: QaAnswer, pageNumber: number): boolean {
  return answer.status === 'ok' && answer.sources.some((source) => source.pageNumber === pageNumber);
}

/**
 * Whether the text an answer is based on has changed or is gone since. `pages` is the book's
 * newest page list; undefined = not known, so nothing is claimed from it.
 */
export function isOutdated(answer: QaAnswer, pages: readonly BookPage[] | undefined): boolean {
  if (answer.status !== 'ok') return false;
  return answer.sources.some(
    (source) =>
      'gone' in source ||
      source.isLatest === false ||
      (pages !== undefined && !pages.some((page) => page.pageId === source.pageId)),
  );
}
