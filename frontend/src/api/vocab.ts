// Saving and loading vocabulary lists through the backend's DB API (database/RPC.md).
// Like scan.ts, every function returns `{ ok, data }` or `{ ok: false, error }` and never throws.

import { USE_MOCK } from '@/config';
import { currentStrings } from '@/strings';

import { LEARNING_PREFIX } from './book-keys';
import { cache } from './cache';
import { apiFailure } from './envelope';
import { callJsonApi, type ApiResult } from './json-api';
import { rememberListLanguage } from './list-language';
import { toListId, toPageId, toSavedList, toSavedTitle, type SaveRequest, type SavedList } from './vocab-data';
export type { SavedList } from './vocab-data';

// The backend gives each DB request 12 seconds; leave room for sign-in on top.
const TIMEOUT_MS = 20_000;
// Before it stores a list, the backend has the AI check every meaning (up to 130 seconds).
const LIST_TIMEOUT_MS = USE_MOCK ? 20_000 : 140_000;

// Saving takes three requests. If one fails, the IDs from the steps that worked are kept
// here, so "retry" continues from the failed step instead of creating a second page or list.
export type SaveProgress = { pageId?: string; listId?: string };

/**
 * Creates the page and the list, then marks the list as saved. Returns the list's title.
 */
export async function saveVocabulary(
  request: SaveRequest,
  progress: SaveProgress,
  signal: AbortSignal,
): Promise<ApiResult<{ listId: string; title: string }>> {
  if (!progress.pageId) {
    // The backend may check the scan's summary again before storing it (up to 180 seconds).
    const pageTimeout = request.page.scan_summary && !USE_MOCK ? 200_000 : TIMEOUT_MS;
    let page = await callJsonApi('/api/v1/pages', request.page, toPageId, signal, pageTimeout);
    // The summary must never stop the words from being saved. If the server won't store it
    // (422) or already has a different one for this page (409, that one is kept and shown),
    // save the page again without it.
    if (!page.ok && request.page.scan_summary && (page.error.kind === 'invalid' || page.error.kind === 'conflict')) {
      const { language, ocr_text, confirmed_text } = request.page;
      page = await callJsonApi('/api/v1/pages', { language, ocr_text, confirmed_text }, toPageId, signal, TIMEOUT_MS);
    }
    if (!page.ok) return page;
    progress.pageId = page.data;
  }
  if (!progress.listId) {
    const list = await callJsonApi(`/api/v1/pages/${progress.pageId}/vocabulary`, request.list, toListId, signal, LIST_TIMEOUT_MS);
    if (!list.ok) {
      // Sending the same words again can't help.
      return list.error.kind === 'invalid' ? apiFailure('invalid', currentStrings().results.saveRejected) : list;
    }
    progress.listId = list.data;
  }
  // Saving again is safe: the backend keeps the first saved_at.
  const saved = await callJsonApi(`/api/v1/vocabulary/${progress.listId}/save`, {}, toSavedTitle, signal, TIMEOUT_MS);
  if (!saved.ok) return saved;
  cache.invalidate(LEARNING_PREFIX);
  // So the reopened list shows the summary in its own language (list-language.ts).
  await rememberListLanguage(progress.listId, request.list.meaning_language);
  return { ok: true, data: { listId: progress.listId, title: saved.data } };
}

/** Loads one saved list, words in their original order. */
export function getVocabulary(listId: string, signal: AbortSignal): Promise<ApiResult<SavedList>> {
  return callJsonApi(`/api/v1/vocabulary/${encodeURIComponent(listId)}`, null, toSavedList, signal, TIMEOUT_MS);
}
