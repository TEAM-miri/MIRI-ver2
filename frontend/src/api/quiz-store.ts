// The quiz being answered, from the first question to the server's confirmation. It lives
// outside the screen and on the phone, so leaving or restarting the app can't lose it or send
// it twice. No Expo dependencies, so Node tests can run it; quiz-session.ts makes the app's one.
//
// Sending: the submission ID is made once and stored before the first send. If the answer is
// unclear, the server is asked whether it was saved; sending again is only offered after it
// said no. "Done" needs the server's saved result.

import type { ApiError, ApiResult } from './envelope';
import {
  isComplete,
  matchesAttempt,
  newAttempt,
  type Quiz,
  type QuizAttempt,
  type QuizSubmission,
} from './quiz-data.ts';

export type QuizState =
  | { step: 'idle' }
  | { step: 'loading' }
  | { step: 'failed'; error: ApiError } // no questions
  | { step: 'notEnough'; noList: boolean } // too few words, or no saved list to take them from
  // resumed: it was already being answered earlier.
  | { step: 'answering'; attempt: QuizAttempt; resumed: boolean }
  | { step: 'submitting'; attempt: QuizAttempt; startedAt: number }
  | { step: 'checking'; attempt: QuizAttempt; startedAt: number }
  // Nobody knows yet whether it was saved: only checking again is possible.
  | { step: 'unclear'; attempt: QuizAttempt; error: ApiError }
  // The server said it isn't saved: sending again is safe (same ID).
  | { step: 'notSaved'; attempt: QuizAttempt }
  // The server refused it. canRetry = it may accept the same answers later (sign-in).
  | { step: 'refused'; attempt: QuizAttempt; error: ApiError; canRetry: boolean }
  | { step: 'done'; submission: QuizSubmission };

export type QuizStore = {
  get: () => QuizState;
  /** The screen was opened: continue what is there, or get questions about this book. */
  open: (bookId: string | null) => Promise<void>;
  answer: (questionId: string, choiceId: string) => void;
  submit: () => Promise<void>;
  check: () => Promise<void>;
  /**
   * Throws away the questions and gets new ones about the same book (a new quiz with a new ID). Not while it is
   * on its way. If it may be saved already, the screen asks first.
   */
  restart: () => Promise<void>;
  /** The result was shown: the next open() starts a new quiz. */
  finish: () => void;
  subscribe: (listener: () => void) => () => void;
};

type Deps = {
  load: (bookId: string | null) => Promise<ApiResult<Quiz>>;
  submit: (attempt: QuizAttempt, submissionId: string) => Promise<ApiResult<QuizSubmission>>;
  /** null = the attempt wasn't submitted. */
  check: (attemptId: string) => Promise<ApiResult<QuizSubmission | null>>;
  read: () => Promise<QuizAttempt | undefined>;
  write: (attempt: QuizAttempt | null) => Promise<void>;
  onSaved: (submission: QuizSubmission) => void;
  newId: () => string;
  now: () => number;
  mismatch: () => ApiError;
};

export function createQuizStore(deps: Deps): QuizStore {
  let state: QuizState = { step: 'idle' };
  const listeners = new Set<() => void>();

  function set(next: QuizState) {
    state = next;
    for (const listener of listeners) listener();
  }

  async function load(bookId: string | null) {
    set({ step: 'loading' });
    const result = await deps.load(bookId);
    if (!result.ok) set({ step: 'failed', error: result.error });
    else if (result.data.status !== 'ok') set({ step: 'notEnough', noList: result.data.status === 'no_word_list' });
    else {
      const attempt = newAttempt(result.data);
      set({ step: 'answering', attempt, resumed: false });
      await deps.write(attempt);
    }
  }

  async function saved(submission: QuizSubmission, attempt: QuizAttempt) {
    if (!matchesAttempt(submission, attempt)) {
      // The server holds other answers for this quiz: what the user answered isn't saved, and
      // sending it again can't change that.
      set({ step: 'refused', attempt, error: deps.mismatch(), canRetry: false });
      return;
    }
    await deps.write(null);
    deps.onSaved(submission);
    set({ step: 'done', submission });
  }

  async function check(attempt: QuizAttempt) {
    set({ step: 'checking', attempt, startedAt: deps.now() });
    const result = await deps.check(attempt.attemptId);
    // The quiz itself is gone (its book was deleted).
    if (!result.ok && result.error.kind === 'notFound') set({ step: 'refused', attempt, error: result.error, canRetry: false });
    else if (!result.ok) set({ step: 'unclear', attempt, error: result.error });
    else if (result.data === null) set({ step: 'notSaved', attempt });
    else await saved(result.data, attempt);
  }

  return {
    get: () => state,
    open: async (bookId) => {
      // 'done': saved while the screen was closed; the screen shows the result first.
      if (state.step === 'idle') {
        set({ step: 'loading' });
        const stored = await deps.read();
        if (!stored) await load(bookId);
        else if (stored.sent) await check(stored);
        else set({ step: 'answering', attempt: stored, resumed: true });
      } else if (state.step === 'failed' || state.step === 'notEnough') {
        await load(bookId);
      } else if (state.step === 'answering') {
        set({ ...state, resumed: true });
      }
    },
    answer: (questionId, choiceId) => {
      if (state.step !== 'answering') return; // locked once it's on its way
      const question = state.attempt.questions.find((item) => item.id === questionId);
      if (!question?.choices.some((choice) => choice.id === choiceId)) return;
      const attempt = { ...state.attempt, answers: { ...state.attempt.answers, [questionId]: choiceId } };
      set({ ...state, attempt });
      void deps.write(attempt);
    },
    submit: async () => {
      const allowed =
        state.step === 'answering' || state.step === 'notSaved' || (state.step === 'refused' && state.canRetry);
      if (!allowed || !('attempt' in state) || !isComplete(state.attempt)) return;
      const submissionId = state.attempt.submissionId ?? deps.newId();
      const attempt: QuizAttempt = { ...state.attempt, submissionId, sent: true };
      set({ step: 'submitting', attempt, startedAt: deps.now() });
      await deps.write(attempt); // before sending: a restart must find the same ID
      const result = await deps.submit(attempt, submissionId);
      if (result.ok) {
        await saved(result.data, attempt);
        return;
      }
      const { kind } = result.error;
      if (kind === 'auth') set({ step: 'refused', attempt, error: result.error, canRetry: true });
      else if (kind === 'invalid' || kind === 'notFound') {
        set({ step: 'refused', attempt, error: result.error, canRetry: false });
      } else await check(attempt); // also a conflict: it says the quiz was submitted before
    },
    check: async () => {
      if (state.step === 'unclear') await check(state.attempt);
    },
    restart: async () => {
      const allowed =
        state.step === 'answering' ||
        state.step === 'unclear' ||
        state.step === 'notSaved' ||
        (state.step === 'refused' && !state.canRetry);
      if (!allowed || !('attempt' in state)) return;
      const { bookId } = state.attempt;
      set({ step: 'loading' });
      await deps.write(null);
      await load(bookId);
    },
    finish: () => {
      if (state.step === 'done') set({ step: 'idle' });
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
