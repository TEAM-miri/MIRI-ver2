import assert from 'node:assert/strict';
import test from 'node:test';
import { createCache } from '../src/api/cache.ts';
import { confirmDelete } from '../src/api/confirm-delete.ts';

const ok = (data) => async () => ({ ok: true, data });
const fail = (kind) => async () => ({ ok: false, error: { kind, message: kind } });
const never = async () => assert.fail('must not be called');

test('rows the server deleted are confirmed right away', async () => {
  assert.deepEqual(await confirmDelete(ok(1), never, 'failed'), { ok: true, data: true });
});

test('"success, 0 rows" counts only when nothing is left', async () => {
  assert.deepEqual(await confirmDelete(ok(0), ok(0), 'failed'), { ok: true, data: true }, 'already gone');
  assert.deepEqual(await confirmDelete(ok(0), ok(1), 'failed'), { ok: false, error: { kind: 'server', message: 'failed' } });
  assert.equal((await confirmDelete(ok(0), fail('network'), 'failed')).ok, false, 'could not be checked');
});

test('a lost answer is settled by looking', async () => {
  for (const kind of ['network', 'timeout', 'busy', 'server']) {
    assert.deepEqual(await confirmDelete(fail(kind), ok(0), 'failed'), { ok: true, data: true }, kind);
    const still = await confirmDelete(fail(kind), ok(1), 'failed');
    assert.equal(still.ok, false);
    assert.equal(still.error.kind, kind, 'the first error is the one shown');
    assert.equal((await confirmDelete(fail(kind), fail('network'), 'failed')).ok, false, 'never assumed');
  }
});

test('a delete that was not sent, or not signed in, is not looked up', async () => {
  for (const kind of ['cancelled', 'auth']) assert.equal((await confirmDelete(fail(kind), never, 'failed')).error.kind, kind);
});

test('a deleted item leaves the cached list at once', () => {
  const cache = createCache();
  const events = [];
  cache.subscribe((key, event) => events.push([key, event]));
  cache.mutate('books:list', (list) => list.filter((id) => id !== 'a'));
  assert.deepEqual(events, [], 'nothing cached: nothing to change');
  cache.set('books:list', ['a', 'b']);
  cache.mutate('books:list', (list) => list.filter((id) => id !== 'a'));
  assert.deepEqual(cache.get('books:list'), ['b']);
  cache.invalidate('books:');
  assert.deepEqual(events, [['books:list', 'changed'], ['books:list', 'dropped']]);
});
