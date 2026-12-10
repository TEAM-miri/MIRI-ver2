// Prepares pages for questions in the background, one at a time (the AI handles one request
// at a time). Never blocks a screen. Kept in memory: if the app closes, the page simply stays
// "not ready" and can be prepared from the book's page list.
// No Expo dependencies, so Node tests can run it; page-indexer.ts makes the app's one.

import type { ApiError, ApiResult } from './envelope';

export type IndexJob = { bookId: string; pageId: string };

// Only what this app is doing right now; whether a page is ready comes from the server.
export type IndexState =
  | { step: 'waiting' }
  | { step: 'running' }
  | { step: 'failed'; error: ApiError; canRetry: boolean };

export type Indexer = {
  enqueue: (...jobs: IndexJob[]) => void;
  /** Forgets pages that were replaced or deleted. */
  drop: (pageIds: readonly string[]) => void;
  dropBook: (bookId: string) => void;
  /** The current states by page ID; a new object after every change. */
  snapshot: () => ReadonlyMap<string, IndexState>;
  subscribe: (listener: () => void) => () => void;
};

type Deps = {
  index: (job: IndexJob) => Promise<ApiResult<true>>;
  wait: (ms: number) => Promise<void>;
  retryDelayMs: number;
  /** The server's page list may be different now. */
  onChanged: (bookId: string) => void;
};

// The AI was busy, or the answer got lost: one more try later can help, and is safe.
const RETRY_KINDS: readonly string[] = ['busy', 'network', 'timeout'];

export function createIndexer({ index, wait, retryDelayMs, onChanged }: Deps): Indexer {
  let states: ReadonlyMap<string, IndexState> = new Map();
  let queue: IndexJob[] = [];
  let current: IndexJob | null = null;
  let working = false;
  const listeners = new Set<() => void>();

  function setState(pageId: string, state: IndexState | null) {
    const next = new Map(states);
    if (state) next.set(pageId, state);
    else next.delete(pageId);
    states = next;
    for (const listener of listeners) listener();
  }

  async function work() {
    if (working) return;
    working = true;
    for (let job = queue.shift(); job; job = queue.shift()) {
      current = job;
      await run(job);
      current = null;
    }
    working = false;
  }

  // True while nobody dropped the job that is being worked on.
  const wanted = (job: IndexJob) => current === job && states.has(job.pageId);

  async function run(job: IndexJob) {
    setState(job.pageId, { step: 'running' });
    let result = await index(job);
    if (!result.ok && RETRY_KINDS.includes(result.error.kind) && wanted(job)) {
      setState(job.pageId, { step: 'waiting' });
      await wait(retryDelayMs);
      if (!wanted(job)) return;
      setState(job.pageId, { step: 'running' });
      result = await index(job);
    }
    if (!wanted(job)) return;
    if (result.ok || result.error.kind === 'conflict' || result.error.kind === 'notFound') {
      // conflict = the page has a newer text; notFound = it's gone. Either way this version
      // doesn't need preparing any more, and the list is out of date.
      setState(job.pageId, null);
      onChanged(job.bookId);
      return;
    }
    // 422: the page's paragraphs are too long or too many. Trying again can't change that.
    setState(job.pageId, { step: 'failed', error: result.error, canRetry: result.error.kind !== 'invalid' });
  }

  function forget(gone: (job: IndexJob) => boolean, pageIds: readonly string[]) {
    queue = queue.filter((job) => !gone(job));
    for (const pageId of pageIds) if (states.has(pageId)) setState(pageId, null);
  }

  // Which book each page with a state belongs to, for dropBook().
  const books = new Map<string, string>();

  return {
    enqueue: (...jobs) => {
      for (const job of jobs) {
        const step = states.get(job.pageId)?.step;
        if (step === 'waiting' || step === 'running') continue; // already on its way
        books.set(job.pageId, job.bookId);
        queue.push(job);
        setState(job.pageId, { step: 'waiting' });
      }
      void work();
    },
    drop: (pageIds) => forget((job) => pageIds.includes(job.pageId), pageIds),
    dropBook: (bookId) =>
      forget((job) => job.bookId === bookId, [...states.keys()].filter((pageId) => books.get(pageId) === bookId)),
    snapshot: () => states,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
