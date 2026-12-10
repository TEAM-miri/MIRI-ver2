// The app's one background indexer (indexer.ts), and a hook for screens that show its state.

import { useSyncExternalStore } from 'react';

import { USE_MOCK } from '@/config';

import { pagesKey } from './book-keys';
import { cache } from './cache';
import { createIndexer, type IndexState } from './indexer';
import { indexPage } from './qa';

export const pageIndexer = createIndexer({
  // Not cancellable: it goes on when the user leaves the screen.
  index: ({ bookId, pageId }) => indexPage(bookId, pageId, new AbortController().signal),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  // The server allows 5 AI requests a minute, and asks to wait when its queue is full.
  retryDelayMs: USE_MOCK ? 1_500 : 20_000,
  onChanged: (bookId) => cache.invalidate(pagesKey(bookId)),
});

/** What the indexer is doing, by page ID. */
export function useIndexStates(): ReadonlyMap<string, IndexState> {
  return useSyncExternalStore(pageIndexer.subscribe, pageIndexer.snapshot, pageIndexer.snapshot);
}
