// One stored page, read from Supabase with the user's own login (row-level security returns
// only their pages). Needs the books migration (book_id, page_number, version columns), so
// screens only use it when API_V1 is on.

import { USE_MOCK } from '@/config';
import { currentStrings } from '@/strings';

import { getSignedInClient } from './auth';
import { dbQuery, runDb } from './db-call';
import { apiFailure, type ApiResult } from './envelope';
import { mockChunkRows, mockPageRows } from './mock';
import { toChunks, toSourcePage, type Chunk, type SourcePage } from './page-text';
export type { SourcePage } from './page-text';

/** The page with this ID: exactly the version the words or the answer were made from. */
export async function getPage(pageId: string, signal: AbortSignal): Promise<ApiResult<SourcePage>> {
  const result = await runDb<SourcePage | null>(
    signal,
    async (abort) => {
      const rows = USE_MOCK ? await mockPageRows(pageId, abort) : await readRows(pageId, abort);
      return rows.page === null ? null : toSourcePage(rows.page, rows.latest, rows.book);
    },
    currentStrings().page.loadFailed,
  );
  if (!result.ok) return result;
  if (result.data === null) return apiFailure('notFound', currentStrings().errors.codes.PAGE_NOT_FOUND);
  return { ok: true, data: result.data };
}

async function readRows(pageId: string, abort: AbortSignal): Promise<{ page: unknown; latest: unknown; book: unknown }> {
  const db = await getSignedInClient();
  const page = (await dbQuery(
    db
      .from('source_pages')
      .select('id, book_id, page_number, confirmed_text')
      .eq('id', pageId)
      .abortSignal(abort)
      .maybeSingle(),
  )) as { book_id?: unknown; page_number?: unknown } | null;
  if (!page || typeof page.book_id !== 'string') return { page, latest: null, book: null };
  const [latest, book] = await Promise.all([
    dbQuery(
      db
        .from('source_pages')
        .select('id')
        .eq('book_id', page.book_id)
        .eq('page_number', page.page_number)
        .order('version', { ascending: false })
        .limit(1)
        .abortSignal(abort),
    ),
    dbQuery(db.from('books').select('title').eq('id', page.book_id).abortSignal(abort).maybeSingle()),
  ]);
  return { page, latest, book };
}

/** The page's paragraphs prepared for questions, in order (page_chunks). */
export function getParagraphs(pageId: string, signal: AbortSignal): Promise<ApiResult<Chunk[]>> {
  return runDb(
    signal,
    async (abort) =>
      toChunks(
        USE_MOCK
          ? await mockChunkRows(pageId, abort)
          : await dbQuery(
              (await getSignedInClient())
                .from('page_chunks')
                .select('id, chunk_index, content, embed_model')
                .eq('page_id', pageId)
                .order('chunk_index')
                .abortSignal(abort),
            ),
      ),
    currentStrings().page.loadFailed,
  );
}
