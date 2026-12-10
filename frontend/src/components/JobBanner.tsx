// On Home: the analysis that goes on without its screen, or its result (job-store.ts).

import { router } from 'expo-router';
import { useEffect } from 'react';

import { jobStore, useJob } from '@/api/job-session';
import { JOBS_READY } from '@/config';
import { useStrings } from '@/language';
import { useTapLock } from '@/use-tap-lock';

import { Banner } from './status/Banner';

export function JobBanner() {
  const strings = useStrings();
  const state = useJob();
  const once = useTapLock();

  // Follows what was there before the app was closed.
  useEffect(() => {
    if (JOBS_READY) void jobStore.restore();
  }, []);

  if (!JOBS_READY || state.step === 'idle') return null;

  const page = strings.results.page(state.info.bookTitle, state.info.pageNumber);
  const failed = state.step === 'failed' || state.step === 'sendFailed' || state.step === 'loadFailed';
  const done = state.step === 'done';
  const doneMessage = done && !state.result.listId ? strings.job.homeDoneEmpty(page) : strings.job.homeDone(page);
  return (
    <Banner
      tone={failed ? 'warning' : 'info'}
      message={failed ? strings.job.homeFailed(page) : done ? doneMessage : strings.job.homeRunning(page)}
      action={{
        label: failed ? strings.job.homeShowFailed : done ? strings.job.homeShowDone : strings.job.homeShowRunning,
        onPress: () => once(() => router.push({ pathname: '/analyzing', params: { job: '1' } })),
      }}
    />
  );
}
