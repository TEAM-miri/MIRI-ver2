// Fake books and pages (FE-02): POST /api/v1/books, GET and POST /api/v1/books/{id}/pages,
// the Supabase `books` table, and the page a scan stores in a book. Uses the backend's
// response format and messages (book_routes.py, db_service.py). In memory until reload.

import { chunks, indexText } from './chunks';
import { errorBody, fakeId, networkError, ok, scenarioGroup, wait, type MockRoute, type RawResponse } from './core';
import { lists as storedLists, pages as storedPages, savedLists, seedSettings } from './db';
import { englishPage, japanesePage, type RawPage } from './pages-data';

export type MockBooksScenario =
  | 'books-ok'
  | 'books-slow'
  | 'books-empty'
  | 'books-list-fail'
  | 'books-create-fail'
  | 'books-create-lost'
  | 'books-pages-fail'
  | 'books-text-fail'
  | 'books-gone'
  | 'books-delete-fail'
  | 'books-delete-refused'
  | 'books-delete-lost'
  | 'books-page-fail'
  | 'books-page-gone'
  | 'books-chunks-fail'
  | 'books-expired';

let createLost = false;

export const books = scenarioGroup<MockBooksScenario>(
  'books',
  'MOCK · 책과 쪽',
  [
    { id: 'books-ok', label: '성공' },
    { id: 'books-slow', label: '느림' },
    // Only books made in this session.
    { id: 'books-empty', label: '책 없음' },
    { id: 'books-list-fail', label: '목록 실패' },
    { id: 'books-create-fail', label: '만들기 실패' },
    // The server makes the book, but the first answer never arrives.
    { id: 'books-create-lost', label: '만들기 응답 유실' },
    { id: 'books-pages-fail', label: '쪽 목록 실패' },
    { id: 'books-text-fail', label: '본문 저장 실패' },
    // Deleted on another device after it was listed.
    { id: 'books-gone', label: '삭제된 책' },
    { id: 'books-delete-fail', label: '삭제 실패' },
    // The DB answers "success" but deletes nothing (e.g. no permission).
    { id: 'books-delete-refused', label: '삭제 0건' },
    // Deleted, but the answer never arrives.
    { id: 'books-delete-lost', label: '삭제 응답 유실' },
    { id: 'books-page-fail', label: '쪽 열기 실패' },
    { id: 'books-page-gone', label: '삭제된 쪽' },
    { id: 'books-chunks-fail', label: '문단 실패' },
    { id: 'books-expired', label: '세션 만료' },
  ],
  () => {
    createLost = false;
  },
);

type PageVersion = { pageId: string; version: number; text: string; language: string };
type StoredBook = { id: string; title: string; seeded: boolean; pages: Map<number, PageVersion[]> };

const stored: StoredBook[] = []; // newest first

let seeded = false;
function seedBooks() {
  if (seeded) return;
  seeded = true;
  const add = (title: string, page: RawPage, numbers: number[]) => {
    const book: StoredBook = { id: fakeId(), title, seeded: true, pages: new Map() };
    stored.push(book);
    for (const number of numbers) {
      const { page_id } = register(book, number, page.language, `${page.extracted_text}\n(${number})`);
      // Page 2 isn't prepared for questions yet.
      if (number !== 2) indexText(page_id, book.pages.get(number)?.[0].text ?? '');
    }
  };
  add('등대지기', englishPage, [1, 2]);
  add('彼女の扉', japanesePage, [12]);
}

// register_book_page: the same text as the latest version is not stored again.
function register(book: StoredBook, pageNumber: number, language: string, text: string) {
  const versions = book.pages.get(pageNumber) ?? [];
  const latest = versions.at(-1);
  if (latest && latest.text === text.trim()) return { page_id: latest.pageId, version: latest.version, is_new: false };
  const version: PageVersion = { pageId: fakeId(), version: (latest?.version ?? 0) + 1, text: text.trim(), language };
  book.pages.set(pageNumber, [...versions, version]);
  // Word lists and summaries are stored on the page (db.ts, summary.ts).
  storedPages.set(version.pageId, { language, ocrText: text, confirmedText: text.trim(), textResults: [] });
  return { page_id: version.pageId, version: version.version, is_new: true };
}

const notFound: RawResponse = { status: 404, bodyText: errorBody('요청한 데이터를 찾을 수 없습니다.') };
const expired: RawResponse = { status: 401, bodyText: errorBody('로그인이 필요하거나 토큰이 만료되었습니다.') };
const dbDown: RawResponse = { status: 503, bodyText: errorBody('DB 응답 시간이 초과되었거나 연결에 실패했습니다.') };

function findBook(id: string): StoredBook | undefined {
  seedBooks();
  return books.get() === 'books-gone' ? undefined : stored.find((book) => book.id === id);
}

/** What /scan does with book_id and page_number. undefined = the book doesn't exist. */
export function registerScan(bookId: string, pageNumber: number, page: RawPage) {
  const book = findBook(bookId);
  if (!book) return undefined;
  return {
    book_id: bookId,
    page_number: pageNumber,
    content_hash: '0'.repeat(64),
    ...register(book, pageNumber, page.language, page.extracted_text),
  };
}

/** The stored version with this page ID, for the re-analysis mock (scan.ts). */
export function findVersion(bookId: string, pageId: string): (PageVersion & { pageNumber: number }) | undefined {
  for (const [pageNumber, versions] of findBook(bookId)?.pages ?? []) {
    const version = versions.find((item) => item.pageId === pageId);
    if (version) return { ...version, pageNumber };
  }
  return undefined;
}

/** The newest version of every page, for the question mock (qa.ts). */
export function latestPages(bookId: string): (PageVersion & { pageNumber: number })[] | undefined {
  const book = findBook(bookId);
  return book && [...book.pages.entries()]
    .sort(([a], [b]) => a - b)
    .map(([pageNumber, versions]) => ({ ...versions[versions.length - 1], pageNumber }));
}

/** Rows of page_chunks for one page (pages.ts). */
export async function mockChunkRows(pageId: string, signal: AbortSignal): Promise<unknown> {
  await wait(books.get() === 'books-slow' ? 3000 : 300, signal);
  if (books.get() === 'books-chunks-fail') throw new Error('MOCK_DB_UNAVAILABLE');
  return chunks.get(pageId) ?? [];
}

/**
 * How the newest saved list of a book's current pages was made (get_vocab_list_settings), or
 * null. The example books count as having one.
 */
export async function mockBookListSettings(bookId: string, signal: AbortSignal): Promise<unknown> {
  await wait(200, signal);
  if (books.get() === 'books-expired') throw new Error('AUTH_FAILED');
  const pageIds = new Set(latestPages(bookId)?.map((page) => page.pageId));
  const newest = savedLists()
    .map(([, list]) => list)
    .filter((list) => pageIds.has(list.pageId))
    .sort((a, b) => (b.savedAt ?? '').localeCompare(a.savedAt ?? ''))[0];
  return newest?.settings ?? (findBook(bookId)?.seeded ? seedSettings : null);
}

/** Rows of the Supabase `books` table. */
export async function mockBookRows(signal: AbortSignal): Promise<unknown> {
  await wait(books.get() === 'books-slow' ? 3000 : 400, signal);
  seedBooks();
  if (books.get() === 'books-list-fail') throw new Error('MOCK_DB_UNAVAILABLE');
  if (books.get() === 'books-expired') throw new Error('AUTH_FAILED');
  return stored
    .filter((book) => books.get() !== 'books-empty' || !book.seeded)
    .map(({ id, title }) => ({ id, title }));
}

/** Rows of source_pages and books for one page (pages.ts). */
export async function mockPageRows(
  pageId: string,
  signal: AbortSignal,
): Promise<{ page: unknown; latest: unknown; book: unknown }> {
  await wait(books.get() === 'books-slow' ? 3000 : 400, signal);
  seedBooks();
  if (books.get() === 'books-page-fail') throw new Error('MOCK_DB_UNAVAILABLE');
  if (books.get() === 'books-expired') throw new Error('AUTH_FAILED');
  const none = { page: null, latest: null, book: null };
  if (books.get() === 'books-page-gone') return none;
  for (const book of stored) {
    for (const [pageNumber, versions] of book.pages) {
      const version = versions.find((item) => item.pageId === pageId);
      if (!version) continue;
      return {
        page: { id: pageId, book_id: book.id, page_number: pageNumber, confirmed_text: version.text },
        latest: [{ id: versions[versions.length - 1].pageId }],
        book: { title: book.title },
      };
    }
  }
  const old = storedPages.get(pageId); // a page without a book
  return old ? { ...none, page: { id: pageId, book_id: null, page_number: null, confirmed_text: old.confirmedText } } : none;
}

// Everything stored with a page goes with it, like the DB's cascade: word lists, summaries.
function dropVersions(versions: PageVersion[]) {
  for (const { pageId } of versions) {
    storedPages.delete(pageId);
    chunks.delete(pageId);
    for (const [listId, list] of storedLists) if (list.pageId === pageId) storedLists.delete(listId);
  }
}

// Deletes like Supabase's delete().select('id'): answers with the rows that were deleted.
async function mockDelete(signal: AbortSignal, remove: () => { id: string }[]): Promise<unknown> {
  await wait(books.get() === 'books-slow' ? 3000 : 700, signal);
  if (books.get() === 'books-expired') throw new Error('AUTH_FAILED');
  if (books.get() === 'books-delete-fail') throw new Error('MOCK_DB_UNAVAILABLE');
  if (books.get() === 'books-delete-refused') return [];
  const rows = remove();
  if (books.get() === 'books-delete-lost') throw networkError();
  return rows;
}

export function mockDeleteBook(bookId: string, signal: AbortSignal): Promise<unknown> {
  return mockDelete(signal, () => {
    const index = stored.findIndex((book) => book.id === bookId);
    if (index === -1) return [];
    const [book] = stored.splice(index, 1);
    for (const versions of book.pages.values()) dropVersions(versions);
    console.info(`[mock] book deleted: ${book.title}`);
    return [{ id: bookId }];
  });
}

export function mockDeletePage(bookId: string, pageNumber: number, signal: AbortSignal): Promise<unknown> {
  return mockDelete(signal, () => {
    const book = stored.find((item) => item.id === bookId);
    const versions = book?.pages.get(pageNumber) ?? [];
    dropVersions(versions);
    book?.pages.delete(pageNumber);
    console.info(`[mock] page deleted: ${pageNumber}`);
    return versions.map((version) => ({ id: version.pageId }));
  });
}

export async function mockCountBook(bookId: string, signal: AbortSignal): Promise<unknown> {
  await wait(300, signal);
  return stored.filter((book) => book.id === bookId).map(({ id }) => ({ id }));
}

export async function mockCountPage(bookId: string, pageNumber: number, signal: AbortSignal): Promise<unknown> {
  await wait(300, signal);
  return stored.find((book) => book.id === bookId)?.pages.get(pageNumber)?.map((version) => ({ id: version.pageId })) ?? [];
}

const delay = (signal: AbortSignal) => wait(books.get() === 'books-slow' ? 3000 : 500, signal);

export const bookRoutes: MockRoute[] = [
  {
    method: 'POST',
    pattern: /^\/api\/v1\/books$/,
    handle: async ({ body, signal }) => {
      await delay(signal);
      seedBooks();
      if (books.get() === 'books-expired') return expired;
      if (books.get() === 'books-create-fail') return dbDown;
      const book: StoredBook = { id: fakeId(), title: String(body.title), seeded: false, pages: new Map() };
      stored.unshift(book);
      console.info(`[mock] book created: ${book.title}`);
      if (books.get() === 'books-create-lost' && !createLost) {
        createLost = true;
        throw networkError();
      }
      return ok({ book_id: book.id });
    },
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/books\/([^/]+)\/pages$/,
    handle: async ({ match, signal }) => {
      await delay(signal);
      seedBooks();
      if (books.get() === 'books-expired') return expired;
      if (books.get() === 'books-pages-fail') return dbDown;
      // 'books-gone': the book disappears after its pages were listed, so this still answers.
      const book = stored.find((item) => item.id === match[1]);
      if (!book) return notFound;
      return ok(
        [...book.pages.entries()]
          .sort(([a], [b]) => a - b)
          .map(([page_number, versions]) => {
            const { pageId, version, language } = versions[versions.length - 1];
            const count = chunks.get(pageId)?.length ?? 0;
            return { page_id: pageId, page_number, version, language, paragraph_count: count, indexed: count > 0 };
          }),
      );
    },
  },
  {
    method: 'POST',
    pattern: /^\/api\/v1\/books\/([^/]+)\/pages$/,
    handle: async ({ match, body, signal }) => {
      await delay(signal);
      if (books.get() === 'books-expired') return expired;
      if (books.get() === 'books-text-fail') return dbDown;
      const book = findBook(match[1]);
      if (!book) return notFound;
      const text = String(body.confirmed_text ?? body.ocr_text);
      const result = register(book, Number(body.page_number), String(body.language), text);
      return ok({ ...result, content_hash: '0'.repeat(64) });
    },
  },
];
