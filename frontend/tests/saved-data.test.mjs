import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toListLanguage, toPageText, toSavedEntries, toSavedListRows, toStoredSummary } from '../src/api/saved-data.ts';

test('saved lists are read from vocab_lists rows', () => {
  assert.deepEqual(toSavedListRows([{ id: 'l1', title: '1장', saved_at: '2026-10-21T08:00:00Z', page_id: 'p1' }]),
    [{ id: 'l1', title: '1장', savedAt: '2026-10-21T08:00:00Z', pageId: 'p1' }]);
  assert.deepEqual(toSavedListRows([]), []);
  for (const rows of [null, {}, [{ id: 'l1', title: '1장', saved_at: null, page_id: 'p1' }], [{ id: 'l1' }]]) {
    assert.equal(toSavedListRows(rows), undefined);
  }
});

test('saved entries become word rows; a broken row fails the whole list', () => {
  const row = { position: 1, surface_form: '響いて', context_meaning: '울리다', example_sentence: '音が響いていた。',
    in_source: true, meaning_check: 'unchecked', words: { lemma: '響く', reading: 'ひびく' } };
  assert.deepEqual(toSavedEntries([row]), [{ word: '響く', meaning: '울리다', example: '音が響いていた。',
    reading: 'ひびく', lemma: '響く', surfaceForm: '響いて' }]);
  assert.equal(toSavedEntries([{ ...row, words: null }]), undefined);
  assert.equal(toSavedEntries([{ ...row, context_meaning: ' ' }]), undefined);
});

test('part of speech and position are read when they are there', () => {
  const row = { position: 1, surface_form: 'harshest', context_meaning: '혹독한', example_sentence: 'The harshest winter.',
    in_source: true, words: { lemma: 'harsh', reading: null } };
  const read = (extra) => { const { pos, sourceOffset } = toSavedEntries([{ ...row, ...extra }])[0]; return [pos, sourceOffset]; };
  assert.deepEqual(read({ pos: 'adjective', source_offset: 0 }), ['adjective', 0]);
  assert.deepEqual(read({ pos: null, source_offset: null }), [undefined, undefined], 'saved before they existed');
  assert.deepEqual(read({ pos: 'gerund', source_offset: -1 }), [undefined, undefined]);
});

test("a list's language is read from how it was made; otherwise it isn't known", () => {
  assert.equal(toListLanguage([{ meaning_language: 'ja' }]), 'ja');
  for (const bad of [null, [], [null], [{}], [{ meaning_language: 'fr' }], { meaning_language: 'ja' }]) assert.equal(toListLanguage(bad), undefined);
});

const result = (extra) => ({ task: 'summarize', target_language: 'ko', translation: null, summary: '첫째\n둘째',
  details: {}, status: 'ok', created_at: '2026-10-21T08:00:00Z', ...extra });

test('the first stored summary (rows come oldest first) is used, with points from details or the summary text', () => {
  assert.deepEqual(toStoredSummary([result({ details: { summary_points: [{ text: '스캔 요약', source_ids: ['p0'] }] } }),
    result({ summary: '나중 요약' })]), { status: 'ok', points: ['스캔 요약'], warnings: [] });
  assert.deepEqual(toStoredSummary([result()]), { status: 'ok', points: ['첫째', '둘째'], warnings: [] });
});

test('needs_review keeps warnings from details.warnings and details.summary_warnings', () => {
  assert.deepEqual(toStoredSummary([result({ status: 'needs_review',
    details: { warnings: ['OCR 불확실'], summary_warnings: ['순서 불확실', 'OCR 불확실'] } })]),
    { status: 'needs_review', points: ['첫째', '둘째'], warnings: ['OCR 불확실', '순서 불확실'] });
});

test('translation-only, unknown-status or empty rows give no summary', () => {
  assert.equal(toStoredSummary([result({ task: 'translate', summary: null, translation: '번역' })]), undefined);
  assert.equal(toStoredSummary([result({ status: 'error' })]), undefined);
  assert.equal(toStoredSummary([result({ summary: null })]), undefined);
  assert.equal(toStoredSummary([]), undefined);
  assert.equal(toStoredSummary(null), undefined);
});

test('page text prefers the confirmed text', () => {
  assert.equal(toPageText({ ocr_text: 'ocr', confirmed_text: 'checked' }), 'checked');
  assert.equal(toPageText({ ocr_text: 'ocr', confirmed_text: '' }), 'ocr');
  assert.equal(toPageText(null), undefined);
});

test('the page language is read from source_pages', async () => {
  const { toPageLanguage } = await import('../src/api/saved-data.ts');
  assert.equal(toPageLanguage({ language: 'ja', confirmed_text: 'x' }), 'ja');
  assert.equal(toPageLanguage({ language: 'fr' }), undefined);
  assert.equal(toPageLanguage(null), undefined);
});

test('a made summary (text API) is read from summary_points, warnings and metadata.status', async () => {
  const { toTextSummary } = await import('../src/api/saved-data.ts');
  const body = (data) => ({ status: 'success', data: { extracted_text: 't', source_segments: [], summary: 'a',
    summary_points: [{ text: '첫째', source_ids: ['p0'] }], warnings: [],
    metadata: { status: 'ok', task: 'summarize', cache_hit: false }, ...data } });
  assert.deepEqual(toTextSummary(body()), { status: 'ok', points: ['첫째'], warnings: [] });
  assert.deepEqual(toTextSummary(body({ summary_points: [], warnings: ['너무 짧음'],
    metadata: { status: 'needs_review' } })), { status: 'needs_review', points: [], warnings: ['너무 짧음'] });
  for (const bad of [body({ metadata: { status: 'error' } }), body({ summary_points: [], warnings: [] }),
    body({ summary_points: 'x' }), { status: 'success' }, null]) {
    assert.equal(toTextSummary(bad), undefined);
  }
});

test('the summary saved with the scan wins whatever language was added later', async () => {
  const { toStoredSummary } = await import('../src/api/saved-data.ts');
  const row = (target_language, summary) => ({ task: 'summarize', target_language, summary, details: {},
    status: 'ok', created_at: '2026-10-23T00:00:00Z' });
  // Scanned with Korean meanings; an English summary was made later.
  assert.deepEqual(toStoredSummary([row('ko', '한국어 요약'), row('en', 'English summary')]),
    { status: 'ok', points: ['한국어 요약'], warnings: [] });
  // The same page saved again in Korean after an English save: the list's own language wins.
  const both = [row('en', 'English summary'), row('ko', '한국어 요약')];
  assert.deepEqual(toStoredSummary(both, 'ko'), { status: 'ok', points: ['한국어 요약'], warnings: [] });
  assert.deepEqual(toStoredSummary(both, 'en'), { status: 'ok', points: ['English summary'], warnings: [] });
  assert.equal(toStoredSummary(both, 'ja'), undefined); // none in Japanese: the app makes one
  assert.deepEqual(toStoredSummary(both), { status: 'ok', points: ['English summary'], warnings: [] });
  // A scan summary saved as scan_summary keeps its points and warnings in details.
  const fromScan = { ...row('ko', '첫째'), status: 'needs_review', details: {
    summary_points: [{ text: '첫째', source_ids: ['p0'] }], summary_source_segments: [{ source_id: 'p0', text: 'x' }],
    summary_warnings: ['OCR 불확실'], summary_metadata: { status: 'needs_review' } } };
  assert.deepEqual(toStoredSummary([fromScan]), { status: 'needs_review', points: ['첫째'], warnings: ['OCR 불확실'] });
});
