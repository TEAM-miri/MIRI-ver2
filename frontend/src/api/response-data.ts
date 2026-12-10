export type Language = 'en' | 'ko' | 'ja';

// Parts of speech the AI uses (ai/vocabulary_checks.py PARTS).
export const PARTS_OF_SPEECH = [
  'noun', 'verb', 'adjective', 'adverb', 'pronoun', 'determiner', 'numeral', 'preposition',
  'conjunction', 'interjection', 'particle', 'auxiliary', 'phrase', 'other',
] as const;
export type PartOfSpeech = (typeof PARTS_OF_SPEECH)[number];

export type VocabItem = {
  word: string; // the headword shown big: the dictionary form (lemma) when the server sends one
  meaning: string; // meaning in this context, in the meaning language (Korean by default)
  example: string; // the sentence from the page where the word appears
  reading?: string; // Japanese only, e.g. ちゅうちょ for 躊躇
  // Needed to save the list (see database/RPC.md).
  lemma?: string; // dictionary form, e.g. "harsh"
  surfaceForm?: string; // the form on the page, e.g. "harshest"
  // From the local AI.
  pos?: PartOfSpeech;
  // Where the word starts in the page text, in characters. Not the DB's `position`, which is
  // only the display order.
  sourceOffset?: number;
  // The AI couldn't verify the reading.
  readingUnverified?: boolean;
};

// What the AI's own checks reported about the word list (metadata.validation_warnings).
// skipped: candidates that didn't match the page were left out. refillFailed: it couldn't
// look for more words. reading: some readings couldn't be verified (marked on those words).
// other: something else to check.
export type WordWarning = 'skipped' | 'refillFailed' | 'reading' | 'other';

/** Where the scanned page was stored, when the scan was sent with a book (backend v2). */
export type ScanBookPage = { bookId: string; pageNumber: number; pageId: string; version: number };

export type ScanData = {
  extractedText: string;
  vocabulary: VocabItem[];
  ocrReviewRequired?: boolean;
  // Needed to save the list.
  language?: Language;
  meaningLanguage?: Language;
  llmModel?: string;
  promptVersion?: string;
  // undefined = the server sent no summary (backend before AI v11).
  summary?: PageSummary;
  // The same summary as the server sent it, stored with the page when the list is saved.
  scanSummary?: ScanSummaryBody;
  // The word list failed but the summary worked (metadata.status "error"; not sent yet).
  wordsFailed?: boolean;
  // The AI flagged the word list for checking (metadata.status "needs_review").
  wordsNeedReview?: boolean;
  wordWarnings?: WordWarning[];
  // How many words the server was asked for.
  requestedCount?: number;
  // undefined = the page isn't in a book (no book was sent, or a backend before v2).
  bookPage?: ScanBookPage;
  // The list is on the server already and only has to be saved (an analysis job made it).
  listId?: string;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

export function isLanguage(value: unknown): value is Language {
  return value === 'en' || value === 'ko' || value === 'ja';
}

// The first value that is a non-empty string.
function firstString(...values: unknown[]): string | undefined {
  return values.find(isNonEmptyString);
}

// ---------------------------------------------------------------------------
// Page summary, sent with the scan by AI v11 (reading_pipeline.py):
// summary_points, summary_warnings and summary_metadata.status.
// ---------------------------------------------------------------------------

// ok / needs_review: there is a summary (needs_review = it has warnings).
// error: the summary failed but the word list is fine. no_text: nothing to summarize.
// disabled: the server chose not to make one.
export type SummaryStatus = 'ok' | 'needs_review' | 'error' | 'no_text' | 'disabled';

// 0 to 3 points. With no points there is always a warning explaining why.
export type PageSummary = { status: SummaryStatus; points: string[]; warnings: string[] };

const STATUSES: readonly string[] = ['ok', 'needs_review', 'error', 'no_text', 'disabled'];

/**
 * Reads the summary fields of a scan's `data`. Returns undefined when the server sends
 * no summary at all (the backend before AI v11). A malformed summary becomes 'error'
 * instead of failing the scan, because a summary failure must not lose the word list.
 */
export function toPageSummary(data: Record<string, unknown>): PageSummary | undefined {
  const meta = data.summary_metadata;
  if (!isObject(meta)) return undefined;
  const status = meta.status;
  if (typeof status !== 'string' || !STATUSES.includes(status)) return { status: 'error', points: [], warnings: [] };
  if (status !== 'ok' && status !== 'needs_review') return { status: status as SummaryStatus, points: [], warnings: [] };

  const { summary_points, summary_warnings } = data;
  const broken: PageSummary = { status: 'error', points: [], warnings: [] };
  if (!Array.isArray(summary_points) || summary_points.length > 3) return broken;
  if (summary_warnings !== undefined && !Array.isArray(summary_warnings)) return broken;

  const points: string[] = [];
  for (const point of summary_points) {
    if (!isObject(point) || !isNonEmptyString(point.text)) return broken;
    points.push(point.text);
  }
  const warnings = (summary_warnings ?? []).filter(isNonEmptyString);
  // The AI always explains an empty summary in warnings.
  if (points.length === 0 && warnings.length === 0) return broken;
  return { status, points, warnings };
}

/**
 * The scan's summary fields exactly as the server sent them, for POST /api/v1/pages
 * (`scan_summary`): the server checks them against the page text and stores them, so a
 * reopened list shows the same summary. Nothing is changed or dropped, because the server
 * needs the source references (source_ids, summary_source_segments) that the screen doesn't.
 * Only a summary with points (ok / needs_review) is kept.
 */
export type ScanSummaryBody = {
  summary_points: unknown[];
  summary_source_segments: unknown[];
  summary_warnings: unknown[];
  summary_metadata: Record<string, unknown>;
};

function toScanSummaryBody(data: Record<string, unknown>, summary: PageSummary | undefined): ScanSummaryBody | undefined {
  if (!summary || (summary.status !== 'ok' && summary.status !== 'needs_review') || summary.points.length === 0) {
    return undefined;
  }
  const { summary_points, summary_source_segments, summary_warnings, summary_metadata } = data;
  if (!Array.isArray(summary_points) || !Array.isArray(summary_source_segments) || !isObject(summary_metadata)) {
    return undefined;
  }
  if (summary_source_segments.length === 0) return undefined;
  return {
    summary_points,
    summary_source_segments,
    summary_warnings: Array.isArray(summary_warnings) ? summary_warnings : [],
    summary_metadata,
  };
}

// ---------------------------------------------------------------------------
// Scan result
// ---------------------------------------------------------------------------

function isPartOfSpeech(value: unknown): value is PartOfSpeech {
  return (PARTS_OF_SPEECH as readonly unknown[]).includes(value);
}

/** A word's part of speech and its place in the page, if the server told them. */
export function toPosAndOffset(raw: Record<string, unknown>): Pick<VocabItem, 'pos' | 'sourceOffset'> {
  const offset = raw.source_offset;
  return {
    ...(isPartOfSpeech(raw.pos) ? { pos: raw.pos } : {}),
    ...(typeof offset === 'number' && Number.isInteger(offset) && offset >= 0 ? { sourceOffset: offset } : {}),
  };
}

// metadata.validation_warnings: { code, lemma?, ... }. `*_corrected` ones are already fixed by
// the AI, so there's nothing to check.
function toWordWarnings(value: unknown): { warnings: WordWarning[]; unverifiedReadings: Set<string> } {
  const warnings = new Set<WordWarning>();
  const unverifiedReadings = new Set<string>();
  for (const raw of Array.isArray(value) ? value : []) {
    if (!isObject(raw)) continue;
    if (raw.code === 'candidate_skipped') warnings.add('skipped');
    else if (raw.code === 'refill_failed') warnings.add('refillFailed');
    else if (raw.code === 'reading_unverified' && isNonEmptyString(raw.lemma)) {
      warnings.add('reading');
      unverifiedReadings.add(raw.lemma);
    }
    else if (raw.code !== 'reading_corrected' && raw.code !== 'suru_form_corrected') warnings.add('other');
  }
  return { warnings: [...warnings], unverifiedReadings };
}

// metadata.book_page. An incomplete one counts as "not stored": nothing is guessed.
function toBookPage(value: unknown): ScanBookPage | undefined {
  if (!isObject(value)) return undefined;
  const { book_id, page_number, page_id, version } = value;
  if (!isNonEmptyString(book_id) || !isNonEmptyString(page_id)) return undefined;
  if (typeof page_number !== 'number' || typeof version !== 'number') return undefined;
  return { bookId: book_id, pageNumber: page_number, pageId: page_id, version };
}

// Checks the success body and converts it to our app types.
// Returns undefined if the body isn't shaped the way we expect.
//
// Two formats are accepted, item by item:
// - current backend: word / meaning / example
// - AI v11 (ai/schemas/response_schema.json): lemma / surface_form / reading /
//   context_meaning / example_sentence (= source_context, the sentence from the page)
//   with model and language details in data.metadata.
export function toScanData(body: unknown): ScanData | undefined {
  if (!isObject(body) || body.status !== 'success' || !isObject(body.data)) return undefined;
  const data = body.data;
  const { extracted_text, vocabulary } = data;
  if (!isNonEmptyString(extracted_text) || !Array.isArray(vocabulary)) return undefined;
  const meta = isObject(data.metadata) ? data.metadata : {};
  // An empty list is a success only when the server says no word qualified
  // (metadata.status "no_candidates"); the page can still have a summary.
  // Any other empty list is a broken response.
  const summary = toPageSummary(data);
  // The word list failed, but there's a summary to show.
  const wordsFailed = vocabulary.length === 0 && meta.status === 'error' && (summary?.points.length ?? 0) > 0;
  if (vocabulary.length === 0 && meta.status !== 'no_candidates' && !wordsFailed) return undefined;
  const { warnings: wordWarnings, unverifiedReadings } = toWordWarnings(meta.validation_warnings);

  const items: VocabItem[] = [];
  for (const raw of vocabulary) {
    // Never turn a malformed or empty result into a successful vocabulary list.
    if (!isObject(raw)) return undefined;
    const word = firstString(raw.lemma, raw.word);
    const meaning = firstString(raw.context_meaning, raw.meaning);
    const example = firstString(raw.example_sentence, raw.example);
    if (!word || !meaning || !example) return undefined;
    items.push({
      word,
      meaning,
      example,
      reading: isNonEmptyString(raw.reading) ? raw.reading : undefined,
      // Optional storage fields: only added when present, so the shape stays the same without them.
      ...(isNonEmptyString(raw.lemma) ? { lemma: raw.lemma } : {}),
      ...(isNonEmptyString(raw.surface_form) ? { surfaceForm: raw.surface_form } : {}),
      ...toPosAndOffset(raw),
      ...(isNonEmptyString(raw.lemma) && unverifiedReadings.has(raw.lemma) ? { readingUnverified: true } : {}),
    });
  }

  const language = [data.language, meta.source_language].find(isLanguage);
  const meaningLanguage = [data.meaning_language, meta.meaning_language].find(isLanguage);
  // metadata.model is the model that answered; requested_model is the one asked for.
  const llmModel = firstString(data.llm_model, meta.model, meta.requested_model);
  const promptVersion = firstString(data.prompt_version, meta.prompt_version);
  const scanSummary = toScanSummaryBody(data, summary);
  const bookPage = toBookPage(meta.book_page);
  const requested = meta.requested_word_count;
  const needsReview = items.length > 0 && (meta.status === 'needs_review' || wordWarnings.length > 0);

  return {
    extractedText: extracted_text,
    vocabulary: items,
    ocrReviewRequired: data.ocr_review_required === true,
    ...(language ? { language } : {}),
    ...(meaningLanguage ? { meaningLanguage } : {}),
    ...(llmModel ? { llmModel } : {}),
    ...(promptVersion ? { promptVersion } : {}),
    ...(summary ? { summary } : {}),
    ...(scanSummary ? { scanSummary } : {}),
    ...(wordsFailed ? { wordsFailed: true } : {}),
    ...(needsReview ? { wordsNeedReview: true } : {}),
    ...(wordWarnings.length > 0 ? { wordWarnings } : {}),
    ...(typeof requested === 'number' && Number.isInteger(requested) && requested >= 1 ? { requestedCount: requested } : {}),
    ...(bookPage ? { bookPage } : {}),
  };
}
