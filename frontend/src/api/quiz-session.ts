// The app's one quiz store (quiz-store.ts), kept on the phone, and a hook for the screen.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSyncExternalStore } from 'react';

import { currentStrings } from '@/strings';

import { LEARNING_PREFIX } from './book-keys';
import { cache } from './cache';
import { attemptKey, checkAttempt, getQuiz, QUIZ_HISTORY_KEY, submitQuiz } from './quiz';
import { parseAttempt, type QuizAttempt } from './quiz-data';
import { createQuizStore, type QuizState } from './quiz-store';
import { newRequestId } from './request-id';

const STORAGE_KEY = 'miri.quiz';

// One write at a time, in order: a late older write must not replace a newer one.
let pending: Promise<void> = Promise.resolve();

function write(attempt: QuizAttempt | null): Promise<void> {
  pending = pending.then(async () => {
    try {
      if (attempt) await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(attempt));
      else await AsyncStorage.removeItem(STORAGE_KEY);
    } catch {
      // No storage (e.g. a private browser window): the quiz only lives while the app is open.
    }
  });
  return pending;
}

async function read(): Promise<QuizAttempt | undefined> {
  await pending;
  try {
    return parseAttempt(await AsyncStorage.getItem(STORAGE_KEY));
  } catch {
    return undefined;
  }
}

export const quizStore = createQuizStore({
  load: getQuiz,
  submit: submitQuiz,
  check: (attemptId) => checkAttempt(attemptId),
  read,
  write,
  onSaved: (submission) => {
    cache.set(attemptKey(submission.id), submission);
    // Reviews and recommendations changed, and there's one more saved quiz.
    cache.invalidate(LEARNING_PREFIX, QUIZ_HISTORY_KEY);
  },
  newId: newRequestId,
  now: () => Date.now(),
  mismatch: () => ({ kind: 'server', message: currentStrings().quiz.mismatch }),
});

export function useQuiz(): QuizState {
  return useSyncExternalStore(quizStore.subscribe, quizStore.get, quizStore.get);
}
