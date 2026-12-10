// How a book's newest saved list was made, read from the server. The quiz and the
// recommendations ask for exactly these values. Returns `{ ok, data }` or `{ ok: false, error }`
// and never throws.

import { USE_MOCK } from '@/config';
import { currentStrings } from '@/strings';

import { getSignedInClient } from './auth';
import { dbQuery, runDb } from './db-call';
import type { ApiResult } from './envelope';
import { mockBookListSettings } from './mock';
import { newestListId, toStudySettings, type StudySettings } from './study-settings-data';

// The server only looks at this many of a book's newest lists, too.
const NEWEST_LISTS = 20;

/** null = no list was saved from the book's current pages. */
export function loadStudySettings(bookId: string, signal: AbortSignal): Promise<ApiResult<StudySettings | null>> {
  return runDb(
    signal,
    async (abort) => {
      if (USE_MOCK) {
        const row = await mockBookListSettings(bookId, abort);
        return row === null ? null : toStudySettings(row);
      }
      const db = await getSignedInClient();
      const [pages, lists] = await Promise.all([
        dbQuery(db.rpc('get_book_pages', { p_book_id: bookId }).abortSignal(abort)),
        dbQuery(
          db
            .from('vocab_lists')
            .select('id, page_id, source_pages!inner(book_id)')
            .eq('source_pages.book_id', bookId)
            .not('saved_at', 'is', null)
            .order('saved_at', { ascending: false })
            .order('id')
            .limit(NEWEST_LISTS)
            .abortSignal(abort),
        ),
      ]);
      const listId = newestListId(pages, lists);
      if (listId === null || listId === undefined) return listId;
      const rows = await dbQuery(db.rpc('get_vocab_list_settings', { p_list_id: listId }).abortSignal(abort));
      return Array.isArray(rows) && rows.length === 1 ? toStudySettings(rows[0]) : undefined;
    },
    currentStrings().saved.loadFailed,
  );
}
