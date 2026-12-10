// Recommended words and today's reviews (FE-05): response checks.
// The recommendation format is the AI function's (ai/recommend_ai.py); no endpoint sends it yet.
// No Expo dependencies, so Node tests can run it.

import { isObject } from './envelope.ts';
import type { VocabItem } from './response-data';

/** Why a word is recommended. `wrong` of `total` answers were wrong, when the AI said so. */
export type Reason =
  | { kind: 'not_studied' }
  | { kind: 'level_fit' }
  | { kind: 'wrong_answer'; wrong?: number; total?: number }
  | { kind: 'review_due' }
  | { kind: 'look_again' };

export type RecommendedWord = { wordId: string; lemma: string; reasons: Reason[] };
export type Recommendations = {
  words: RecommendedWord[];
  // No learning history yet: these are default recommendations, not personal ones.
  isDefault: boolean;
  // No list was saved in this book on this phone, so nothing was asked for.
  noList?: boolean;
};

export type DueWord = { wordId: string; lemma: string; nextReviewAt: string };

// The AI writes its reasons as Korean sentences. Codes are accepted too, in case that changes.
const REASONS: Record<string, Reason['kind']> = {
  '미학습 단어': 'not_studied',
  not_studied: 'not_studied',
  '설정 수준과 일치': 'level_fit',
  level_fit: 'level_fit',
  '최근 오답': 'wrong_answer',
  wrong_answer: 'wrong_answer',
  '복습 기한 도래': 'review_due',
  review_due: 'review_due',
  '학습한 단어 다시 보기': 'look_again',
  look_again: 'look_again',
};
const WRONG_COUNT = /^누적 (\d+)회 중 (\d+)회 오답$/;

/**
 * The reasons the app has words for, each kind once. An unknown one is left out: it would be
 * Korean text in an English or Japanese app, and the app can't tell what it means.
 */
export function toReasons(raw: unknown): Reason[] {
  const found = new Map<Reason['kind'], Reason>();
  for (const value of Array.isArray(raw) ? raw : []) {
    if (typeof value !== 'string') continue;
    const text = value.trim();
    const count = text.match(WRONG_COUNT);
    if (count) {
      const [total, wrong] = [Number(count[1]), Number(count[2])];
      // "Latest answer wrong" and the count are one reason; the count says more.
      found.set('wrong_answer', wrong >= 1 && wrong <= total ? { kind: 'wrong_answer', wrong, total } : { kind: 'wrong_answer' });
      continue;
    }
    const kind = Object.hasOwn(REASONS, text) ? REASONS[text] : undefined;
    if (kind && !found.has(kind)) found.set(kind, { kind });
  }
  return [...found.values()];
}

// word_id is a number in the DB (words.id) and text in the AI's example.
function toWordId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isInteger(value)) return String(value);
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** GET /api/v1/recommendations. In the order the server ranked them; its score isn't shown. */
export function toRecommendations(data: unknown): Recommendations | undefined {
  if (!isObject(data) || !Array.isArray(data.recommendations) || typeof data.default_recommendation !== 'boolean') return undefined;
  const words: RecommendedWord[] = [];
  for (const raw of data.recommendations) {
    const wordId = isObject(raw) ? toWordId(raw.word_id) : undefined;
    if (!isObject(raw) || !wordId || !isText(raw.lemma)) return undefined;
    if (!words.some((word) => word.wordId === wordId)) words.push({ wordId, lemma: raw.lemma, reasons: toReasons(raw.reasons) });
  }
  return { words, isDefault: data.default_recommendation };
}

/** GET /api/v1/reviews/due (our proposal: { words: [{ word_id, lemma, next_review_at }] }). */
export function toDueWords(data: unknown): DueWord[] | undefined {
  if (!isObject(data) || !Array.isArray(data.words)) return undefined;
  const words: DueWord[] = [];
  for (const raw of data.words) {
    const wordId = isObject(raw) ? toWordId(raw.word_id) : undefined;
    if (!isObject(raw) || !wordId || !isText(raw.lemma) || !isText(raw.next_review_at)) return undefined;
    if (Number.isNaN(Date.parse(raw.next_review_at))) return undefined;
    words.push({ wordId, lemma: raw.lemma, nextReviewAt: raw.next_review_at });
  }
  return words;
}

// ---------------------------------------------------------------------------
// One word in the user's saved lists
// ---------------------------------------------------------------------------

export type WordEntry = { item: VocabItem; list: { id: string; title: string; savedAt: string; pageId: string } };

/** vocab_entries rows with words(lemma, reading) and vocab_lists(id, title, saved_at, page_id). */
export function toWordEntries(rows: unknown): WordEntry[] | undefined {
  if (!Array.isArray(rows)) return undefined;
  const entries: WordEntry[] = [];
  for (const row of rows) {
    if (!isObject(row) || !isObject(row.words) || !isObject(row.vocab_lists)) return undefined;
    const { surface_form, context_meaning, example_sentence, words, vocab_lists: list } = row;
    if (!isText(words.lemma) || !isText(surface_form) || !isText(context_meaning) || !isText(example_sentence)) return undefined;
    if (!isText(list.id) || !isText(list.title) || !isText(list.page_id)) return undefined;
    if (!isText(list.saved_at)) continue; // made but never saved: not in "내 단어장"
    entries.push({
      item: {
        word: words.lemma,
        meaning: context_meaning,
        example: example_sentence,
        reading: isText(words.reading) ? words.reading : undefined,
        lemma: words.lemma,
        surfaceForm: surface_form,
      },
      list: { id: list.id, title: list.title, savedAt: list.saved_at, pageId: list.page_id },
    });
  }
  // Newest list first.
  return entries.sort((a, b) => b.list.savedAt.localeCompare(a.list.savedAt));
}
