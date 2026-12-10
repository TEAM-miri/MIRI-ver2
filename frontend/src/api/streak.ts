// The study streak (FE-05). Like the other services, it returns `{ ok, data }` or
// `{ ok: false, error }` and never throws.

import { requestJson, type ApiResult } from './json-api';
import { toStreak, type StudyStreak } from './streak-data';

const TIMEOUT_MS = 20_000;

// invalidate('learning:') drops it, e.g. after a quiz was saved.
export const STREAK_KEY = 'learning:streak';

export function getStudyStreak(signal: AbortSignal): Promise<ApiResult<StudyStreak>> {
  return requestJson({ method: 'GET', path: '/api/v1/study/streak', parse: toStreak, signal, timeoutMs: TIMEOUT_MS });
}
