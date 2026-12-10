// How a saved list was made (AI model, level and so on). The quiz and the recommendations ask for
// exactly these values (V2_API_HANDOFF.md). No Expo dependencies: Node tests run it.

import { isObject } from './envelope.ts';
import type { Language } from './response-data';

export type StudySettings = {
  meaningLanguage: Language;
  level: 'beginner' | 'intermediate' | 'advanced';
  llmModel: string;
  promptVersion: string;
  requestedCount: number;
};
/** A row of get_vocab_list_settings. */
export function toStudySettings(raw: unknown): StudySettings | undefined {
  if (!isObject(raw)) return undefined;
  const { meaning_language, level, llm_model, prompt_version, requested_count } = raw;
  if (meaning_language !== 'ko' && meaning_language !== 'en' && meaning_language !== 'ja') return undefined;
  if (level !== 'beginner' && level !== 'intermediate' && level !== 'advanced') return undefined;
  if (typeof llm_model !== 'string' || llm_model === '' || typeof prompt_version !== 'string' || prompt_version === '') return undefined;
  if (typeof requested_count !== 'number' || !Number.isInteger(requested_count) || requested_count < 1) return undefined;
  return {
    meaningLanguage: meaning_language,
    level,
    llmModel: llm_model,
    promptVersion: prompt_version,
    requestedCount: requested_count,
  };
}

/**
 * The newest list made from a page's current text: older text isn't studied any more.
 * @param pages  rows of get_book_pages (page_id)
 * @param lists  vocab_lists rows, newest first (id, page_id)
 * @returns null when there is none, undefined when the rows aren't shaped as expected
 */
export function newestListId(pages: unknown, lists: unknown): string | null | undefined {
  if (!Array.isArray(pages) || !Array.isArray(lists)) return undefined;
  const current = new Set(pages.map((page: unknown) => (isObject(page) ? page.page_id : undefined)));
  for (const list of lists as unknown[]) {
    if (!isObject(list) || typeof list.id !== 'string' || typeof list.page_id !== 'string') return undefined;
    if (current.has(list.page_id)) return list.id;
  }
  return null;
}

/** The settings as the API's fields. */
export function settingsFields(bookId: string, settings: StudySettings) {
  return {
    book_id: bookId,
    meaning_language: settings.meaningLanguage,
    level: settings.level,
    llm_model: settings.llmModel,
    prompt_version: settings.promptVersion,
    requested_count: settings.requestedCount,
  };
}

/** The settings as a query string, for GET. */
export function settingsQuery(bookId: string, settings: StudySettings): string {
  return Object.entries(settingsFields(bookId, settings))
    .map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`)
    .join('&');
}
