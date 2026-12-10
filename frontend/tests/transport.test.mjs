import assert from 'node:assert/strict';
import { test } from 'node:test';
import { authorizedFetch } from '../src/api/transport.ts';
import { createTokenProvider } from '../src/api/session.ts';

test('signup is single-flight and an existing session is reused', async () => {
  let signups = 0;
  let session = null;
  const provider = createTokenProvider({
    async getSession() { return { data: { session }, error: null }; },
    async signInAnonymously() {
      signups++;
      session = { access_token: 'one-user', expires_at: Date.now()/1000+3600 };
      return { data: { session }, error: null };
    },
    async refreshSession() { throw new Error('unexpected refresh'); },
  });
  assert.deepEqual(await Promise.all([provider(), provider()]), ['one-user','one-user']);
  assert.equal(await provider(), 'one-user');
  assert.equal(signups, 1);
});

test('failed refresh does not silently create a different anonymous user', async () => {
  const provider = createTokenProvider({
    async getSession() { return { data: { session: { access_token: 'expired', expires_at: 1 } }, error: null }; },
    async refreshSession() { return { data: { session: null }, error: new Error('expired') }; },
    async signInAnonymously() { assert.fail('must preserve identity'); },
  });
  await assert.rejects(provider(), /AUTH_FAILED/);
});

test('401 refreshes once, attaches user JWT and does not set multipart content-type', async () => {
  const original = globalThis.fetch;
  const tokens = [];
  globalThis.fetch = async (url, init) => {
    tokens.push(init.headers.Authorization);
    assert.equal(init.headers['Content-Type'], undefined);
    return new Response('{}', { status: tokens.length === 1 ? 401 : 200 });
  };
  try {
    const response = await authorizedFetch('https://backend.test/scan', new FormData(), new AbortController().signal,
      async refresh => refresh ? 'new-token' : 'old-token');
    assert.equal(response.status, 200);
    assert.deepEqual(tokens, ['Bearer old-token', 'Bearer new-token']);
  } finally { globalThis.fetch = original; }
});

test('429 does not retry a billable scan', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response('{}', { status: 429 }); };
  try {
    assert.equal((await authorizedFetch('https://backend.test', new FormData(), new AbortController().signal,
      async () => 'token')).status, 429);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = original; }
});

test('cancellation while authenticating never uploads the image', async () => {
  const controller = new AbortController();
  const request = authorizedFetch('https://must-not-be-called.test', new FormData(), controller.signal,
    () => new Promise(() => {}));
  controller.abort();
  await assert.rejects(request, /CANCELLED/);
});


test('concurrent forced refreshes share one request, including after a session read', async () => {
  let refreshes = 0;
  let releaseRead;
  const reading = new Promise(resolve => { releaseRead = resolve; });
  let releaseRefresh;
  const refreshing = new Promise(resolve => { releaseRefresh = resolve; });
  const provider = createTokenProvider({
    async getSession() {
      await reading;
      return { data: { session: { access_token: 'old', expires_at: Date.now()/1000+3600 } }, error: null };
    },
    async refreshSession() {
      refreshes++;
      await refreshing;
      return { data: { session: { access_token: 'new' } }, error: null };
    },
    async signInAnonymously() { assert.fail('must preserve identity'); },
  });
  const ordinary = provider();
  const first = provider(true);
  const second = provider(true);
  releaseRead();
  assert.equal(await ordinary, 'old');
  await new Promise(resolve => setImmediate(resolve));
  const third = provider(true);
  releaseRefresh();
  assert.deepEqual(await Promise.all([first, second, third]), ['new', 'new', 'new']);
  assert.equal(refreshes, 1);
});

test('PUT and DELETE send their method; DELETE has no body or content type', async () => {
  const original = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push([init.method, init.body ?? null, init.headers['Content-Type'] ?? null]);
    return new Response('{}', { status: 200 });
  };
  try {
    const signal = new AbortController().signal;
    await authorizedFetch('https://backend.test/pages/1/text', '{"text":"a"}', signal, async () => 't', 'PUT');
    await authorizedFetch('https://backend.test/books/1', null, signal, async () => 't', 'DELETE');
    await authorizedFetch('https://backend.test/books', null, signal, async () => 't');
    await authorizedFetch('https://backend.test/books', '{}', signal, async () => 't');
    assert.deepEqual(seen, [
      ['PUT', '{"text":"a"}', 'application/json'],
      ['DELETE', null, null],
      ['GET', null, null],
      ['POST', '{}', 'application/json'],
    ]);
  } finally { globalThis.fetch = original; }
});
