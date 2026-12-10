// Books and their pages (FE-02). Like the other services, every function returns
// `{ ok, data }` or `{ ok: false, error }` and never throws.
// The backend has no book list endpoint, so the list is read from Supabase with the user's
// own login (row-level security returns only their rows), like "내 단어장".

import { USE_MOCK } from '@/config';
import { currentStrings } from '@/strings';

import { getSignedInClient } from './auth';
import { BOOKS_KEY, LEARNING_PREFIX, PAGE_PREFIX, PAGES_PREFIX, pagesKey } from './book-keys';
import {
  findCreatedBook,
  toBookId,
  toBookPages,
  toBooks,
  toRegisteredPage,
  type Book,
  type BookPage,
  type RegisteredPage,
} from './books-data';
import { cache } from './cache';
import { confirmDelete } from './confirm-delete';
import { dbQuery, runDb } from './db-call';
import { apiFailure } from './envelope';
import { requestJson, type ApiResult } from './json-api';
import { forgetBook } from './last-book';
import { mockBookRows, mockCountBook, mockCountPage, mockDeleteBook, mockDeletePage } from './mock';
import { pageIndexer } from './page-indexer';
import { quotesPage } from './qa-data';
import { refreshHistory } from './qa-history';
import { askStore } from './qa-session';
import type { Language } from './response-data';
export type { Book, BookPage } from './books-data';

// The backend gives each DB request 12 seconds; leave room for sign-in on top.
const TIMEOUT_MS = 20_000;

/** The user's books, newest first. */
export function listBooks(signal: AbortSignal): Promise<ApiResult<Book[]>> {
  return runDb(
    signal,
    async (abort) =>
      toBooks(
        USE_MOCK
          ? await mockBookRows(abort)
          : await dbQuery(
              (await getSignedInClient())
                .from('books')
                .select('id, title')
                .order('created_at', { ascending: false })
                .abortSignal(abort),
            ),
      ),
    currentStrings().capture.booksFailed,
  );
}

/**
 * Creates a book. The endpoint takes no request ID, so the server can't recognise a repeat:
 * instead the book list is checked for a book that wasn't in `known`, after an unclear
 * failure and again before a retry. The language is not sent: a book without one accepts
 * pages in any language.
 */
export async function createBook(
  title: string,
  known: readonly Book[],
  isRetry: boolean,
  signal: AbortSignal,
): Promise<ApiResult<Book>> {
  if (isRetry) {
    const made = await findMade(title, known, signal);
    if (made) return { ok: true, data: made };
  }
  const result = await requestJson({
    method: 'POST',
    path: '/api/v1/books',
    body: { title },
    parse: toBookId,
    signal,
    timeoutMs: TIMEOUT_MS,
  });
  if (result.ok) {
    cache.invalidate(BOOKS_KEY);
    return { ok: true, data: { id: result.data, title } };
  }
  if (['network', 'timeout', 'server', 'busy'].includes(result.error.kind)) {
    const made = await findMade(title, known, signal);
    if (made) return { ok: true, data: made };
  }
  return result;
}

async function findMade(title: string, known: readonly Book[], signal: AbortSignal): Promise<Book | undefined> {
  const list = await listBooks(signal);
  const made = list.ok ? findCreatedBook(list.data, known, title) : undefined;
  if (made) cache.invalidate(BOOKS_KEY);
  return made;
}

/** A book's pages (latest version of each), by page number. */
export async function listPages(bookId: string, signal: AbortSignal): Promise<ApiResult<BookPage[]>> {
  const result = await requestJson({
    method: 'GET',
    path: `/api/v1/books/${encodeURIComponent(bookId)}/pages`,
    parse: toBookPages,
    signal,
    timeoutMs: TIMEOUT_MS,
  });
  // The backend's own message doesn't say what is missing.
  if (!result.ok && result.error.kind === 'notFound') {
    return apiFailure('notFound', currentStrings().errors.codes.BOOK_NOT_FOUND);
  }
  return result;
}

/**
 * Saves a corrected page text. The server keeps the old text as an older version and answers
 * with the new version's own page ID. Sending the same text again is safe: it answers with
 * the version that already has it.
 */
export async function updatePageText(
  page: { bookId: string; pageNumber: number; language: Language; ocrText: string; text: string },
  signal: AbortSignal,
): Promise<ApiResult<RegisteredPage>> {
  const result = await requestJson({
    method: 'POST',
    path: `/api/v1/books/${encodeURIComponent(page.bookId)}/pages`,
    body: { page_number: page.pageNumber, language: page.language, ocr_text: page.ocrText, confirmed_text: page.text },
    parse: toRegisteredPage,
    signal,
    timeoutMs: TIMEOUT_MS,
  });
  if (result.ok) cache.invalidate(PAGES_PREFIX);
  return result;
}

// ---------------------------------------------------------------------------
// Deleting (FE-07). The backend has no delete endpoints: the DB lets users delete their own
// rows, and deletes everything that belongs to them (word lists, summaries, paragraphs for
// Q&A) with them: books_rag.sql, test BR18. Not cancellable: stopping can't undo it.
// ---------------------------------------------------------------------------

const rowCount = (rows: unknown) => (Array.isArray(rows) ? rows.length : undefined);

/** Deletes a book with all its pages. */
export async function deleteBook(bookId: string): Promise<ApiResult<true>> {
  const { signal } = new AbortController();
  const failed = currentStrings().books.deleteFailed;
  const result = await confirmDelete(
    () =>
      runDb(
        signal,
        async (abort) =>
          rowCount(
            USE_MOCK
              ? await mockDeleteBook(bookId, abort)
              : await dbQuery(
                  (await getSignedInClient()).from('books').delete().eq('id', bookId).select('id').abortSignal(abort),
                ),
          ),
        failed,
      ),
    () =>
      runDb(
        signal,
        async (abort) =>
          rowCount(
            USE_MOCK
              ? await mockCountBook(bookId, abort)
              : await dbQuery((await getSignedInClient()).from('books').select('id').eq('id', bookId).abortSignal(abort)),
          ),
        failed,
      ),
    failed,
  );
  if (result.ok) {
    cache.mutate<Book[]>(BOOKS_KEY, (books) => books.filter((book) => book.id !== bookId));
    cache.invalidate(PAGES_PREFIX, LEARNING_PREFIX);
    // Nothing about it may come back: no pending preparation or late answer. Its past questions
    // are deleted with it on the server.
    pageIndexer.dropBook(bookId);
    askStore.drop(bookId);
    refreshHistory(bookId);
    await forgetBook(bookId);
  }
  return result;
}

/**
 * Deletes a page: every version of it. Deleting only the newest one would bring the older
 * text back.
 */
export async function deletePage(bookId: string, pageNumber: number): Promise<ApiResult<true>> {
  const { signal } = new AbortController();
  const failed = currentStrings().books.deletePageFailed;
  const result = await confirmDelete(
    () =>
      runDb(
        signal,
        async (abort) =>
          rowCount(
            USE_MOCK
              ? await mockDeletePage(bookId, pageNumber, abort)
              : await dbQuery(
                  (await getSignedInClient())
                    .from('source_pages')
                    .delete()
                    .eq('book_id', bookId)
                    .eq('page_number', pageNumber)
                    .select('id')
                    .abortSignal(abort),
                ),
          ),
        failed,
      ),
    () =>
      runDb(
        signal,
        async (abort) =>
          rowCount(
            USE_MOCK
              ? await mockCountPage(bookId, pageNumber, abort)
              : await dbQuery(
                  (await getSignedInClient())
                    .from('source_pages')
                    .select('id')
                    .eq('book_id', bookId)
                    .eq('page_number', pageNumber)
                    .abortSignal(abort),
                ),
          ),
        failed,
      ),
    failed,
  );
  if (result.ok) {
    cache.mutate<BookPage[]>(pagesKey(bookId), (pages) => {
      pageIndexer.drop(pages.filter((page) => page.pageNumber === pageNumber).map((page) => page.pageId));
      return pages.filter((page) => page.pageNumber !== pageNumber);
    });
    cache.invalidate(PAGE_PREFIX, LEARNING_PREFIX);
    // An answer on screen that quotes the page goes, too.
    const asked = askStore.get(bookId);
    if (asked.step === 'answered' && quotesPage(asked.entry.answer, pageNumber)) askStore.stop(bookId);
    // Past questions that quote it stay on the server, without its paragraphs.
    refreshHistory(bookId);
  }
  return result;
}
