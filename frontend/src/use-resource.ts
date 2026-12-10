// Loading something from a service for a screen: shows the cached answer right away (cache.ts),
// loads a fresh one, and loads again when the cache entry is invalidated.

import { useCallback, useEffect, useState } from 'react';

import { cache } from '@/api/cache';
import type { ApiError, ApiResult } from '@/api/envelope';

export type Resource<T> = {
  // The last answer, also while a new one loads or after a reload failed.
  data: T | undefined;
  error: ApiError | null;
  loading: boolean;
  reload: () => void;
};

type Finished = { key: string; version: number; data?: unknown; error: ApiError | null };

/**
 * @param key   the cache key, or null when there is nothing to load yet
 * @param load  must be stable for one key (a module function, or useCallback)
 */
export function useResource<T>(
  key: string | null,
  load: (signal: AbortSignal) => Promise<ApiResult<T>>,
): Resource<T> {
  const [version, setVersion] = useState(0);
  const [finished, setFinished] = useState<Finished | null>(null);
  const reload = useCallback(() => setVersion((current) => current + 1), []);

  useEffect(() => {
    if (key === null) return;
    const controller = new AbortController();
    load(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) {
        cache.set(key, result.data);
        setFinished({ key, version, data: result.data, error: null });
      } else if (result.error.kind !== 'cancelled') {
        // Keep showing the last answer for this key, if there was one. But what the server says
        // no longer exists must not stay on screen.
        const gone = result.error.kind === 'notFound';
        if (gone) cache.set(key, undefined);
        setFinished((old) => ({
          key,
          version,
          data: gone ? undefined : old?.key === key ? old.data : cache.get(key),
          error: result.error,
        }));
      }
    });
    return () => controller.abort();
  }, [key, load, version]);

  useEffect(
    () =>
      cache.subscribe((changedKey, event) => {
        if (key === null || changedKey !== key) return;
        // Show the new value now; version -1 = a fresh load is still on its way. Reloading also
        // cancels a load that started before the change and would bring the old value back.
        if (event === 'changed') setFinished({ key, version: -1, data: cache.get(key), error: null });
        reload();
      }),
    [key, reload],
  );

  const current = finished !== null && finished.key === key ? finished : null;
  const data = current ? current.data : key === null ? undefined : cache.get<T>(key);
  const loading = key !== null && current?.version !== version;
  return { data: data as T | undefined, error: loading ? null : (current?.error ?? null), loading, reload };
}
