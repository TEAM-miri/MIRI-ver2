// A small in-memory cache of server answers, keyed by path (e.g. "/api/v1/books").
// Lists show their last answer right away and reload in the background. After a change the
// server confirmed (delete, text edit), the service calls invalidate() so every screen that
// showed the old data drops it and loads again (spec FE-07: "disappears from cached screens").
// No Expo dependencies, so Node tests can run it.

// dropped: load it again. changed: use the new value (mutate).
type CacheEvent = 'dropped' | 'changed';
type Listener = (key: string, event: CacheEvent) => void;

export type Cache = {
  get: <T>(key: string) => T | undefined;
  set: (key: string, value: unknown) => void;
  /** Drops every entry whose key starts with one of the prefixes, and tells subscribers. */
  invalidate: (...prefixes: string[]) => void;
  /**
   * Changes a stored entry, e.g. takes a deleted item out of a list, so it's gone right away
   * and stays gone even if loading the list again fails. Does nothing without an entry.
   */
  mutate: <T>(key: string, change: (old: T) => T) => void;
  /** Called with each dropped or changed key. Returns the unsubscribe function. */
  subscribe: (listener: Listener) => () => void;
};

export function createCache(): Cache {
  const store = new Map<string, unknown>();
  const listeners = new Set<Listener>();
  return {
    get: <T>(key: string) => store.get(key) as T | undefined,
    set: (key, value) => {
      store.set(key, value);
    },
    invalidate: (...prefixes) => {
      for (const key of [...store.keys()]) {
        if (!prefixes.some((prefix) => key.startsWith(prefix))) continue;
        store.delete(key);
        for (const listener of listeners) listener(key, 'dropped');
      }
    },
    mutate: <T>(key: string, change: (old: T) => T) => {
      if (store.get(key) === undefined) return;
      store.set(key, change(store.get(key) as T));
      for (const listener of listeners) listener(key, 'changed');
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The app's one cache. Nothing is kept across restarts. */
export const cache = createCache();
