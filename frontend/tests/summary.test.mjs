import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toPageSummary } from '../src/api/response-data.ts';

const point = text => ({ text, source_ids: ['p0'] });
const data = (status, points = [], warnings = []) =>
  ({ summary_points: points, summary_warnings: warnings, summary_metadata: { status } });

test('ok and needs_review summaries reach the screen with their warnings', () => {
  assert.deepEqual(toPageSummary(data('ok', [point('첫째'), point('둘째')])),
    { status: 'ok', points: ['첫째', '둘째'], warnings: [] });
  assert.deepEqual(toPageSummary(data('needs_review', [point('하나')], ['일부 불확실'])),
    { status: 'needs_review', points: ['하나'], warnings: ['일부 불확실'] });
  assert.deepEqual(toPageSummary(data('needs_review', [], ['본문이 너무 짧습니다.'])),
    { status: 'needs_review', points: [], warnings: ['본문이 너무 짧습니다.'] });
});

test('error, no_text and disabled carry no points', () => {
  for (const status of ['error', 'no_text', 'disabled']) {
    assert.deepEqual(toPageSummary(data(status, [point('ignored')])), { status, points: [], warnings: [] });
  }
});

test('no summary fields means the server sent no summary', () => {
  assert.equal(toPageSummary({ extracted_text: 'x', vocabulary: [] }), undefined);
});

test('a malformed summary becomes an error instead of failing the scan', () => {
  const broken = { status: 'error', points: [], warnings: [] };
  for (const d of [data('ok'), data('ok', [], ['  ']), data('ok', [point(' ')]),
    data('ok', [point('a'), point('b'), point('c'), point('d')]), data('ok', [{ source_ids: [] }]),
    { ...data('ok', [point('a')]), summary_warnings: 'x' }, { ...data('ok'), summary_points: 'text' },
    { summary_metadata: { status: 'surprise' } }]) {
    assert.deepEqual(toPageSummary(d), broken);
  }
});
