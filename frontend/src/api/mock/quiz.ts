// Fake quiz endpoints (FE-06), as in the backend's V2_API_HANDOFF.md. Rows, grading and review
// dates follow get_quiz and submit_quiz (quiz_jobs.sql). Kept in the phone's storage, so saved
// results are still there after an app restart.

import AsyncStorage from '@react-native-async-storage/async-storage';

import { errorBody, networkError, never, ok, scenarioGroup, wait, type MockRoute, type RawResponse } from './core';
import { addEvent, dueWords, latestEvent, savedWords } from './study';

export type MockQuizScenario =
  | 'quiz-ok'
  | 'quiz-few'
  | 'quiz-load-fail'
  | 'quiz-no-key'
  | 'quiz-slow'
  | 'quiz-lost'
  | 'quiz-not-saved'
  | 'quiz-timeout-saved'
  | 'quiz-offline'
  | 'quiz-refused'
  | 'quiz-conflict'
  | 'quiz-gone'
  | 'quiz-expired'
  | 'quiz-odd-grade'
  | 'quiz-no-dates';

export const quiz = scenarioGroup<MockQuizScenario>('quiz', 'MOCK · 퀴즈', [
  { id: 'quiz-ok', label: '성공' },
  { id: 'quiz-few', label: '단어 부족' },
  { id: 'quiz-load-fail', label: '문제 실패' },
  // The server's secret key isn't set up yet.
  { id: 'quiz-no-key', label: '서버 키 없음' },
  { id: 'quiz-slow', label: '제출 느림' },
  // Saved, but the answer to the submission never arrives.
  { id: 'quiz-lost', label: '응답 유실' },
  // Not saved (503).
  { id: 'quiz-not-saved', label: '저장 실패' },
  // Saved, but the server never answers the submission.
  { id: 'quiz-timeout-saved', label: '타임아웃' },
  // Not saved, and asking whether it was saved fails too.
  { id: 'quiz-offline', label: '확인도 실패' },
  { id: 'quiz-refused', label: '제출 거부' },
  // Saved before, with other answers.
  { id: 'quiz-conflict', label: '이미 제출됨' },
  // The book, and the quiz with it, was deleted meanwhile.
  { id: 'quiz-gone', label: '퀴즈 없음' },
  { id: 'quiz-expired', label: '세션 만료' },
  // A grade that contradicts itself.
  { id: 'quiz-odd-grade', label: '이상한 채점' },
  // The next review dates can't be loaded.
  { id: 'quiz-no-dates', label: '복습일 실패' },
]);

// What the real server keeps: the app never sees correct_choice_id before the submission.
type Question = {
  question_id: string;
  word_id: number;
  prompt: string;
  choices: { id: string; text: string }[];
  correct_choice_id: string;
  selected_choice_id: string | null;
};
type Attempt = {
  id: string;
  book_id: string;
  created_at: string;
  submission_id: string | null;
  submitted_at: string | null;
  questions: Question[];
};

let attempts: Attempt[] = [];
// Review stage per word (0–4).
let stages: Record<string, number> = {};

const STORAGE_KEY = 'miri.mock.quizAttempts';
let loaded: Promise<void> | undefined;

function load(): Promise<void> {
  loaded ??= (async () => {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      ({ attempts, stages } = JSON.parse(raw));
      const answered = attempts.filter((attempt) => attempt.submitted_at !== null);
      stages = {};
      for (const attempt of answered) record(attempt);
    } catch {
      // Starts empty.
    }
  })();
  return loaded;
}

async function store() {
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify({ attempts, stages }));
  } catch {
    // Only lives until reload.
  }
}

// review_interval(): wrong → 1 day; right → 1 / 3 / 7 / 14 days.
const DAYS = [1, 1, 3, 7, 14];

// The answers become learning history, so reviews and recommendations change.
function record(attempt: Attempt) {
  const at = attempt.submitted_at as string;
  for (const question of attempt.questions) {
    const right = question.selected_choice_id === question.correct_choice_id;
    const stage = right ? Math.min((stages[question.word_id] ?? 0) + 1, 4) : 0;
    stages[question.word_id] = stage;
    addEvent(question.word_id, right, at, new Date(Date.parse(at) + DAYS[stage] * 86_400_000).toISOString());
  }
}

const randomId = () => `q-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;

function shuffled<T>(list: readonly T[]): T[] {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/** Due words first, then the others; 4 choices each. */
function makeAttempt(bookId: string, count: number): Attempt | null {
  const words = savedWords();
  if (words.length < 4) return null;
  const due = new Set(dueWords().map((word) => word.word_id));
  const order = [...words.filter((word) => due.has(word.word_id)), ...words.filter((word) => !due.has(word.word_id))];
  const questions = order.slice(0, count).map((word): Question => {
    const correct = { id: randomId(), text: word.meaning };
    const wrong = shuffled(words.filter((other) => other.word_id !== word.word_id && other.meaning !== word.meaning))
      .slice(0, 3)
      .map((other) => ({ id: randomId(), text: other.meaning }));
    return {
      question_id: randomId(),
      word_id: word.word_id,
      prompt: `${word.lemma}\n${word.example}`,
      choices: shuffled([correct, ...wrong]),
      correct_choice_id: correct.id,
      selected_choice_id: null,
    };
  });
  return { id: randomId(), book_id: bookId, created_at: new Date().toISOString(), submission_id: null, submitted_at: null, questions };
}

// What the app gets to see. 'quiz-odd-grade': a right answer marked wrong and the reverse.
function grade(question: Question) {
  const right = question.selected_choice_id === question.correct_choice_id;
  return {
    selected_choice_id: question.selected_choice_id,
    correct_choice_id: question.correct_choice_id,
    is_correct: quiz.get() === 'quiz-odd-grade' ? !right : right,
  };
}

/** get_quiz rows. */
function rows(attempt: Attempt) {
  const submitted = attempt.submitted_at !== null;
  return attempt.questions.map((question, index) => ({
    attempt_id: attempt.id,
    book_id: attempt.book_id,
    attempt_status: submitted ? 'submitted' : 'open',
    question_id: question.question_id,
    question_no: index + 1,
    word_id: question.word_id,
    prompt: question.prompt,
    choices: question.choices,
    ...(submitted ? grade(question) : { selected_choice_id: null, correct_choice_id: null, is_correct: null }),
  }));
}

const status = (code: number, detail: string): RawResponse => ({ status: code, bodyText: errorBody(detail) });
const dbDown = status(503, 'DB 응답 시간이 초과되었거나 연결에 실패했습니다.');
const expired = status(401, '로그인이 필요하거나 토큰이 만료되었습니다.');
const notFound = status(404, '요청한 데이터를 찾을 수 없습니다.');

const REQUIRED = ['book_id', 'meaning_language', 'level', 'llm_model', 'prompt_version', 'requested_count'];

export const quizRoutes: MockRoute[] = [
  {
    method: 'POST',
    pattern: /^\/api\/v1\/quiz$/,
    handle: async ({ body, signal }) => {
      await wait(700, signal);
      await load();
      if (quiz.get() === 'quiz-load-fail') return dbDown;
      if (quiz.get() === 'quiz-no-key') return status(503, 'QUIZ_SERVER_KEY_NOT_CONFIGURED');
      if (quiz.get() === 'quiz-expired') return expired;
      if (REQUIRED.some((field) => body[field] === undefined)) return status(422, '퀴즈 설정이 올바르지 않습니다.');
      const attempt = quiz.get() === 'quiz-few' ? null : makeAttempt(String(body.book_id), Number(body.question_count ?? 5));
      if (!attempt) return ok({ status: 'not_enough_words', questions: [] });
      attempts.push(attempt);
      await store();
      return ok({ attempt_id: attempt.id, questions: rows(attempt) });
    },
  },
  {
    method: 'POST',
    pattern: /^\/api\/v1\/quiz\/([^/]+)\/submissions$/,
    handle: async ({ body, match, signal }) => {
      const id = String(body.submission_id);
      console.info(`[mock] quiz submit ${id}`);
      await load();
      const scenario = quiz.get();
      await wait(scenario === 'quiz-slow' ? 2800 : 900, signal);
      const attempt = attempts.find((item) => item.id === decodeURIComponent(match[1]));
      if (scenario === 'quiz-expired') return expired;
      if (scenario === 'quiz-refused') return status(422, '퀴즈 답안이 올바르지 않습니다.');
      if (scenario === 'quiz-not-saved') return dbDown;
      if (scenario === 'quiz-offline') throw networkError();
      if (scenario === 'quiz-gone' || !attempt) return notFound;
      const answers = body.answers as { question_id: string; selected_choice_id: string | null }[];
      if (scenario === 'quiz-conflict') {
        // Someone already submitted this attempt, skipping everything.
        attempt.submission_id ??= randomId();
        attempt.submitted_at ??= new Date().toISOString();
        await store();
        return status(409, 'ALREADY_ANSWERED');
      }
      // The same ID again: the saved result, nothing is stored twice.
      const isNew = attempt.submitted_at === null;
      if (!isNew && attempt.submission_id !== id) return status(409, 'ALREADY_ANSWERED');
      if (isNew) {
        const complete =
          answers.length === attempt.questions.length &&
          attempt.questions.every((question) => {
            const choice = answers.find((item) => item.question_id === question.question_id)?.selected_choice_id;
            return choice === null || question.choices.some((item) => item.id === choice);
          });
        if (!complete) return status(422, '퀴즈 답안이 올바르지 않습니다.');
        for (const question of attempt.questions) {
          question.selected_choice_id =
            answers.find((item) => item.question_id === question.question_id)?.selected_choice_id ?? null;
        }
        attempt.submission_id = id;
        attempt.submitted_at = new Date().toISOString();
        record(attempt);
        console.info(`[mock] quiz saved ${id}`);
        await store();
      }
      if (scenario === 'quiz-lost') throw networkError();
      if (scenario === 'quiz-timeout-saved') await never(signal);
      const results = attempt.questions.map((question) => ({
        question_id: question.question_id,
        word_id: question.word_id,
        ...grade(question),
        correct_count: attempt.questions.filter((item) => item.selected_choice_id === item.correct_choice_id).length,
        question_count: attempt.questions.length,
        is_new: isNew,
      }));
      return ok({ attempt_id: attempt.id, submission_id: id, results });
    },
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/quiz-attempts$/,
    handle: async ({ signal }) => {
      await wait(500, signal);
      await load();
      if (quiz.get() === 'quiz-load-fail') return dbDown;
      if (quiz.get() === 'quiz-expired') return expired;
      return ok({
        attempts: attempts.map((attempt) => ({
          id: attempt.id,
          book_id: attempt.book_id,
          status: attempt.submitted_at ? 'submitted' : 'open',
          question_count: attempt.questions.length,
          correct_count: attempt.submitted_at
            ? attempt.questions.filter((item) => item.selected_choice_id === item.correct_choice_id).length
            : null,
          submission_id: attempt.submission_id,
          created_at: attempt.created_at,
          submitted_at: attempt.submitted_at,
        })),
        limit: 100,
        offset: 0,
      });
    },
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/quiz\/([^/]+)$/,
    handle: async ({ match, signal }) => {
      console.info(`[mock] quiz check ${match[1]}`);
      await wait(600, signal);
      await load();
      if (quiz.get() === 'quiz-offline') throw networkError();
      if (quiz.get() === 'quiz-load-fail') return dbDown;
      const attempt = attempts.find((item) => item.id === decodeURIComponent(match[1]));
      if (quiz.get() === 'quiz-gone' || !attempt) return notFound;
      return ok({ attempt_id: attempt.id, questions: rows(attempt) });
    },
  },
];

/** user_words rows (quiz.ts). */
export async function mockReviewDateRows(wordIds: string[], signal: AbortSignal): Promise<unknown> {
  await wait(300, signal);
  if (quiz.get() === 'quiz-no-dates') throw new Error('MOCK_DB_UNAVAILABLE');
  await load();
  return wordIds.flatMap((id) => {
    const latest = latestEvent(Number(id));
    return latest ? [{ word_id: Number(id), next_review_at: new Date(latest.next_review_at).toISOString() }] : [];
  });
}
