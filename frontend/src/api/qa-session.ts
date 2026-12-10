// The app's one ask store (ask-store.ts), and hooks for screens.

import { useSyncExternalStore } from 'react';

import { createAskStore, type AskState } from './ask-store';
import { askBook } from './qa';
import { refreshHistory } from './qa-history';
import { newRequestId } from './request-id';

export const askStore = createAskStore({
  send: askBook,
  onAnswered: refreshHistory,
  newId: newRequestId,
  now: () => Date.now(),
});

export function useAskState(bookId: string): AskState {
  const get = () => askStore.get(bookId);
  return useSyncExternalStore(askStore.subscribe, get, get);
}

export function useQuestionDraft(bookId: string): string {
  const get = () => askStore.draft(bookId);
  return useSyncExternalStore(askStore.subscribe, get, get);
}
