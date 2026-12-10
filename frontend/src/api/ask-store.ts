// The question being asked about each book. It lives outside the screen: an answer can take
// minutes, and must not be lost (or asked for twice) because the user looked at a page.
// No Expo dependencies, so Node tests can run it; qa-session.ts makes the app's one.

import type { ApiError, ApiResult } from './envelope';
import type { QaAnswer, QaEntry } from './qa-data';
import type { Language } from './response-data';

export type AskState =
  | { step: 'idle' }
  | { step: 'asking'; question: string; startedAt: number }
  // unclear = the question may have been answered on the server; nobody knows.
  | { step: 'failed'; question: string; error: ApiError; unclear: boolean }
  // kept: whether it's in the server's history. 'no' = not something to keep (no answer), or
  // the server didn't say.
  | { step: 'answered'; entry: QaEntry; kept: 'yes' | 'no' | 'failed' };

export type AskStore = {
  get: (bookId: string) => AskState;
  /** Does nothing while a question about this book is being answered. */
  ask: (bookId: string, question: string, language: Language) => Promise<void>;
  /** Stops waiting. The server may still be answering; the typed question stays. */
  stop: (bookId: string) => void;
  /** The book was deleted: a late answer is thrown away, too. */
  drop: (bookId: string) => void;
  draft: (bookId: string) => string;
  setDraft: (bookId: string, text: string) => void;
  subscribe: (listener: () => void) => () => void;
};

type Deps = {
  send: (
    bookId: string,
    question: string,
    language: Language,
    signal: AbortSignal,
    requestId: string,
  ) => Promise<ApiResult<QaAnswer>>;
  /** The book's history may have changed. */
  onAnswered: (bookId: string) => void;
  newId: () => string;
  now: () => number;
};

const IDLE: AskState = { step: 'idle' };

export function createAskStore({ send, onAnswered, newId, now }: Deps): AskStore {
  const states = new Map<string, AskState>();
  const drafts = new Map<string, string>();
  // Sending the same question again keeps its ID: the server then gives the answer it already
  // has instead of making another one.
  const requests = new Map<string, { question: string; language: Language; id: string }>();
  const controllers = new Map<string, AbortController>();
  const listeners = new Set<() => void>();

  const changed = () => {
    for (const listener of listeners) listener();
  };
  const set = (bookId: string, state: AskState) => {
    states.set(bookId, state);
    changed();
  };
  const stop = (bookId: string) => {
    controllers.get(bookId)?.abort();
    controllers.delete(bookId);
  };

  return {
    get: (bookId) => states.get(bookId) ?? IDLE,
    ask: async (bookId, question, language) => {
      if (states.get(bookId)?.step === 'asking') return;
      const previous = requests.get(bookId);
      const isSame = previous?.question === question && previous.language === language;
      const request = isSame ? previous : { question, language, id: newId() };
      requests.set(bookId, request);
      const controller = new AbortController();
      controllers.set(bookId, controller);
      set(bookId, { step: 'asking', question, startedAt: now() });
      const result = await send(bookId, question, language, controller.signal, request.id);
      if (controller.signal.aborted) return;
      if (!result.ok) {
        const unclear = result.error.kind === 'network' || result.error.kind === 'timeout';
        // A refused ID would be refused every time; only an answer that may exist needs its ID.
        if (!unclear) requests.delete(bookId);
        set(bookId, { step: 'failed', question, error: result.error, unclear });
        return;
      }
      requests.delete(bookId);
      const answer = result.data;
      const historyId = answer.status === 'ok' ? answer.historyId : undefined;
      const entry: QaEntry = { id: historyId ?? request.id, question, askedAt: new Date(now()).toISOString(), answer };
      const kept = historyId === undefined ? 'no' : historyId === null ? 'failed' : 'yes';
      // "Not ready yet" isn't an answer: the question is still to be asked.
      if (answer.status !== 'index_pending' && drafts.get(bookId)?.trim() === question) drafts.delete(bookId);
      set(bookId, { step: 'answered', entry, kept });
      if (answer.status === 'ok') onAnswered(bookId);
    },
    stop: (bookId) => {
      stop(bookId);
      set(bookId, IDLE);
    },
    drop: (bookId) => {
      stop(bookId);
      drafts.delete(bookId);
      requests.delete(bookId);
      set(bookId, IDLE);
    },
    draft: (bookId) => drafts.get(bookId) ?? '',
    setDraft: (bookId, text) => {
      drafts.set(bookId, text);
      changed();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
