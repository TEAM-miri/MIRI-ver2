// Deleting something so that "deleted" is only reported when the server confirmed it (FE-07).
// No Expo dependencies, so Node tests can run it.

import { apiFailure, type ApiResult } from './envelope.ts';

/**
 * @param remove         deletes, and answers how many rows were really deleted
 * @param countLeft      how many rows are still there
 * @param failedMessage  shown when the server answered but deleted nothing
 *
 * A database that refuses a delete can answer "success, 0 rows", and a lost answer says nothing
 * about what happened. Both are settled by looking: deleted only if nothing is left. If that
 * can't be checked either, it counts as failed.
 */
export async function confirmDelete(
  remove: () => Promise<ApiResult<number>>,
  countLeft: () => Promise<ApiResult<number>>,
  failedMessage: string,
): Promise<ApiResult<true>> {
  const removed = await remove();
  if (removed.ok && removed.data > 0) return { ok: true, data: true };
  // Nothing was sent, or it was sent without a valid sign-in: nothing to look for.
  if (!removed.ok && (removed.error.kind === 'cancelled' || removed.error.kind === 'auth')) return removed;
  const left = await countLeft();
  if (left.ok && left.data === 0) return { ok: true, data: true };
  return removed.ok ? apiFailure('server', failedMessage) : removed;
}
