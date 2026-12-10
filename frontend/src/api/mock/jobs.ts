// Fake analysis jobs (backend/V2_API_HANDOFF.md): POST and GET /api/v1/jobs, the Supabase
// analysis_jobs table, and what a finished job stored. The page comes from the "다음 스캔 결과"
// scenario. Kept in the phone's storage, so a job goes on after an app restart.

import AsyncStorage from '@react-native-async-storage/async-storage';

import type { JobInfo, JobRefs, JobRows } from '../jobs-data';

import { registerScan } from './books';
import { chunks, indexText } from './chunks';
import { errorBody, fakeId, networkError, ok, scenarioGroup, wait, type MockRoute, type RawResponse } from './core';
import { lists, mockListRows, pages } from './db';
import type { RawPage } from './pages-data';
import { scenarioPage, storeSummary } from './scan';

export type MockJobScenario =
  | 'job-ok'
  | 'job-slow'
  | 'job-photo'
  | 'job-dark'
  | 'job-words'
  | 'job-gone'
  | 'job-interrupted'
  | 'job-timeout'
  | 'job-lost'
  | 'job-not-sent'
  | 'job-full'
  | 'job-offline'
  | 'job-index-failed'
  | 'job-no-words'
  | 'job-no-summary'
  | 'job-load-fail'
  | 'job-never';

export const jobs = scenarioGroup<MockJobScenario>('jobs', 'MOCK · 분석 작업', [
  { id: 'job-ok', label: '성공' },
  { id: 'job-slow', label: '느림' },
  { id: 'job-photo', label: '사진 문제' },
  // The photo check names the reason.
  { id: 'job-dark', label: '어두운 사진' },
  // The page was stored, but the check of the meanings refused a word.
  { id: 'job-words', label: '단어 거절' },
  { id: 'job-gone', label: '삭제된 책' },
  { id: 'job-interrupted', label: '서버 중단' },
  { id: 'job-timeout', label: '시간 초과' },
  // The server has the job, but its answer to the upload never arrives.
  { id: 'job-lost', label: '응답 유실' },
  { id: 'job-not-sent', label: '전송 실패' },
  { id: 'job-full', label: '대기열 가득' },
  { id: 'job-offline', label: '상태 확인 실패' },
  // Everything is stored, only preparing it for questions failed.
  { id: 'job-index-failed', label: '색인 실패' },
  { id: 'job-no-words', label: '단어 없음' },
  { id: 'job-no-summary', label: '요약 실패' },
  { id: 'job-load-fail', label: '결과 실패' },
  // Nobody works on it any more (a restarted server).
  { id: 'job-never', label: '끝나지 않음' },
]);

type StoredJob = { id: string; info: JobInfo; page: RawPage; startedAt: number; scenario: MockJobScenario; refs: RawRefs | null };
type RawRefs = Record<string, unknown> & { page_id: string; vocabulary_list_id: string | null };

let stored: StoredJob[] = [];
const STORAGE_KEY = 'miri.mock.jobs';
let loaded: Promise<void> | undefined;

function load(): Promise<void> {
  loaded ??= (async () => {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      // The stored pages and lists are gone after a restart: they're made again (finish()).
      if (raw) stored = (JSON.parse(raw) as StoredJob[]).map((job) => ({ ...job, refs: null }));
    } catch {
      // Starts empty.
    }
  })();
  return loaded;
}

async function store() {
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(stored.slice(-5)));
  } catch {
    // Only lives until reload.
  }
}

// What the job stored: the page, its summary, and a word list that isn't saved yet.
function finish(job: StoredJob): RawRefs {
  if (job.refs) return job.refs;
  const { info, page } = job;
  const registered = registerScan(info.bookId, info.pageNumber, page);
  const pageId = registered?.page_id ?? fakeId();
  if (!registered) {
    pages.set(pageId, { language: page.language, ocrText: page.extracted_text, confirmedText: page.extracted_text, textResults: [] });
  }
  if (job.scenario !== 'job-no-summary') storeSummary(pageId, page, info.meaningLanguage);
  const items = job.scenario === 'job-no-words' ? [] : page.vocabulary.slice(0, info.wordCount);
  const listId = items.length > 0 ? fakeId() : null;
  if (listId) {
    lists.set(listId, {
      title: `${info.bookTitle} ${info.pageNumber}쪽`,
      savedAt: null,
      pageId,
      entries: items.map((item) => ({
        lemma: item.lemma,
        reading: item.reading ?? null,
        surface_form: item.surface_form,
        context_meaning: item.meaning,
        example_sentence: item.example,
        pos: item.pos,
      })),
      settings: {
        meaning_language: info.meaningLanguage,
        level: info.level,
        llm_model: 'mock-model',
        prompt_version: 'miri-vocab-1.1.1',
        requested_count: info.wordCount,
      },
    });
  }
  job.refs = {
    page_id: pageId,
    vocabulary_list_id: listId,
    entry_count: items.length,
    summary_status: job.scenario === 'job-no-summary' ? 'error' : 'ok',
    summary_available: job.scenario !== 'job-no-summary',
    settings: { level: info.level, meaning_language: info.meaningLanguage },
    llm_model: 'mock-model',
    prompt_version: 'miri-vocab-1.1.1',
    requested_count: info.wordCount,
  };
  console.info(`[mock] job done ${job.id}`);
  return job.refs;
}

// When each stage starts, in milliseconds.
const TIMES = { ocr: 600, vocabulary: 1600, summary: 2300, indexing: 3000, done: 3700 };

function row(job: StoredJob): Record<string, unknown> {
  const slow = job.scenario === 'job-slow' || job.scenario === 'job-never' ? 5 : 1;
  const elapsed = (Date.now() - job.startedAt) / slow;
  const base = {
    id: job.id,
    job_id: job.id,
    request_id: job.info.requestId,
    book_id: job.info.bookId,
    page_id: null as string | null,
    stage: null as string | null,
    result: {} as object,
    error_code: null as string | null,
    error_message: null as string | null,
  };
  const failed = (code: string, more: object = {}) => ({
    ...base,
    status: 'failed',
    error_code: code,
    error_message: '분석 작업이 완료되지 않았습니다. 새 요청 ID로 다시 시도해 주세요.',
    ...more,
  });
  if (elapsed < TIMES.ocr) return { ...base, status: 'pending' };
  if (elapsed < TIMES.vocabulary) return { ...base, status: 'running', stage: 'ocr' };
  if (job.scenario === 'job-photo') return failed('HTTP_422');
  if (job.scenario === 'job-dark') return failed('IMAGE_TOO_DARK');
  if (job.scenario === 'job-gone') return failed('HTTP_404');
  if (job.scenario === 'job-interrupted') return failed('JOB_INTERRUPTED');
  if (elapsed < TIMES.summary) return { ...base, status: 'running', stage: 'vocabulary' };
  if (job.scenario === 'job-timeout') return failed('JOB_TIMEOUT');
  if (job.scenario === 'job-words') {
    const refs = finish(job);
    return failed('HTTP_422', { stage: 'vocabulary', page_id: refs.page_id, result: { ...refs, vocabulary_list_id: null } });
  }
  if (elapsed < TIMES.indexing || job.scenario === 'job-never') return { ...base, status: 'running', stage: 'summary' };
  if (elapsed < TIMES.done) return { ...base, status: 'running', stage: 'indexing' };
  const refs = finish(job);
  if (job.scenario !== 'job-index-failed' && !chunks.has(refs.page_id)) indexText(refs.page_id, job.page.extracted_text);
  const all = { stage: 'indexing', page_id: refs.page_id };
  if (job.scenario === 'job-index-failed') return failed('HTTP_503', { ...all, result: refs });
  return { ...base, ...all, status: 'done', result: { ...refs, indexed: true } };
}

const status = (code: number, detail: string): RawResponse => ({ status: code, bodyText: errorBody(detail) });

/** POST /api/v1/jobs (jobs.ts): a multipart upload, so not one of the JSON routes. */
export async function mockCreateJob(info: JobInfo, signal: AbortSignal): Promise<RawResponse> {
  console.info(`[mock] job upload ${info.requestId}`);
  await wait(800, signal);
  await load();
  const scenario = jobs.get();
  if (scenario === 'job-not-sent') throw networkError();
  if (scenario === 'job-full') return status(503, '분석 대기 작업이 가득 찼습니다.');
  // The same request ID again: the same job, nothing runs twice.
  let job = stored.find((item) => item.info.requestId === info.requestId);
  const isNew = !job;
  if (!job) {
    job = { id: fakeJobId(), info, page: scenarioPage(), startedAt: Date.now(), scenario, refs: null };
    stored.push(job);
    console.info(`[mock] job new ${job.id}`);
    await store();
  }
  if (scenario === 'job-lost') throw networkError();
  return { ...ok({ job_id: job.id, status: String(row(job).status), is_new: isNew }), status: 202 };
}

// Unlike fakeId(), not the same again after a restart.
function fakeJobId(): string {
  return `job-${Math.random().toString(36).slice(2, 10)}`;
}

export const jobRoutes: MockRoute[] = [
  {
    method: 'GET',
    pattern: /^\/api\/v1\/jobs\/([^/]+)$/,
    handle: async ({ match, signal }) => {
      await wait(200, signal);
      await load();
      if (jobs.get() === 'job-offline') throw networkError();
      const job = stored.find((item) => item.id === decodeURIComponent(match[1]));
      return job ? ok(row(job)) : status(404, '요청한 데이터를 찾을 수 없습니다.');
    },
  },
];

/** The analysis_jobs row with this request ID, or null. */
export async function mockFindJob(requestId: string, signal: AbortSignal): Promise<unknown> {
  console.info(`[mock] job find ${requestId}`);
  await wait(300, signal);
  await load();
  const job = stored.find((item) => item.info.requestId === requestId);
  return job ? row(job) : null;
}

/** What a finished job left in the tables. */
export async function mockJobRows(refs: JobRefs, signal: AbortSignal): Promise<JobRows> {
  await wait(400, signal);
  if (jobs.get() === 'job-load-fail') throw new Error('MOCK_DB_UNAVAILABLE');
  const page = pages.get(refs.pageId);
  return {
    entries: refs.listId === null ? null : mockListRows(refs.listId),
    textResults: page ? [...page.textResults] : [],
    page: page ? { language: page.language, ocr_text: page.ocrText, confirmed_text: page.confirmedText, version: 1 } : null,
  };
}
