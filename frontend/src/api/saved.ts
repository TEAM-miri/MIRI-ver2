// "내 단어장": the user's saved word lists, read straight from Supabase with the user's own
// login (database/RPC.md "조회·삭제"). Row-level security returns only this user's rows.
// Like scan.ts, every function returns `{ ok, data }` or `{ ok: false, error }` and never throws.

import { USE_MOCK } from '@/config';
import { currentStrings } from '@/strings';

import { getSignedInClient } from './auth';
import { LEARNING_PREFIX } from './book-keys';
import { cache } from './cache';
import { dbQuery as query, runDb } from './db-call';
import { callJsonApi, type ApiResult } from './json-api';
import { forgetListLanguage, listLanguage as rememberedListLanguage } from './list-language';
import { mockDeleteSavedList, mockListSettings, mockSavedList, mockSavedLists } from './mock';
import type { Language, PageSummary } from './response-data';
import {
  toListLanguage,
  toPageLanguage,
  toPageText,
  toSavedEntries,
  toSavedListRows,
  toStoredSummary,
  toTextSummary,
  type SavedListDetail,
  type SavedListRow,
} from './saved-data';
export type { SavedListDetail, SavedListRow } from './saved-data';

// One Claude call on the server (45 seconds at most), plus sign-in.
const SUMMARY_TIMEOUT_MS = 200_000; // the backend checks it, up to 180 seconds

/**
 * Asks the backend to summarize a saved page that has no stored summary yet. With the
 * page_id the backend checks the page is the user's own and stores the result
 * (page_text_results), so the next reopen reads it from the DB without an AI call.
 * Needs the backend with page_id support (feat/backend-final, PR #7): older backends
 * answer 404 (no endpoint) or 422 (unknown field), shown as "can't make one right now".
 */
export async function requestPageSummary(
  pageId: string,
  page: { text: string; language: Language },
  // The summary's language: the user's meaning language.
  targetLanguage: Language,
  signal: AbortSignal,
): Promise<ApiResult<PageSummary>> {
  const result = await callJsonApi(
    '/api/v1/text/summary',
    // The text must be the page's stored text: the backend compares the two.
    { page_id: pageId, text: page.text, source_language: page.language, target_language: targetLanguage },
    toTextSummary,
    signal,
    SUMMARY_TIMEOUT_MS,
  );
  if (!result.ok && (result.error.kind === 'notFound' || result.error.kind === 'invalid')) {
    return { ok: false, error: { kind: result.error.kind, message: currentStrings().saved.summaryUnsupported } };
  }
  return result;
}

/** The saved lists, newest first. */
export function listSavedVocab(signal: AbortSignal): Promise<ApiResult<SavedListRow[]>> {
  return run(signal, async (abort) => {
    const raw = USE_MOCK
      ? await mockSavedLists(abort)
      : await query(
          (await getSignedInClient())
            .from('vocab_lists')
            .select('id, title, saved_at, page_id')
            .not('saved_at', 'is', null)
            .order('saved_at', { ascending: false })
            .abortSignal(abort),
        );
    return toSavedListRows(raw);
  });
}

/**
 * One saved list: its words, the page text, and the page's stored summary in the list's
 * language if that is known, otherwise the first one (see toStoredSummary).
 */
export function getSavedVocab(list: Pick<SavedListRow, 'id' | 'pageId'>, signal: AbortSignal): Promise<ApiResult<SavedListDetail>> {
  return run(signal, async (abort) => {
    let entries: unknown, textResults: unknown, page: unknown, settings: unknown;
    if (USE_MOCK) {
      const rows = await mockSavedList(list.id, abort);
      if (!rows) return undefined;
      ({ entries, textResults, page } = rows);
      settings = [mockListSettings(list.id)];
    } else {
      const db = await getSignedInClient();
      // Independent reads, sent together.
      [entries, textResults, page, settings] = await Promise.all([
        query(
          db.from('vocab_entries')
            .select('position, pos, source_offset, surface_form, context_meaning, example_sentence, in_source, words(lemma, reading)')
            .eq('list_id', list.id)
            .order('position')
            .abortSignal(abort),
        ),
        // Oldest first: the summary saved with the scan comes first (no AI call).
        query(
          db.from('page_text_results')
            .select('task, target_language, translation, summary, details, status, created_at')
            .eq('page_id', list.pageId)
            .order('created_at', { ascending: true })
            .abortSignal(abort),
        ),
        query(
          db.from('source_pages')
            .select('language, ocr_text, confirmed_text')
            .eq('id', list.pageId)
            .abortSignal(abort)
            .maybeSingle(),
        ),
        // Only for the language: the list opens without it, too.
        query(db.rpc('get_vocab_list_settings', { p_list_id: list.id }).abortSignal(abort)).catch(() => null),
      ]);
    }
    const vocabulary = toSavedEntries(entries);
    if (!vocabulary) return undefined;
    // Without an answer, what this phone remembers from saving it.
    const listLanguage = toListLanguage(settings) ?? (await rememberedListLanguage(list.id));
    const summary = toStoredSummary(textResults, listLanguage);
    const pageText = toPageText(page);
    const pageLanguage = toPageLanguage(page);
    return {
      vocabulary,
      ...(summary ? { summary } : {}),
      ...(pageText ? { pageText } : {}),
      ...(pageLanguage ? { pageLanguage } : {}),
      ...(listLanguage ? { listLanguage } : {}),
    };
  });
}

/**
 * Deletes one saved list; its words go with it (database/RPC.md "삭제"). The page and its
 * stored summary stay. Deleting a list that is already gone also counts as done.
 */
export function deleteSavedVocab(listId: string, signal: AbortSignal): Promise<ApiResult<true>> {
  return run(
    signal,
    async (abort) => {
      if (USE_MOCK) {
        await mockDeleteSavedList(listId, abort);
      } else {
        const db = await getSignedInClient();
        await query(db.from('vocab_lists').delete().eq('id', listId).abortSignal(abort));
      }
      cache.invalidate(LEARNING_PREFIX);
      await forgetListLanguage(listId);
      return true as const;
    },
    currentStrings().saved.deleteFailed,
  );
}

// Reads and deletes share the timeout and error handling in db-call.ts.
function run<T>(
  signal: AbortSignal,
  read: (abort: AbortSignal) => Promise<T | undefined>,
  failedMessage: string = currentStrings().saved.loadFailed,
): Promise<ApiResult<T>> {
  return runDb(signal, read, failedMessage);
}
