// Converts between app data and the backend's DB API (database/RPC.md).
// No Expo dependencies, so Node tests can run it.

import type { Level } from '../constants';
import { toPosAndOffset, type Language, type ScanData, type ScanSummaryBody, type VocabItem } from './response-data.ts';

// Request bodies, with the backend's field names.
export type PageBody = { language: Language; ocr_text: string; confirmed_text: string; scan_summary?: ScanSummaryBody };
export type EntryBody = {
  lemma: string;
  reading: string | null;
  surface_form: string;
  context_meaning: string;
  example_sentence: string;
  pos?: string;
  source_offset?: number; // in characters (code points), like the server counts them
};
export type ListBody = {
  llm_model: string;
  prompt_version: string;
  meaning_language: Language;
  level: Level;
  requested_count: number;
  entries: EntryBody[];
};

// Everything needed to save one scan.
export type SaveRequest = { page: PageBody; list: ListBody };

// What the app shows for a saved list.
export type SavedList = { id: string; title: string; savedAt: string | null; vocabulary: VocabItem[] };

/**
 * Builds the save request, or returns undefined when the scan result is missing
 * fields the DB needs (the current /scan response doesn't send them yet).
 * Nothing is guessed: `word` is never copied into `lemma`.
 */
export function toSaveRequest(
  scan: ScanData,
  level: Level,
  wordCount: number,
  confirmedText: string,
): SaveRequest | undefined {
  const { language, llmModel, promptVersion } = scan;
  if (!language || !llmModel || !promptVersion || confirmedText.trim() === '') return undefined;

  const entries: EntryBody[] = [];
  for (const item of scan.vocabulary) {
    if (!item.lemma || !item.surfaceForm) return undefined;
    entries.push({
      lemma: item.lemma,
      reading: item.reading ?? null,
      surface_form: item.surfaceForm,
      context_meaning: item.meaning,
      example_sentence: item.example,
      ...(item.pos ? { pos: item.pos } : {}),
      ...(item.sourceOffset !== undefined ? { source_offset: item.sourceOffset } : {}),
    });
  }
  if (entries.length === 0) return undefined;

  return {
    page: {
      language,
      ocr_text: scan.extractedText,
      confirmed_text: confirmedText,
      // The scan's summary is stored with the page, so the reopened list shows the same one.
      // It was made from the OCR text, so it's only sent when that text was kept as is.
      ...(scan.scanSummary && confirmedText === scan.extractedText ? { scan_summary: scan.scanSummary } : {}),
    },
    list: {
      llm_model: llmModel,
      prompt_version: promptVersion,
      meaning_language: scan.meaningLanguage ?? 'ko', // the DB's default, too
      level,
      requested_count: wordCount,
      entries,
    },
  };
}

// ---------------------------------------------------------------------------
// Response checks. Each returns undefined if the body isn't shaped as expected.
// ---------------------------------------------------------------------------

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

// All DB API responses look like { "status": "success", "data": ... }.
function successData(body: unknown): Record<string, unknown> | undefined {
  if (!isObject(body) || body.status !== 'success' || !isObject(body.data)) return undefined;
  return body.data;
}

// POST /api/v1/pages
export function toPageId(body: unknown): string | undefined {
  const data = successData(body);
  return data && isNonEmptyString(data.page_id) ? data.page_id : undefined;
}

// POST /api/v1/pages/{page_id}/vocabulary
export function toListId(body: unknown): string | undefined {
  const data = successData(body);
  return data && isNonEmptyString(data.list_id) ? data.list_id : undefined;
}

// POST /api/v1/vocabulary/{list_id}/save
export function toSavedTitle(body: unknown): string | undefined {
  const data = successData(body);
  return data && isNonEmptyString(data.title) && isNonEmptyString(data.saved_at) ? data.title : undefined;
}

// GET /api/v1/vocabulary/{list_id}
export function toSavedList(body: unknown): SavedList | undefined {
  const data = successData(body);
  if (!data || !isNonEmptyString(data.id) || !isNonEmptyString(data.title) || !Array.isArray(data.vocab_entries)) {
    return undefined;
  }

  const vocabulary: VocabItem[] = [];
  for (const raw of data.vocab_entries) {
    if (
      !isObject(raw) ||
      !isObject(raw.words) ||
      !isNonEmptyString(raw.words.lemma) ||
      !isNonEmptyString(raw.surface_form) ||
      !isNonEmptyString(raw.context_meaning) ||
      !isNonEmptyString(raw.example_sentence)
    ) {
      return undefined;
    }
    vocabulary.push({
      word: raw.words.lemma,
      reading: isNonEmptyString(raw.words.reading) ? raw.words.reading : undefined,
      meaning: raw.context_meaning,
      example: raw.example_sentence,
      lemma: raw.words.lemma,
      surfaceForm: raw.surface_form,
      ...toPosAndOffset(raw),
    });
  }

  return {
    id: data.id,
    title: data.title,
    savedAt: isNonEmptyString(data.saved_at) ? data.saved_at : null,
    vocabulary,
  };
}
