// Recommended words, today's reviews, and one word in the user's lists (FE-05), as in the
// backend's V2_API_HANDOFF.md. Screens must check LEARNING_READY (config.ts): with a real
// server it's off until EXPO_PUBLIC_LEARNING is on.

import { USE_MOCK } from '@/config';
import { currentStrings } from '@/strings';

import { getSignedInClient } from './auth';
import { dbQuery, runDb } from './db-call';
import { requestJson, type ApiResult } from './json-api';
import {
  toDueWords,
  toRecommendations,
  toWordEntries,
  type DueWord,
  type Recommendations,
  type WordEntry,
} from './learning-data';
import { mockWordRows } from './mock';
import { loadStudySettings } from './study-settings';
import { settingsQuery } from './study-settings-data';

const TIMEOUT_MS = 20_000;

// Cache keys. invalidate('learning:') drops them all, e.g. after a quiz was saved.
export const recommendationsKey = (bookId: string) => `learning:recommendations:${bookId}`;
export const DUE_KEY = 'learning:due';
export const wordKey = (wordId: string) => `learning:word:${wordId}`;

/** Words from one book's newest lists. Without a saved list there is nothing to ask for. */
export async function getRecommendations(bookId: string, signal: AbortSignal): Promise<ApiResult<Recommendations>> {
  const loaded = await loadStudySettings(bookId, signal);
  if (!loaded.ok) return loaded;
  const settings = loaded.data;
  if (!settings) return { ok: true, data: { words: [], isDefault: false, noList: true } };
  return requestJson({
    method: 'GET',
    path: `/api/v1/recommendations?${settingsQuery(bookId, settings)}`,
    parse: toRecommendations,
    signal,
    timeoutMs: TIMEOUT_MS,
  });
}

/** Words whose review time has come. */
export function getDueWords(signal: AbortSignal): Promise<ApiResult<DueWord[]>> {
  return requestJson({ method: 'GET', path: '/api/v1/reviews/due', parse: toDueWords, signal, timeoutMs: TIMEOUT_MS });
}

/** Where a word is in the user's saved lists, found by its ID (words.id). */
export function getWordEntries(wordId: string, signal: AbortSignal): Promise<ApiResult<WordEntry[]>> {
  return runDb(
    signal,
    async (abort) =>
      toWordEntries(
        USE_MOCK
          ? await mockWordRows(wordId, abort)
          : await dbQuery(
              (await getSignedInClient())
                .from('vocab_entries')
                .select(
                  'surface_form, context_meaning, example_sentence, words(lemma, reading), vocab_lists!inner(id, title, saved_at, page_id)',
                )
                .eq('word_id', wordId)
                .abortSignal(abort),
            ),
      ),
    currentStrings().study.wordFailed,
  );
}
