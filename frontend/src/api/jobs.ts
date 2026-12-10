// Analysis jobs: the server works on the photo by itself and the app asks how far it is
// (backend/V2_API_HANDOFF.md). Used for scans into a book when JOBS_READY (config.ts) is on;
// otherwise POST /api/v1/scan (scan.ts) is.

import { API_URL, USE_MOCK } from '@/config';
import { currentStrings } from '@/strings';

import { getAccessToken, getSignedInClient } from './auth';
import { dbQuery, runDb } from './db-call';
import { apiFailure, readResponse, type ApiResult } from './envelope';
import { requestJson } from './json-api';
import {
  toFoundJob,
  toJob,
  toJobId,
  toJobResult,
  type Job,
  type JobInfo,
  type JobRefs,
  type JobRows,
} from './jobs-data';
import { mockCreateJob, mockFindJob, mockJobRows } from './mock';
import type { ScanData } from './response-data';
import { prepareImageOnce, scanForm } from './scan';
import { authorizedFetch } from './transport';

// The upload only: the server answers as soon as it has the photo.
const UPLOAD_TIMEOUT_MS = USE_MOCK ? 4_000 : 60_000;
const TIMEOUT_MS = 20_000;

const forever = () => new AbortController().signal;

/** The photo as a small JPEG file, ready to send. */
export async function preparePhoto(photoUri: string): Promise<ApiResult<string>> {
  try {
    return { ok: true, data: await prepareImageOnce(photoUri) };
  } catch (error) {
    if (__DEV__) console.warn('[jobs] preparing the photo failed:', error);
    return apiFailure('invalid', currentStrings().errors.image);
  }
}

/** Sends the photo. The same request ID again gives the same job. Returns the job's ID. */
export async function createJob(info: JobInfo, jpegUri: string): Promise<ApiResult<string>> {
  const { requestId, bookId, pageNumber, level, wordCount, meaningLanguage } = info;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);
  try {
    let response: { status: number; bodyText: string };
    if (USE_MOCK) response = await mockCreateJob(info, controller.signal);
    else {
      const request = { uri: jpegUri, level, wordCount, meaningLanguage, book: { bookId, pageNumber, requestId } };
      const form = await scanForm(jpegUri, request, controller.signal);
      const res = await authorizedFetch(`${API_URL}/api/v1/jobs`, form, controller.signal, getAccessToken);
      response = { status: res.status, bodyText: await res.text() };
    }
    const result = readResponse(response.status, response.bodyText, toJobId, true);
    // The backend's message doesn't say what is missing.
    return !result.ok && result.error.kind === 'notFound'
      ? apiFailure('notFound', currentStrings().errors.codes.BOOK_NOT_FOUND)
      : result;
  } catch (error) {
    if (controller.signal.aborted) return apiFailure('timeout', currentStrings().errors.timeout);
    if (error instanceof Error && error.message === 'AUTH_FAILED') return apiFailure('auth', currentStrings().errors.auth);
    if (__DEV__) console.warn('[jobs] sending failed:', error);
    return apiFailure('network', currentStrings().errors.network);
  } finally {
    clearTimeout(timer);
  }
}

/** How far a job is. */
export function getJob(jobId: string): Promise<ApiResult<Job>> {
  return requestJson({
    method: 'GET',
    path: `/api/v1/jobs/${encodeURIComponent(jobId)}`,
    parse: toJob,
    signal: forever(),
    timeoutMs: TIMEOUT_MS,
  });
}

/** The job made with this request ID; null = the server never got it. */
export async function findJob(requestId: string): Promise<ApiResult<{ jobId: string; job: Job } | null>> {
  // Wrapped, because runDb() takes undefined as "not shaped as expected" and null is an answer.
  const result = await runDb(
    forever(),
    async (abort) => {
      const row = USE_MOCK
        ? await mockFindJob(requestId, abort)
        : await dbQuery(
            (await getSignedInClient())
              .from('analysis_jobs')
              .select('id, status, stage, page_id, result, error_code')
              .eq('request_id', requestId)
              .abortSignal(abort)
              .maybeSingle(),
          );
      const found = toFoundJob(row);
      return found === undefined ? undefined : { found };
    },
    currentStrings().errors.generic,
  );
  return result.ok ? { ok: true, data: result.data.found } : result;
}

/** What a finished job made: its words, page text and summary. */
export function loadJobResult(refs: JobRefs, info: JobInfo): Promise<ApiResult<ScanData>> {
  return runDb(
    forever(),
    async (abort) => toJobResult(USE_MOCK ? await mockJobRows(refs, abort) : await readRows(refs, abort), refs, info),
    currentStrings().job.loadFailed,
  );
}

async function readRows({ pageId, listId }: JobRefs, abort: AbortSignal): Promise<JobRows> {
  const db = await getSignedInClient();
  const [entries, textResults, page] = await Promise.all([
    listId === null
      ? null
      : dbQuery(
          db
            .from('vocab_entries')
            .select('position, pos, source_offset, surface_form, context_meaning, example_sentence, in_source, words(lemma, reading)')
            .eq('list_id', listId)
            .order('position')
            .abortSignal(abort),
        ),
    dbQuery(
      db
        .from('page_text_results')
        .select('task, target_language, translation, summary, details, status, created_at')
        .eq('page_id', pageId)
        .order('created_at', { ascending: true })
        .abortSignal(abort),
    ),
    dbQuery(
      db
        .from('source_pages')
        .select('language, ocr_text, confirmed_text, version')
        .eq('id', pageId)
        .abortSignal(abort)
        .maybeSingle(),
    ),
  ]);
  return { entries, textResults, page };
}
