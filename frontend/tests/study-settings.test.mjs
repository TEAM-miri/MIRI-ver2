import assert from 'node:assert/strict';
import test from 'node:test';
import { newestListId, settingsFields, settingsQuery, toStudySettings } from '../src/api/study-settings-data.ts';

const settings = { meaningLanguage: 'ko', level: 'beginner', llmModel: 'qwen3:8b', promptVersion: 'miri-local 1', requestedCount: 10 };
const row = {
  list_id: 'l1', page_id: 'p1', generation_id: 'g1', language: 'en', created_at: '2026-11-25T00:00:00Z',
  meaning_language: 'ko', level: 'beginner', llm_model: 'qwen3:8b', prompt_version: 'miri-local 1', requested_count: 10,
};

test('how a list was made is read; anything broken is refused', () => {
  assert.deepEqual(toStudySettings(row), settings);
  for (const bad of [{ level: '초급' }, { meaning_language: 'fr' }, { llm_model: '' }, { prompt_version: null }, { requested_count: 0 }, { requested_count: 1.5 }]) {
    assert.equal(toStudySettings({ ...row, ...bad }), undefined);
  }
  for (const bad of [null, 'nope', [], {}]) assert.equal(toStudySettings(bad), undefined);
});

test("the newest list counts that was made from a page's current text", () => {
  const pages = [{ page_id: 'p1', page_number: 1 }, { page_id: 'p2b', page_number: 2 }];
  const list = (id, page_id) => ({ id, page_id, source_pages: { book_id: 'b1' } });
  assert.equal(newestListId(pages, [list('l3', 'p2'), list('l2', 'p2b'), list('l1', 'p1')]), 'l2', 'page 2 was changed after l3');
  assert.equal(newestListId(pages, [list('l3', 'p2')]), null);
  assert.equal(newestListId([], [list('l1', 'p1')]), null);
  assert.equal(newestListId(pages, []), null);
  for (const [a, b] of [[null, []], [[], null], [pages, [{ id: 1, page_id: 'p1' }]], [pages, [{ id: 'l1' }]]]) {
    assert.equal(newestListId(a, b), undefined);
  }
});

test('the fields and the query have exactly the values the backend asks for', () => {
  assert.deepEqual(settingsFields('b1', settings), {
    book_id: 'b1', meaning_language: 'ko', level: 'beginner', llm_model: 'qwen3:8b', prompt_version: 'miri-local 1', requested_count: 10,
  });
  assert.equal(settingsQuery('b1', settings),
    'book_id=b1&meaning_language=ko&level=beginner&llm_model=qwen3%3A8b&prompt_version=miri-local%201&requested_count=10');
});
