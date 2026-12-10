import assert from 'node:assert/strict';
import test from 'node:test';
import { createAttempt } from '../src/api/attempt.ts';

test('retries of one action reuse its ID; the next action gets a new one', () => {
  let made = 0;
  const attempt = createAttempt(() => `id-${++made}`);
  assert.equal(attempt.id(), 'id-1');
  assert.equal(attempt.id(), 'id-1', 'retry');
  assert.equal(attempt.id(), 'id-1', 'double tap');
  attempt.done();
  assert.equal(attempt.id(), 'id-2');
  assert.equal(made, 2);
});

test('no ID is made until one is needed', () => {
  let made = 0;
  const attempt = createAttempt(() => `id-${++made}`);
  attempt.done();
  assert.equal(made, 0);
});
