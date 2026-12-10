// The one analysis this app follows, from the photo to its results. It lives outside the screen
// and on the phone: leaving the screen or restarting the app doesn't lose it.
// No Expo dependencies, so Node tests can run it; job-session.ts makes the app's one.
//
// Sending: the request ID is stored before the photo is sent. If the answer is unclear, the
// server is asked whether it has the job; sending again uses the same ID, so it runs once.

import type { ApiError, ApiResult } from './envelope';
import { toRetakeReason, type Job, type JobInfo, type JobRefs, type JobStage } from './jobs-data.ts';
import type { ScanData } from './response-data';

// photo: it couldn't be read. words: the page was read, but there's no word list.
// book: it was deleted. other: anything that may work when tried again.
export type JobFailure = 'photo' | 'words' | 'book' | 'other';

export type JobState =
  | { step: 'idle' }
  | { step: 'preparing'; info: JobInfo }
  | { step: 'sending'; info: JobInfo }
  // Not clear, or clearly not started: sending again is safe (same ID).
  | { step: 'sendFailed'; info: JobInfo; error: ApiError; failure: JobFailure }
  // offline: the last question about it got no answer. stuck: far longer than it can take.
  | { step: 'running'; info: JobInfo; stage: JobStage | 'queued'; offline: boolean; stuck: boolean }
  | { step: 'loading'; info: JobInfo; refs: JobRefs }
  | { step: 'loadFailed'; info: JobInfo; refs: JobRefs; error: ApiError }
  | { step: 'failed'; info: JobInfo; code: string; failure: JobFailure }
  | { step: 'done'; info: JobInfo; result: ScanData };

export type JobRequest = Omit<JobInfo, 'requestId' | 'jobId' | 'startedAt'>;

export type JobStore = {
  get: () => JobState;
  /** The app was opened: follow what was there before. */
  restore: () => Promise<void>;
  /** Does nothing while another analysis is running or has a result. A failed one is replaced. */
  start: (request: JobRequest) => Promise<void>;
  /** Sends it again (same ID), loads the result again, or starts over (new ID) after a failure. */
  retry: () => Promise<void>;
  /** Stops following it. The server may still finish it; the page is in the book then. */
  forget: () => Promise<void>;
  subscribe: (listener: () => void) => () => void;
};

type Deps = {
  /** Makes the photo ready to send. */
  prepare: (photoUri: string) => Promise<ApiResult<string>>;
  /** The server's job ID. */
  create: (info: JobInfo, file: string) => Promise<ApiResult<string>>;
  /** null = the server has no job with this request ID. */
  find: (requestId: string) => Promise<ApiResult<{ jobId: string; job: Job } | null>>;
  check: (jobId: string) => Promise<ApiResult<Job>>;
  load: (refs: JobRefs, info: JobInfo) => Promise<ApiResult<ScanData>>;
  read: () => Promise<JobInfo | undefined>;
  write: (info: JobInfo | null) => Promise<void>;
  /** The page may be in the book now; `refs` when everything was made. */
  onStored: (info: JobInfo, refs: JobRefs | null) => void;
  wait: (ms: number) => Promise<void>;
  newId: () => string;
  now: () => number;
  pollMs: number;
};

// The backend gives a job 6 minutes. After that nobody works on it any more (a restarted server).
const STUCK_MS = 8 * 60_000;

function failureOf(code: string, pageStored: boolean): JobFailure {
  if (code === 'HTTP_404') return 'book';
  if (code === 'HTTP_422') return pageStored ? 'words' : 'photo';
  if (toRetakeReason(code)) return 'photo';
  if (code === 'HTTP_413' || code === 'HTTP_415') return 'photo';
  return 'other';
}

/** Whether a new analysis would be the same one: the same photo, page and settings. */
export function isSameRequest(info: JobInfo, request: JobRequest): boolean {
  return (
    info.photoUri === request.photoUri &&
    info.bookId === request.bookId &&
    info.pageNumber === request.pageNumber &&
    info.level === request.level &&
    info.wordCount === request.wordCount &&
    info.meaningLanguage === request.meaningLanguage
  );
}

export function createJobStore(deps: Deps): JobStore {
  let state: JobState = { step: 'idle' };
  // Changes whenever something new is followed: late answers about the old one are ignored.
  let run = 0;
  const listeners = new Set<() => void>();

  function set(next: JobState) {
    state = next;
    for (const listener of listeners) listener();
  }

  async function load(info: JobInfo, refs: JobRefs) {
    const mine = run;
    set({ step: 'loading', info, refs });
    const result = await deps.load(refs, info);
    if (mine !== run) return;
    set(result.ok ? { step: 'done', info, result: result.data } : { step: 'loadFailed', info, refs, error: result.error });
  }

  async function settle(info: JobInfo, job: Job): Promise<boolean> {
    if (job.status === 'done') {
      deps.onStored(info, job.refs);
      await load(info, job.refs);
      return true;
    }
    if (job.status === 'failed') {
      deps.onStored(info, job.refs);
      // Only the preparation for questions failed: the word list is there.
      if (job.refs) await load(info, job.refs);
      else set({ step: 'failed', info, code: job.code, failure: failureOf(job.code, job.pageStored) });
      return true;
    }
    const stage = job.status === 'pending' ? 'queued' : (job.stage ?? 'ocr');
    set({ step: 'running', info, stage, offline: false, stuck: deps.now() - info.startedAt > STUCK_MS });
    return false;
  }

  async function follow(info: JobInfo, jobId: string, first?: Job) {
    const mine = run;
    if (first && (await settle(info, first))) return;
    if (mine !== run) return;
    if (!first) set({ step: 'running', info, stage: 'queued', offline: false, stuck: false });
    for (;;) {
      await deps.wait(deps.pollMs);
      if (mine !== run) return;
      const result = await deps.check(jobId);
      if (mine !== run) return;
      if (result.ok) {
        if (await settle(info, result.data)) return;
      } else if (result.error.kind === 'notFound') {
        // Deleted with its book.
        set({ step: 'failed', info, code: 'HTTP_404', failure: 'book' });
        return;
      } else if (state.step === 'running') {
        set({ ...state, offline: true, stuck: deps.now() - info.startedAt > STUCK_MS });
      }
    }
  }

  // Whether the server has it after an unclear answer, or after a restart.
  async function find(info: JobInfo, error: ApiError) {
    const mine = run;
    const result = await deps.find(info.requestId);
    if (mine !== run) return;
    if (result.ok && result.data) {
      const known = { ...info, jobId: result.data.jobId };
      await deps.write(known);
      if (mine === run) await follow(known, known.jobId, result.data.job);
    } else {
      // Not found: what went wrong before explains it. Not even asked: that does.
      set({ step: 'sendFailed', info, error: result.ok || error.message ? error : result.error, failure: 'other' });
    }
  }

  async function send(info: JobInfo) {
    const mine = run;
    set({ step: 'preparing', info });
    const photo = await deps.prepare(info.photoUri);
    if (mine !== run) return;
    if (!photo.ok) {
      set({ step: 'sendFailed', info, error: photo.error, failure: 'photo' });
      return;
    }
    set({ step: 'sending', info });
    const created = await deps.create(info, photo.data);
    if (mine !== run) return;
    if (created.ok) {
      const known = { ...info, jobId: created.data };
      await deps.write(known);
      if (mine === run) await follow(known, known.jobId);
      return;
    }
    const { kind } = created.error;
    if (kind === 'invalid') set({ step: 'sendFailed', info, error: created.error, failure: 'photo' });
    else if (kind === 'notFound') set({ step: 'sendFailed', info, error: created.error, failure: 'book' });
    else if (kind === 'auth' || kind === 'conflict') set({ step: 'sendFailed', info, error: created.error, failure: 'other' });
    else await find(info, created.error);
  }

  async function begin(request: JobRequest) {
    run += 1;
    const info: JobInfo = { ...request, requestId: deps.newId(), jobId: null, startedAt: deps.now() };
    set({ step: 'preparing', info });
    await deps.write(info); // before sending: a restart must find the same ID
    await send(info);
  }

  return {
    get: () => state,
    restore: async () => {
      if (state.step !== 'idle') return;
      const mine = run;
      const info = await deps.read();
      if (!info || state.step !== 'idle' || mine !== run) return;
      run += 1;
      if (info.jobId !== null) await follow(info, info.jobId);
      else {
        set({ step: 'sending', info });
        await find(info, { kind: 'network', message: '' });
      }
    },
    start: async (request) => {
      const free = state.step === 'idle' || state.step === 'failed' || state.step === 'sendFailed';
      if (free) await begin(request);
    },
    retry: async () => {
      if (state.step === 'sendFailed') {
        run += 1;
        await send({ ...state.info, startedAt: deps.now() });
      } else if (state.step === 'loadFailed') {
        run += 1;
        await load(state.info, state.refs);
      } else if (state.step === 'failed' || (state.step === 'running' && state.stuck)) {
        // A failed job is final: trying again is a new one.
        await begin(state.info);
      }
    },
    forget: async () => {
      run += 1;
      set({ step: 'idle' });
      await deps.write(null);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
