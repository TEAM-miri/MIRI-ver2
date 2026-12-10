import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toScanData } from '../src/api/response-data.ts';

const item = { word: 'learn', meaning: '배우다', example: 'We learn together.' };
const response = vocabulary => ({ status: 'success', data: { extracted_text: 'We learn together.', vocabulary } });

test('valid vocabulary and OCR review flag reach the result screen', () => {
  const body = response([item]);
  body.data.ocr_review_required = true;
  assert.deepEqual(toScanData(body), { extractedText: 'We learn together.',
    vocabulary: [{ ...item, reading: undefined }], ocrReviewRequired: true });
});

test('empty or partially corrupted vocabulary is never a successful result', () => {
  for (const items of [[], [item, null], [{ ...item, meaning: '  ' }],
    [{ ...item, example: '' }], [{ ...item, word: 3 }]]) {
    assert.equal(toScanData(response(items)), undefined);
  }
});

test('invalid envelope or blank OCR text is rejected', () => {
  for (const body of [null, {}, { ...response([item]), status: 'error' },
    { status: 'success', data: { ...response([item]).data, extracted_text: '  ' } }]) {
    assert.equal(toScanData(body), undefined);
  }
});

// AI v11 format (ai/schemas/response_schema.json + reading_pipeline.py metadata and summary).
const v11Item = { lemma: '歩く', surface_form: '歩きました', reading: 'あるく', context_meaning: '걷다',
  example_sentence: '昨日、公園を歩きました。', source_context: '昨日、公園を歩きました。' };
const v11 = (extra = {}) => ({ status: 'success', data: { extracted_text: '昨日、公園を歩きました。',
  vocabulary: [v11Item], metadata: { source_language: 'ja', meaning_language: 'ko', model: 'claude-sonnet-5-5',
    requested_model: 'other', prompt_version: 'miri-vocab-1.1.1', status: 'ok' }, ...extra } });

test('AI v11 words, metadata and summary are read', () => {
  const scan = toScanData(v11({ summary_points: [{ text: '어제 공원을 걸었다.', source_ids: ['p0'] }],
    summary_warnings: [], summary_metadata: { status: 'ok' } }));
  assert.deepEqual(scan.vocabulary, [{ word: '歩く', meaning: '걷다', example: '昨日、公園を歩きました。',
    reading: 'あるく', lemma: '歩く', surfaceForm: '歩きました' }]);
  assert.equal(scan.language, 'ja');
  assert.equal(scan.meaningLanguage, 'ko');
  assert.equal(scan.llmModel, 'claude-sonnet-5-5'); // the model that answered, not the requested one
  assert.equal(scan.promptVersion, 'miri-vocab-1.1.1');
  assert.deepEqual(scan.summary, { status: 'ok', points: ['어제 공원을 걸었다.'], warnings: [] });
});

test('a failed summary keeps the word list; an old backend sends no summary', () => {
  assert.deepEqual(toScanData(v11({ summary_metadata: { status: 'error' } })).summary,
    { status: 'error', points: [], warnings: [] });
  assert.equal(toScanData(v11()).summary, undefined);
  assert.equal(toScanData(response([item])).summary, undefined);
});

test('AI v11 items missing a required field are rejected like old ones', () => {
  for (const key of ['lemma', 'context_meaning', 'example_sentence']) {
    const { [key]: _, ...rest } = v11Item;
    assert.equal(toScanData({ ...v11(), data: { ...v11().data, vocabulary: [rest] } }), undefined);
  }
});

test('no words is a success only when the server says no_candidates', () => {
  const summary = { summary_points: [{ text: '요약', source_ids: ['p0'] }], summary_warnings: [],
    summary_metadata: { status: 'ok' } };
  const empty = status => ({ ...v11(summary), data: { ...v11(summary).data, vocabulary: [],
    metadata: { ...v11().data.metadata, status } } });
  const scan = toScanData(empty('no_candidates'));
  assert.deepEqual(scan.vocabulary, []);
  assert.deepEqual(scan.summary, { status: 'ok', points: ['요약'], warnings: [] });
  assert.equal(toScanData(empty('ok')), undefined);
  assert.equal(toScanData(response([])), undefined); // old backend: never empty on success
});
