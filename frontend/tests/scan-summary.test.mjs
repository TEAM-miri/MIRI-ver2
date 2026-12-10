import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toScanData } from '../src/api/response-data.ts';
import { toSaveRequest } from '../src/api/vocab-data.ts';

// The scan's summary is stored with the page (POST /api/v1/pages scan_summary,
// backend/services/scan_summary.py), so it must reach the request exactly as the server sent it.
const text = 'The keeper stayed.\n\nHe cleaned the lens.';
const summaryFields = {
  summary: '등대지기는 남았다.',
  summary_points: [{ text: '등대지기는 남았다.', source_ids: ['p0', 'p1'] }],
  summary_source_segments: [{ source_id: 'p0', text: 'The keeper stayed.' }, { source_id: 'p1', text: 'He cleaned the lens.' }],
  summary_warnings: [],
  summary_metadata: { status: 'ok', task: 'summarize', source_language: 'en', target_language: 'ko',
    prompt_version: 'miri-text-1.0.0', requested_model: 'claude-sonnet-5-5', model: 'claude-sonnet-5-5',
    api_called: true, llm_ms: 1200, usage: { input_tokens: 10 } },
};
const scanBody = (extra = {}) => ({ status: 'success', data: { extracted_text: text,
  vocabulary: [{ lemma: 'keeper', surface_form: 'keeper', reading: null, context_meaning: '지키는 사람',
    example_sentence: 'The keeper stayed.', source_context: 'The keeper stayed.' }],
  metadata: { source_language: 'en', meaning_language: 'ko', model: 'claude-sonnet-5-5', prompt_version: 'miri-vocab-1.1.1' },
  ...summaryFields, ...extra } });

test('the scan summary is kept exactly as sent, source references included', () => {
  const { summary: _, ...expected } = summaryFields; // the server rebuilds the summary string
  assert.deepEqual(toScanData(scanBody()).scanSummary, expected);
});

test('only a summary with points is kept for saving', () => {
  const kept = (extra) => toScanData(scanBody(extra)).scanSummary;
  assert.equal(kept({ summary_metadata: { status: 'error' }, summary_points: [] }), undefined);
  assert.equal(kept({ summary_metadata: { status: 'disabled' } }), undefined);
  assert.equal(kept({ summary_points: [], summary_warnings: ['too short'],
    summary_metadata: { ...summaryFields.summary_metadata, status: 'needs_review' } }), undefined);
  assert.equal(kept({ summary_source_segments: [] }), undefined);
  assert.equal(kept({ summary_source_segments: undefined }), undefined);
  // needs_review with points is kept, warnings and all.
  const review = kept({ summary_warnings: ['OCR 불확실'],
    summary_metadata: { ...summaryFields.summary_metadata, status: 'needs_review' } });
  assert.deepEqual(review.summary_warnings, ['OCR 불확실']);
});

test('the save request carries the summary only for the unchanged OCR text', () => {
  const scan = toScanData(scanBody());
  const request = toSaveRequest(scan, 'beginner', 5, scan.extractedText);
  assert.deepEqual(request.page.scan_summary, scan.scanSummary);
  assert.equal(toSaveRequest(scan, 'beginner', 5, 'The keeper left.').page.scan_summary, undefined);
  const withoutSummary = toScanData(scanBody({ summary_metadata: { status: 'error' }, summary_points: [] }));
  assert.equal('scan_summary' in toSaveRequest(withoutSummary, 'beginner', 5, text).page, false);
});
