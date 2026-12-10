// The app's one job store (job-store.ts), kept on the phone, and a hook for screens.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSyncExternalStore } from 'react';

import { USE_MOCK } from '@/config';

import { PAGES_PREFIX } from './book-keys';
import { cache } from './cache';
import { createJobStore, type JobState } from './job-store';
import { createJob, findJob, getJob, loadJobResult, preparePhoto } from './jobs';
import { parseJobInfo, type JobInfo } from './jobs-data';
import { pageIndexer } from './page-indexer';
import { newRequestId } from './request-id';

const STORAGE_KEY = 'miri.job';

// One write at a time, in order: a late older write must not replace a newer one.
let pending: Promise<void> = Promise.resolve();

function write(info: JobInfo | null): Promise<void> {
  pending = pending.then(async () => {
    try {
      if (info) await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(info));
      else await AsyncStorage.removeItem(STORAGE_KEY);
    } catch {
      // No storage (e.g. a private browser window): it's only followed while the app is open.
    }
  });
  return pending;
}

async function read(): Promise<JobInfo | undefined> {
  await pending;
  try {
    return parseJobInfo(await AsyncStorage.getItem(STORAGE_KEY));
  } catch {
    return undefined;
  }
}

export const jobStore = createJobStore({
  prepare: preparePhoto,
  create: createJob,
  find: findJob,
  check: getJob,
  load: loadJobResult,
  read,
  write,
  onStored: (info, refs) => {
    cache.invalidate(PAGES_PREFIX);
    // The job prepares the page for questions itself; if that part failed, the app does.
    if (refs && !refs.indexed) pageIndexer.enqueue({ bookId: info.bookId, pageId: refs.pageId });
  },
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  newId: newRequestId,
  now: () => Date.now(),
  pollMs: USE_MOCK ? 700 : 3_000,
});

export function useJob(): JobState {
  return useSyncExternalStore(jobStore.subscribe, jobStore.get, jobStore.get);
}
