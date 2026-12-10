import assert from 'node:assert/strict';
import test from 'node:test';
import { toDueWords, toReasons, toRecommendations, toWordEntries } from '../src/api/learning-data.ts';

// Exactly what ai/recommend_ai.py returns.
const reply = {
  recommendations: [
    { word_id: 'b', lemma: '予想する', score: 105, reasons: ['복습 기한 도래', '누적 1회 중 1회 오답', '최근 오답', '설정 수준과 일치'], next_review_at: '2026-01-02T00:00:00Z' },
    { word_id: 7, lemma: '余命', score: 40, reasons: ['미학습 단어', '설정 수준과 일치'], next_review_at: null },
  ],
  default_recommendation: false,
};

test('the AI answer is read in its order, with reasons the app can translate', () => {
  assert.deepEqual(toRecommendations(reply), {
    words: [
      { wordId: 'b', lemma: '予想する', reasons: [{ kind: 'review_due' }, { kind: 'wrong_answer', wrong: 1, total: 1 }, { kind: 'level_fit' }] },
      { wordId: '7', lemma: '余命', reasons: [{ kind: 'not_studied' }, { kind: 'level_fit' }] },
    ],
    isDefault: false,
  });
});

test('"wrong" is one reason, with the count when there is one', () => {
  assert.deepEqual(toReasons(['최근 오답']), [{ kind: 'wrong_answer' }]);
  assert.deepEqual(toReasons(['최근 오답', '누적 5회 중 2회 오답']), [{ kind: 'wrong_answer', wrong: 2, total: 5 }]);
  assert.deepEqual(toReasons(['누적 2회 중 5회 오답']), [{ kind: 'wrong_answer' }], 'an impossible count is not shown');
});

test('reason codes work too; unknown reasons are never shown as they are', () => {
  assert.deepEqual(toReasons(['not_studied', 'level_fit', 'wrong_answer', 'review_due']).map((r) => r.kind), [
    'not_studied', 'level_fit', 'wrong_answer', 'review_due',
  ]);
  assert.deepEqual(toReasons(['학습한 단어 다시 보기']), [{ kind: 'look_again' }]);
  assert.deepEqual(toReasons(['친구가 추천한 단어', 'constructor', 5, null]), []);
  assert.deepEqual(toReasons(undefined), []);
});

test('no history and no words are told apart', () => {
  assert.equal(toRecommendations({ ...reply, default_recommendation: true }).isDefault, true);
  assert.deepEqual(toRecommendations({ recommendations: [], default_recommendation: true }), { words: [], isDefault: true });
});

test('malformed answers are refused; a repeated word is shown once', () => {
  assert.equal(toRecommendations({ recommendations: [] }), undefined);
  assert.equal(toRecommendations({ ...reply, recommendations: [{ word_id: 'a' }] }), undefined);
  assert.equal(toRecommendations({ ...reply, recommendations: [{ lemma: 'a' }] }), undefined);
  assert.equal(toRecommendations({ ...reply, recommendations: [reply.recommendations[0], reply.recommendations[0]] }).words.length, 1);
});

test('due words need a real date', () => {
  const word = { word_id: 3, lemma: 'harsh', next_review_at: '2026-11-22T10:00:00+00:00' };
  assert.deepEqual(toDueWords({ words: [word] }), [{ wordId: '3', lemma: 'harsh', nextReviewAt: word.next_review_at }]);
  assert.deepEqual(toDueWords({ words: [] }), []);
  assert.equal(toDueWords({ words: [{ ...word, next_review_at: 'soon' }] }), undefined);
  assert.equal(toDueWords({}), undefined);
});

test('a word is shown with the saved lists it is in, newest first', () => {
  const row = (id, savedAt) => ({
    surface_form: 'harshest',
    context_meaning: '혹독한',
    example_sentence: 'in the harshest weather.',
    words: { lemma: 'harsh', reading: null },
    vocab_lists: { id, title: `list ${id}`, saved_at: savedAt, page_id: `p${id}` },
  });
  const entries = toWordEntries([row('1', '2026-10-01T00:00:00Z'), row('2', '2026-11-01T00:00:00Z'), row('3', null)]);
  assert.deepEqual(entries.map((e) => e.list.id), ['2', '1'], 'a list that was never saved is left out');
  assert.equal(entries[0].item.surfaceForm, 'harshest');
  assert.equal(entries[0].item.reading, undefined);
  assert.deepEqual(toWordEntries([]), []);
  assert.equal(toWordEntries([{ ...row('1', '2026-10-01T00:00:00Z'), context_meaning: '' }]), undefined);
});
