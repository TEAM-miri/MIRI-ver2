import assert from 'node:assert/strict';
import test from 'node:test';
import { createCache } from '../src/api/cache.ts';

test('invalidate drops every key under the prefixes and tells subscribers', () => {
  const cache = createCache();
  cache.set('/api/v1/books', ['a', 'b']);
  cache.set('/api/v1/books/b/pages', ['p1']);
  cache.set('/api/v1/pages/p1/results', { ok: 1 });
  cache.set('/api/v1/settings', { level: 'beginner' });
  const dropped = [];
  const unsubscribe = cache.subscribe((key) => dropped.push(key));

  cache.invalidate('/api/v1/books', '/api/v1/pages/p1');
  assert.deepEqual(dropped.sort(), ['/api/v1/books', '/api/v1/books/b/pages', '/api/v1/pages/p1/results']);
  assert.equal(cache.get('/api/v1/books'), undefined);
  assert.deepEqual(cache.get('/api/v1/settings'), { level: 'beginner' }, 'other keys stay');

  unsubscribe();
  cache.set('/api/v1/books', []);
  cache.invalidate('/api/v1/books');
  assert.equal(dropped.length, 3, 'no calls after unsubscribing');
});
