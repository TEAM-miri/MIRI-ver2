// Books and their pages (FE-02): response checks and input rules.
// Follows backend/book_routes.py and database migration 20261122124029_books_rag.sql.
// No Expo dependencies, so Node tests can run it.

import { isObject } from './envelope.ts';

// The limits the backend and the DB enforce.
export const MAX_TITLE_LENGTH = 200;
export const MAX_PAGE_NUMBER = 100_000;
export const MAX_TEXT_LENGTH = 15_000;

export type Book = { id: string; title: string };

/** One page of a book, latest version only. `indexed`: ready for Q&A. */
export type BookPage = { pageId: string; pageNumber: number; version: number; indexed: boolean };

/** What the server stored for a page. `isNew` false = the same text was already there. */
export type RegisteredPage = { pageId: string; version: number; isNew: boolean };

// ---------------------------------------------------------------------------
// Input rules
// ---------------------------------------------------------------------------

/** The title to send, or undefined when it can't be saved. */
export function cleanTitle(input: string): string | undefined {
  const title = input.trim();
  return title !== '' && [...title].length <= MAX_TITLE_LENGTH ? title : undefined;
}

/** A typed page number, or undefined when it isn't one. Accepts full-width digits (１２). */
export function parsePageNumber(input: string): number | undefined {
  const digits = input.normalize('NFKC').trim();
  if (!/^\d{1,6}$/.test(digits)) return undefined;
  const page = Number(digits);
  return page >= 1 && page <= MAX_PAGE_NUMBER ? page : undefined;
}

/** The page number offered for the next photo: one after the book's last page. */
export function nextPageNumber(pages: readonly BookPage[]): number {
  const last = pages.reduce((max, page) => Math.max(max, page.pageNumber), 0);
  return Math.min(last + 1, MAX_PAGE_NUMBER);
}

export type TextProblem = 'empty' | 'tooLong';

/** Why an edited page text can't be saved, or undefined when it can. */
export function textProblem(input: string): TextProblem | undefined {
  const length = [...input.trim()].length;
  if (length === 0) return 'empty';
  return length > MAX_TEXT_LENGTH ? 'tooLong' : undefined;
}

/**
 * A book that wasn't in `known` and has this title: the one a lost "create" answer made.
 * POST /api/v1/books takes no request ID, so this is how a retry avoids a second copy.
 */
export function findCreatedBook(books: readonly Book[], known: readonly Book[], title: string): Book | undefined {
  return books.find((book) => book.title === title && !known.some((old) => old.id === book.id));
}

// ---------------------------------------------------------------------------
// Response checks. Each returns undefined if the data isn't shaped as expected.
// ---------------------------------------------------------------------------

function isId(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

/** Rows of the Supabase `books` table. */
export function toBooks(rows: unknown): Book[] | undefined {
  if (!Array.isArray(rows)) return undefined;
  const books: Book[] = [];
  for (const row of rows) {
    if (!isObject(row) || !isId(row.id) || !isId(row.title)) return undefined;
    books.push({ id: row.id, title: row.title });
  }
  return books;
}

/** POST /api/v1/books */
export function toBookId(data: unknown): string | undefined {
  return isObject(data) && isId(data.book_id) ? data.book_id : undefined;
}

/** GET /api/v1/books/{book_id}/pages */
export function toBookPages(data: unknown): BookPage[] | undefined {
  if (!Array.isArray(data)) return undefined;
  const pages: BookPage[] = [];
  for (const row of data) {
    if (!isObject(row) || !isId(row.page_id) || !isCount(row.page_number) || !isCount(row.version)) return undefined;
    pages.push({ pageId: row.page_id, pageNumber: row.page_number, version: row.version, indexed: row.indexed === true });
  }
  return pages;
}

/** POST /api/v1/books/{book_id}/pages */
export function toRegisteredPage(data: unknown): RegisteredPage | undefined {
  if (!isObject(data) || !isId(data.page_id) || !isCount(data.version) || typeof data.is_new !== 'boolean') return undefined;
  return { pageId: data.page_id, version: data.version, isNew: data.is_new };
}
