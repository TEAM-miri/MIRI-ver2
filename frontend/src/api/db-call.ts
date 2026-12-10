// Running Supabase requests made with the user's own login (row-level security returns only
// their rows). Used by saved.ts and settings.ts. Like json-api.ts, a call returns
// `{ ok, data }` or `{ ok: false, error }` and never throws.

import { currentStrings } from '@/strings';

import { apiFailure, type ApiResult } from './envelope';

// Each Supabase request also has its own 15-second limit (auth.ts).
const TIMEOUT_MS = 20_000;

/** A Supabase request's data, or a thrown error (handled in runDb()). */
export async function dbQuery(request: PromiseLike<{ data: unknown; error: unknown }>): Promise<unknown> {
  const { data, error } = await request;
  if (error) throw new Error('DB_READ_FAILED');
  return data;
}

/**
 * Runs one request with a timeout and the caller's cancel signal, and turns every outcome
 * into a result. `read` returns undefined when the rows aren't shaped as expected.
 * `failedMessage` is shown when the database answers with an error.
 */
export async function runDb<T>(
  signal: AbortSignal,
  read: (abort: AbortSignal) => Promise<T | undefined>,
  failedMessage: string,
): Promise<ApiResult<T>> {
  if (signal.aborted) return apiFailure('cancelled', '');
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, TIMEOUT_MS);
  const onCancel = () => controller.abort();
  signal.addEventListener('abort', onCancel);

  try {
    const data = await read(controller.signal);
    if (signal.aborted) return apiFailure('cancelled', '');
    if (timedOut) return apiFailure('timeout', currentStrings().errors.timeout);
    return data === undefined ? apiFailure('server', failedMessage) : { ok: true, data };
  } catch (error) {
    if (signal.aborted) return apiFailure('cancelled', '');
    if (timedOut) return apiFailure('timeout', currentStrings().errors.timeout);
    const message = error instanceof Error ? error.message : '';
    if (message === 'AUTH_FAILED' || message === 'AUTH_CONFIG') return apiFailure('auth', currentStrings().errors.auth);
    if (message === 'DB_READ_FAILED' || message === 'MOCK_DB_UNAVAILABLE') return apiFailure('busy', failedMessage);
    return apiFailure('network', currentStrings().errors.network);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onCancel);
  }
}
