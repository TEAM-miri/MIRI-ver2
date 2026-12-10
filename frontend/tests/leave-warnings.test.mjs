import assert from 'node:assert/strict';
import test from 'node:test';
import { createLeaveWarnings } from '../src/leave-warnings.ts';

test('the screen on top decides, and each message can be taken back', () => {
  const warnings = createLeaveWarnings();
  assert.equal(warnings.current(), undefined);
  const results = warnings.add('unsaved list');
  const review = warnings.add('unsaved text');
  assert.equal(warnings.current(), 'unsaved text');
  review();
  assert.equal(warnings.current(), 'unsaved list');
  results();
  results(); // taking it back twice is harmless
  assert.equal(warnings.current(), undefined);
});

test('the same message from two screens is kept apart', () => {
  const warnings = createLeaveWarnings();
  const first = warnings.add('unsaved');
  warnings.add('unsaved');
  first();
  assert.equal(warnings.current(), 'unsaved');
});
