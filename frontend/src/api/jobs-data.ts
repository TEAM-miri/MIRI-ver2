// Analysis jobs (backend/V2_API_HANDOFF.md): response checks, the job kept on this phone, and
// building the results from what the job stored. No Expo dependencies: Node tests run it.

import type { RetakeReason } from '../strings';
import { isObject } from './envelope.ts';
import type { Language, PageSummary, ScanData, VocabItem } from './response-data';
import { toPageLanguage, toPageText, toSavedEntries, toStoredSummary } from './saved-data.ts';

export type JobStage = 'ocr' | 'vocabulary' | 'summary' | 'indexing';
const STAGES: readonly unknown[] = ['ocr', 'vocabulary', 'summary', 'indexing'];

/** Where a job's parts are stored: the job itself only keeps IDs. */
export type JobRefs = {
  pageId: string;
  listId: string | null; // null = no words were found
  summaryStatus: string;
  indexed: boolean;
  meaningLanguage: Language;
  llmModel: string;
  promptVersion: string;
  requestedCount: number;
};

export type Job =
  | { status: 'pending' }
  | { status: 'running'; stage: JobStage | null }
  | { status: 'done'; refs: JobRefs }
  // pageStored: the page was read and is in the book. refs: the word list was made, too.
  | { status: 'failed'; code: string; pageStored: boolean; refs: JobRefs | null };

/** What the app has to remember about a job to follow it, also after a restart. */
export type JobInfo = {
  requestId: string;
  jobId: string | null; // null = it isn't known whether the server has it
  bookId: string;
  bookTitle: string;
  pageNumber: number;
  level: 'beginner' | 'intermediate' | 'advanced';
  wordCount: number;
  meaningLanguage: Language;
  photoUri: string;
  startedAt: number;
};

// A failed photo check sends its reason as the job's error code (backend/job_routes.py).
const RETAKE_REASONS: readonly RetakeReason[] = [
  'IMAGE_TOO_DARK',
  'IMAGE_TOO_BRIGHT',
  'MULTIPLE_PAGES_SUSPECTED',
  'NO_TEXT',
  'LOW_OCR_CONFIDENCE',
];

/** Why the photo has to be taken again, if that's what this error code says. */
export function toRetakeReason(code: string): RetakeReason | undefined {
  return RETAKE_REASONS.find((reason) => reason === code);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isLanguage(value: unknown): value is Language {
  return value === 'ko' || value === 'en' || value === 'ja';
}

/** POST /api/v1/jobs: { job_id, status, is_new } */
export function toJobId(data: unknown): string | undefined {
  return isObject(data) && isText(data.job_id) ? data.job_id : undefined;
}

// job.result. undefined = not complete enough to show (the job failed before the word list).
function toRefs(raw: unknown): JobRefs | undefined {
  if (!isObject(raw) || !isText(raw.page_id) || !isObject(raw.settings)) return undefined;
  const { vocabulary_list_id: listId, summary_status: summaryStatus, requested_count: count } = raw;
  if (!(listId === null || isText(listId)) || !isLanguage(raw.settings.meaning_language)) return undefined;
  if (!isText(raw.llm_model) || !isText(raw.prompt_version)) return undefined;
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) return undefined;
  return {
    pageId: raw.page_id,
    listId,
    summaryStatus: isText(summaryStatus) ? summaryStatus : 'error',
    indexed: raw.indexed === true,
    meaningLanguage: raw.settings.meaning_language,
    llmModel: raw.llm_model,
    promptVersion: raw.prompt_version,
    requestedCount: count,
  };
}

/** GET /api/v1/jobs/{job_id}, or a row of analysis_jobs. */
export function toJob(data: unknown): Job | undefined {
  if (!isObject(data)) return undefined;
  const refs = toRefs(data.result);
  switch (data.status) {
    case 'pending':
      return { status: 'pending' };
    case 'running':
      return { status: 'running', stage: STAGES.includes(data.stage) ? (data.stage as JobStage) : null };
    case 'done':
      return refs ? { status: 'done', refs } : undefined;
    case 'failed':
      return {
        status: 'failed',
        code: isText(data.error_code) ? data.error_code : 'JOB_FAILED',
        pageStored: isText(data.page_id),
        // It failed after the word list was stored (while preparing the page for questions).
        refs: refs?.listId ? refs : null,
      };
    default:
      return undefined;
  }
}

/** A row of analysis_jobs found by its request ID. null = the server never got it. */
export function toFoundJob(row: unknown): { jobId: string; job: Job } | null | undefined {
  if (row === null) return null;
  const job = toJob(row);
  return isObject(row) && isText(row.id) && job ? { jobId: row.id, job } : undefined;
}

/** A stored job, or undefined when there is none or it's broken. */
export function parseJobInfo(json: string | null): JobInfo | undefined {
  let raw: unknown;
  try {
    raw = json === null ? undefined : JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!isObject(raw) || !isText(raw.requestId) || !(raw.jobId === null || isText(raw.jobId))) return undefined;
  if (!isText(raw.bookId) || !isText(raw.bookTitle) || !isText(raw.photoUri) || !isLanguage(raw.meaningLanguage)) return undefined;
  if (raw.level !== 'beginner' && raw.level !== 'intermediate' && raw.level !== 'advanced') return undefined;
  const { pageNumber, wordCount, startedAt } = raw;
  if (typeof pageNumber !== 'number' || typeof wordCount !== 'number' || typeof startedAt !== 'number') return undefined;
  const { requestId, jobId, bookId, bookTitle, photoUri, meaningLanguage, level } = raw;
  return { requestId, jobId, bookId, bookTitle, pageNumber, level, wordCount, meaningLanguage, photoUri, startedAt };
}

/** The rows a finished job left in the DB. `entries` is null without a word list. */
export type JobRows = { entries: unknown; textResults: unknown; page: unknown };

/** The same shape a scan answers with, so the results screen shows both alike. */
export function toJobResult(rows: JobRows, refs: JobRefs, info: JobInfo): ScanData | undefined {
  const text = toPageText(rows.page);
  const language = toPageLanguage(rows.page);
  const version = isObject(rows.page) ? rows.page.version : undefined;
  const vocabulary: VocabItem[] | undefined = refs.listId === null ? [] : toSavedEntries(rows.entries);
  if (!text || !language || !vocabulary || typeof version !== 'number') return undefined;
  if (refs.listId !== null && vocabulary.length === 0) return undefined;
  return {
    extractedText: text,
    vocabulary,
    language,
    meaningLanguage: refs.meaningLanguage,
    llmModel: refs.llmModel,
    promptVersion: refs.promptVersion,
    requestedCount: refs.requestedCount,
    summary: toJobSummary(rows.textResults, refs),
    bookPage: { bookId: info.bookId, pageNumber: info.pageNumber, pageId: refs.pageId, version },
    ...(refs.listId ? { listId: refs.listId } : {}),
  };
}

// The job says how the summary went; its text is stored with the page. A summary whose points
// the server's check all refused isn't stored.
function toJobSummary(rows: unknown, refs: JobRefs): PageSummary {
  const none = (status: PageSummary['status']): PageSummary => ({ status, points: [], warnings: [] });
  switch (refs.summaryStatus) {
    case 'ok':
    case 'needs_review':
      return toStoredSummary(rows, refs.meaningLanguage) ?? none('needs_review');
    case 'disabled':
    case 'no_text':
      return none(refs.summaryStatus);
    default:
      return none('error');
  }
}
