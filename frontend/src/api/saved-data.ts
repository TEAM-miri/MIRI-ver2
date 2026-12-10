// Saved word lists, read straight from Supabase tables (database/RPC.md "조회·삭제").
// Checks the rows and converts them to app types. No Expo dependencies, so Node tests can run it.

import { isLanguage, toPosAndOffset, type Language, type PageSummary, type VocabItem } from './response-data.ts';

// One row of "내 단어장".
export type SavedListRow = { id: string; title: string; savedAt: string; pageId: string };

// A reopened list: its words, the stored summary and the page text.
export type SavedListDetail = {
  vocabulary: VocabItem[];
  // undefined = no summary was stored for this page.
  summary?: PageSummary;
  // undefined = the page text couldn't be read.
  pageText?: string;
  // The page's language; with pageText it lets the app ask for a summary later.
  pageLanguage?: Language;
  // The list's meaning language, if it's known.
  listLanguage?: Language;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

// vocab_lists: id, title, saved_at, page_id (only saved lists are asked for).
export function toSavedListRows(rows: unknown): SavedListRow[] | undefined {
  if (!Array.isArray(rows)) return undefined;
  const lists: SavedListRow[] = [];
  for (const row of rows) {
    if (!isObject(row) || !isNonEmptyString(row.id) || !isNonEmptyString(row.title) ||
        !isNonEmptyString(row.saved_at) || !isNonEmptyString(row.page_id)) return undefined;
    lists.push({ id: row.id, title: row.title, savedAt: row.saved_at, pageId: row.page_id });
  }
  return lists;
}

// vocab_entries with words(lemma, reading), in position order.
export function toSavedEntries(rows: unknown): VocabItem[] | undefined {
  if (!Array.isArray(rows)) return undefined;
  const items: VocabItem[] = [];
  for (const row of rows) {
    if (!isObject(row) || !isObject(row.words) || !isNonEmptyString(row.words.lemma) ||
        !isNonEmptyString(row.surface_form) || !isNonEmptyString(row.context_meaning) ||
        !isNonEmptyString(row.example_sentence)) return undefined;
    items.push({
      word: row.words.lemma,
      meaning: row.context_meaning,
      example: row.example_sentence,
      reading: isNonEmptyString(row.words.reading) ? row.words.reading : undefined,
      lemma: row.words.lemma,
      surfaceForm: row.surface_form,
      ...toPosAndOffset(row),
    });
  }
  return items;
}

/** The meaning language of a list, from its get_vocab_list_settings row; undefined = not known. */
export function toListLanguage(rows: unknown): Language | undefined {
  const row: unknown = Array.isArray(rows) ? rows[0] : undefined;
  return isObject(row) && isLanguage(row.meaning_language) ? row.meaning_language : undefined;
}

// The page's warnings. Results saved from a scan (reading_pipeline) keep them in
// details.summary_warnings; results from text_tools keep them in details.warnings.
function warningsOf(details: Record<string, unknown>): string[] {
  const all = [details.warnings, details.summary_warnings].flatMap((list) => (Array.isArray(list) ? list : []));
  return [...new Set(all.filter(isNonEmptyString))];
}

/**
 * page_text_results rows for one page, oldest first. Uses the oldest row that holds a
 * summary (task "summarize" or "both"), so the summary matches the word meanings whatever
 * the app language is now:
 * - with `language` (the list's meaning language, remembered at save time): only a summary
 *   in that language. A page saved more than once can have summaries in several languages.
 * - without it (a list saved before that was remembered): the first one, normally the one
 *   saved with the scan.
 * Returns undefined when none matches, and the stored status as is: the DB only keeps "ok"
 * and "needs_review".
 */
export function toStoredSummary(rows: unknown, language?: Language): PageSummary | undefined {
  if (!Array.isArray(rows)) return undefined;
  for (const row of rows) {
    if (!isObject(row) || (row.task !== 'summarize' && row.task !== 'both')) continue;
    if (language && row.target_language !== language) continue;
    if (row.status !== 'ok' && row.status !== 'needs_review') continue;
    const details = isObject(row.details) ? row.details : {};
    // Prefer the separate points; fall back to the summary text, one point per line.
    const points = Array.isArray(details.summary_points)
      ? details.summary_points.flatMap((p) => (isObject(p) && isNonEmptyString(p.text) ? [p.text] : []))
      : [];
    const fromText = isNonEmptyString(row.summary) ? row.summary.split('\n').filter(isNonEmptyString) : [];
    const summaryPoints = points.length > 0 ? points : fromText;
    const warnings = warningsOf(details);
    if (summaryPoints.length === 0 && warnings.length === 0) continue;
    return { status: row.status, points: summaryPoints.slice(0, 3), warnings };
  }
  return undefined;
}

// source_pages row: the text the user confirmed (falls back to the OCR text).
export function toPageText(row: unknown): string | undefined {
  if (!isObject(row)) return undefined;
  if (isNonEmptyString(row.confirmed_text)) return row.confirmed_text;
  return isNonEmptyString(row.ocr_text) ? row.ocr_text : undefined;
}

// source_pages row: the page's language.
export function toPageLanguage(row: unknown): Language | undefined {
  if (!isObject(row)) return undefined;
  return row.language === 'en' || row.language === 'ko' || row.language === 'ja' ? row.language : undefined;
}

/**
 * POST /api/v1/text/summary answer: { status: "success", data: { summary_points, warnings,
 * metadata: { status: "ok" | "needs_review", cache_hit, ... } } }. With a page_id the
 * backend also stores it in page_text_results, so the next reopen reads it from the DB.
 */
export function toTextSummary(body: unknown): PageSummary | undefined {
  if (!isObject(body) || body.status !== 'success' || !isObject(body.data)) return undefined;
  const { summary_points, warnings, metadata } = body.data;
  if (!isObject(metadata) || (metadata.status !== 'ok' && metadata.status !== 'needs_review')) return undefined;
  if (!Array.isArray(summary_points) || summary_points.length > 3) return undefined;
  if (warnings !== undefined && !Array.isArray(warnings)) return undefined;
  const points: string[] = [];
  for (const point of summary_points) {
    if (!isObject(point) || !isNonEmptyString(point.text)) return undefined;
    points.push(point.text);
  }
  const notes = (warnings ?? []).filter(isNonEmptyString);
  // The AI always explains an empty summary in warnings.
  if (points.length === 0 && notes.length === 0) return undefined;
  return { status: metadata.status, points, warnings: notes };
}
