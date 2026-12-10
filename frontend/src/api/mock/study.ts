// Fake recommendations, due reviews and the study streak (FE-05). The ranking and the Korean reasons are the AI
// function's (ai/recommend_ai.py), over the mock's saved lists. `events` is the user's answer
// history; the quiz mock adds to it, so the lists change after a quiz.

import { savedLists } from './db';
import { errorBody, networkError, ok, scenarioGroup, wait, type MockRoute, type RawResponse } from './core';

export type MockStudyScenario =
  | 'study-ok'
  | 'study-first'
  | 'study-no-lists'
  | 'study-none-due'
  | 'study-odd-reason'
  | 'study-slow'
  | 'study-recs-fail'
  | 'study-due-fail'
  | 'study-streak-fail'
  | 'study-expired'
  | 'study-network';

export const study = scenarioGroup<MockStudyScenario>('study', 'MOCK · 학습', [
  { id: 'study-ok', label: '기록 있음' },
  // Nothing answered yet: default recommendations.
  { id: 'study-first', label: '처음' },
  { id: 'study-no-lists', label: '단어장 없음' },
  { id: 'study-none-due', label: '복습 없음' },
  // A reason the app doesn't know.
  { id: 'study-odd-reason', label: '모르는 이유' },
  { id: 'study-slow', label: '느림' },
  { id: 'study-recs-fail', label: '추천 실패' },
  { id: 'study-due-fail', label: '복습 실패' },
  { id: 'study-streak-fail', label: '연속일 실패' },
  { id: 'study-expired', label: '세션 만료' },
  { id: 'study-network', label: '네트워크' },
]);

// Like words.id: one number per word.
// Made from the word itself, so it's the same after an app restart.
function wordId(lemma: string): number {
  return [...lemma].reduce((sum, char) => (sum * 31 + (char.codePointAt(0) ?? 0)) % 1_000_003, 7);
}

export type SavedWord = {
  word_id: number;
  lemma: string;
  level: string;
  meaning: string;
  example: string;
  rows: Record<string, unknown>[]; // vocab_entries rows
};

/** Every word in the saved lists, once, in list order. */
export function savedWords(): SavedWord[] {
  const words = new Map<number, SavedWord>();
  for (const [listId, list] of savedLists()) {
    list.entries.forEach((entry, index) => {
      const lemma = String(entry.lemma);
      const id = wordId(lemma);
      const row = {
        surface_form: entry.surface_form,
        context_meaning: entry.context_meaning,
        example_sentence: entry.example_sentence,
        words: { lemma, reading: entry.reading ?? null },
        vocab_lists: { id: listId, title: list.title, saved_at: list.savedAt, page_id: list.pageId },
      };
      const known = words.get(id);
      if (known) known.rows.push(row);
      else {
        words.set(id, {
          word_id: id,
          lemma,
          level: index % 2 === 0 ? 'beginner' : 'advanced',
          meaning: String(entry.context_meaning),
          example: String(entry.example_sentence),
          rows: [row],
        });
      }
    });
  }
  return [...words.values()];
}

export type StudyEvent = { word_id: number; correct: boolean; reviewed_at: number; next_review_at: number };
export const events: StudyEvent[] = [];

const HOUR = 3_600_000;
let seeded = false;
function seedEvents() {
  if (seeded) return;
  seeded = true;
  const now = Date.now();
  const add = (lemma: string, correct: boolean, hoursAgo: number, nextInHours: number) =>
    events.push({ word_id: wordId(lemma), correct, reviewed_at: now - hoursAgo * HOUR, next_review_at: now + nextInHours * HOUR });
  add('reluctant', false, 72, -70);
  add('reluctant', true, 48, -24); // due since yesterday
  add('harsh', true, 24, 48); // not due yet
  add('躊躇', false, 2, -1); // wrong, due
}

/** A graded quiz answer (quiz.ts). */
export function addEvent(id: number, correct: boolean, reviewedAt: string, nextReviewAt: string) {
  seedEvents();
  events.push({ word_id: id, correct, reviewed_at: Date.parse(reviewedAt), next_review_at: Date.parse(nextReviewAt) });
}

/** The events the current scenario knows about. */
function history(): StudyEvent[] {
  seedEvents();
  return study.get() === 'study-first' ? [] : events;
}

/** The newest answer of a word. */
export function latestEvent(id: number): StudyEvent | undefined {
  return latestOf(history(), id);
}

function latestOf(past: StudyEvent[], id: number): StudyEvent | undefined {
  return past
    .filter((event) => event.word_id === id)
    .reduce<StudyEvent | undefined>((a, b) => (a && a.reviewed_at > b.reviewed_at ? a : b), undefined);
}

function recommend() {
  const now = Date.now();
  const past = history();
  const rows = savedWords().map((word) => {
    const attempts = past.filter((event) => event.word_id === word.word_id);
    const latest = latestOf(past, word.word_id);
    const reasons: string[] = [];
    let score = 0;
    if (latest) {
      if (latest.next_review_at <= now) {
        score += 50;
        reasons.push('복습 기한 도래');
      }
      const mistakes = attempts.filter((event) => !event.correct).length;
      if (mistakes > 0) {
        score += (20 * mistakes) / attempts.length;
        reasons.push(`누적 ${attempts.length}회 중 ${mistakes}회 오답`);
      }
      if (!latest.correct) {
        score += 25;
        reasons.push('최근 오답');
      }
    } else {
      score += 30;
      reasons.push('미학습 단어');
    }
    if (word.level === 'beginner') {
      score += 10;
      reasons.push('설정 수준과 일치');
    }
    if (reasons.length === 0) reasons.push('학습한 단어 다시 보기');
    return {
      word_id: word.word_id,
      lemma: word.lemma,
      score,
      reasons: study.get() === 'study-odd-reason' ? ['친구가 추천한 단어'] : reasons,
      next_review_at: latest ? new Date(latest.next_review_at).toISOString() : null,
    };
  });
  rows.sort((a, b) => b.score - a.score || a.word_id - b.word_id);
  return { recommendations: rows.slice(0, 10), default_recommendation: past.length === 0 };
}

/** Words whose review time has come. */
export function dueWords() {
  const now = Date.now();
  const past = history();
  return savedWords().flatMap((word) => {
    const latest = latestOf(past, word.word_id);
    if (!latest || latest.next_review_at > now) return [];
    return [{ word_id: word.word_id, lemma: word.lemma, next_review_at: new Date(latest.next_review_at).toISOString() }];
  });
}

// get_study_streak: the days with an answered quiz, in Korea time.
function streak() {
  const DAY = 86_400_000;
  const dayOf = (time: number) => Math.floor((time + 9 * HOUR) / DAY);
  const today = dayOf(Date.now());
  const days = [...new Set(history().map((event) => dayOf(event.reviewed_at)))].sort((a, b) => a - b);
  let run = 0;
  let longest = 0;
  days.forEach((day, i) => {
    run = day - 1 === days[i - 1] ? run + 1 : 1;
    longest = Math.max(longest, run);
  });
  const last = days[days.length - 1];
  return {
    // Still alive when the last day is today or yesterday.
    current_streak: last !== undefined && last >= today - 1 ? run : 0,
    longest_streak: longest,
    studied_today: last === today,
    last_study_date: last === undefined ? null : new Date(last * DAY).toISOString().slice(0, 10),
  };
}

const dbDown: RawResponse = { status: 503, bodyText: errorBody('DB 응답 시간이 초과되었거나 연결에 실패했습니다.') };
const expired: RawResponse = { status: 401, bodyText: errorBody('로그인이 필요하거나 토큰이 만료되었습니다.') };

async function common(signal: AbortSignal): Promise<RawResponse | undefined> {
  await wait(study.get() === 'study-slow' ? 3000 : 500, signal);
  if (study.get() === 'study-network') throw networkError();
  return study.get() === 'study-expired' ? expired : undefined;
}

export const studyRoutes: MockRoute[] = [
  {
    method: 'GET',
    pattern: /^\/api\/v1\/recommendations$/,
    handle: async ({ path, signal }) => {
      const problem = await common(signal);
      if (problem) return problem;
      const missing = ['book_id', 'llm_model', 'prompt_version'].some((field) => !path.includes(`${field}=`));
      if (missing) return { status: 422, bodyText: errorBody('추천 설정이 올바르지 않습니다.') };
      if (study.get() === 'study-recs-fail') return dbDown;
      if (study.get() === 'study-no-lists') return ok({ recommendations: [], default_recommendation: true });
      return ok(recommend());
    },
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/reviews\/due$/,
    handle: async ({ signal }) => {
      const problem = await common(signal);
      if (problem) return problem;
      if (study.get() === 'study-due-fail') return dbDown;
      const none = study.get() === 'study-no-lists' || study.get() === 'study-none-due';
      return ok({ words: none ? [] : dueWords() });
    },
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/study\/streak$/,
    handle: async ({ signal }) => {
      const problem = await common(signal);
      if (problem) return problem;
      return study.get() === 'study-streak-fail' ? dbDown : ok(streak());
    },
  },
];

/** vocab_entries rows of one word, with their lists (learning.ts). */
export async function mockWordRows(id: string, signal: AbortSignal): Promise<unknown> {
  await wait(400, signal);
  if (study.get() === 'study-network') throw networkError();
  return savedWords().find((word) => String(word.word_id) === id)?.rows ?? [];
}
