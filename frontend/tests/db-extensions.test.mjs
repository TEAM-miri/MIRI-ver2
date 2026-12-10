import assert from 'node:assert/strict';
import test from 'node:test';
import { toServerHistory, isOutdated } from '../src/api/qa-data.ts';
import { toStreak } from '../src/api/streak-data.ts';
import { settingsFromRow } from '../src/api/study-settings-data.ts';
import { createAskStore } from '../src/api/ask-store.ts';

const history = sources => ({ logs: [{ qa_id: 'q1', question: '질문', answer: '답', created_at: '2026-11-25T00:00:00Z', sources }] });
test('server history retains old source versions without inventing paragraph numbers', () => {
  const entries = toServerHistory(history([{ paragraph_id: 12, page_id: 'old-page', page_number: 248, version: 1, content: '본문', is_latest: false }]));
  assert.equal(entries[0].answer.sources[0].chunkIndex, null);
  assert.equal(entries[0].answer.sources[0].paragraphId, '12');
  assert.equal(isOutdated(entries[0].answer, undefined), true);
});
test('deleted sources keep their page and version but cannot be opened', () => {
  const entries = toServerHistory(history([{ paragraph_id: null, page_id: null, page_number: 248, version: 2, content: null, is_latest: false }]));
  assert.deepEqual(entries[0].answer.sources[0], { pageId: '', paragraphId: '', pageNumber: 248, version: 2, chunkIndex: null, content: '', deleted: true, isLatest: false });
  assert.equal(toServerHistory(history([{ page_number: 248 }])), undefined);
});
test('streak accepts empty and studied states and rejects inconsistent totals', () => {
  assert.deepEqual(toStreak({ current_streak: 0, longest_streak: 0, studied_today: false, last_study_date: null }), { current: 0, longest: 0, studiedToday: false, lastDate: null });
  assert.equal(toStreak({ current_streak: 2, longest_streak: 1, studied_today: true, last_study_date: '2026-11-25' }), undefined);
  assert.equal(toStreak({ current_streak: -1, longest_streak: 0, studied_today: false, last_study_date: null }), undefined);
});
test('server vocabulary settings preserve generation language rather than current preferences', () => {
  const settings = settingsFromRow({ meaning_language: 'en', level: 'intermediate', llm_model: 'qwen', prompt_version: 'v2', requested_count: 5 });
  assert.equal(settings.meaningLanguage, 'en');
  assert.equal(settings.requestedCount, 5);
  assert.equal(settingsFromRow({ meaning_language: 'en' }), undefined);
});

test('an uncertain question retry reuses its request ID, but a language change does not', async () => {
  const ids = [];
  let sequence = 0;
  const store = createAskStore({
    send: async (_book, _question, _language, _signal, requestId) => {
      ids.push(requestId);
      return { ok: false, error: { kind: 'timeout' } };
    },
    keep: async () => true, newId: () => `request-${++sequence}`, now: () => 0,
  });
  await store.ask('book', '질문', 'ko');
  await store.ask('book', '질문', 'ko');
  await store.ask('book', '질문', 'en');
  assert.deepEqual(ids, ['request-1', 'request-1', 'request-2']);
});
