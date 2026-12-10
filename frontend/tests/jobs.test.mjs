import assert from 'node:assert/strict';
import test from 'node:test';
import { createJobStore, isSameRequest } from '../src/api/job-store.ts';
import { parseJobInfo, toFoundJob, toJob, toJobId, toJobResult, toRetakeReason } from '../src/api/jobs-data.ts';
import { translations } from '../src/strings.ts';

const result = (extra = {}) => ({
  page_id: 'p1', vocabulary_list_id: 'l1', entry_count: 1, summary_status: 'ok', summary_available: true, indexed: true,
  settings: { level: 'beginner', meaning_language: 'ko' }, llm_model: 'qwen3:8b', prompt_version: 'v1', requested_count: 10, ...extra,
});
const row = (extra = {}) => ({ job_id: 'j1', id: 'j1', status: 'running', stage: 'ocr', page_id: null, result: {}, error_code: null, ...extra });
const doneRow = (extra) => row({ status: 'done', page_id: 'p1', result: result(extra) });
const refs = toJob(doneRow()).refs;
const request = {
  bookId: 'b1', bookTitle: '책', pageNumber: 3, level: 'beginner', wordCount: 10, meaningLanguage: 'ko', photoUri: 'file:///a.jpg',
};
const info = { ...request, requestId: 'r1', jobId: 'j1', startedAt: 0 };

// --- responses ----------------------------------------------------------------

test('a job is read in every state', () => {
  assert.equal(toJobId({ job_id: 'j1', status: 'pending', is_new: true }), 'j1');
  assert.equal(toJobId({ status: 'pending' }), undefined);
  assert.deepEqual(toJob(row({ status: 'pending', stage: null })), { status: 'pending' });
  assert.deepEqual(toJob(row({ stage: 'summary' })), { status: 'running', stage: 'summary' });
  assert.deepEqual(toJob(row({ stage: 'new stage' })), { status: 'running', stage: null });
  assert.equal(refs.pageId, 'p1');
  assert.equal(refs.indexed, true);
  assert.equal(toJob(doneRow({ vocabulary_list_id: null })).refs.listId, null);
  assert.equal(toJob(row({ status: 'cancelled' })), undefined);
  assert.equal(toJob(null), undefined);
});

test('a finished job without its references is not shown as finished', () => {
  for (const bad of [{ page_id: null }, { settings: {} }, { llm_model: null }, { requested_count: 0 }, { vocabulary_list_id: 5 }]) {
    assert.equal(toJob(doneRow(bad)), undefined, JSON.stringify(bad));
  }
});

test('a failed job: what was stored is told apart', () => {
  const failed = (extra) => toJob(row({ status: 'failed', error_code: 'HTTP_422', ...extra }));
  assert.deepEqual(failed({}), { status: 'failed', code: 'HTTP_422', pageStored: false, refs: null });
  assert.deepEqual(failed({ page_id: 'p1', result: result({ vocabulary_list_id: null }) }), { status: 'failed', code: 'HTTP_422', pageStored: true, refs: null });
  assert.equal(failed({ page_id: 'p1', result: result({ indexed: undefined }) }).refs.listId, 'l1');
});

test('a job found by its request ID; none is an answer, a broken row is not', () => {
  assert.equal(toFoundJob(null), null);
  assert.equal(toFoundJob(row()).jobId, 'j1');
  assert.equal(toFoundJob({ ...row(), id: undefined }), undefined);
});

test('the job on the phone survives storage; a broken one is thrown away', () => {
  assert.deepEqual(parseJobInfo(JSON.stringify(info)), info);
  assert.deepEqual(parseJobInfo(JSON.stringify({ ...info, jobId: null })).jobId, null);
  for (const bad of [{ requestId: '' }, { jobId: 3 }, { level: 'x' }, { pageNumber: '3' }, { meaningLanguage: 'fr' }, { photoUri: undefined }]) {
    assert.equal(parseJobInfo(JSON.stringify({ ...info, ...bad })), undefined, JSON.stringify(bad));
  }
  assert.equal(parseJobInfo(null), undefined);
  assert.equal(parseJobInfo('nope'), undefined);
});

const entry = { position: 1, surface_form: 'harshest', context_meaning: '혹독한', example_sentence: 'the harshest weather', in_source: true, words: { lemma: 'harsh', reading: null } };
const rows = (extra = {}) => ({
  entries: [entry],
  textResults: [{ task: 'summarize', target_language: 'ko', summary: '요약', details: {}, status: 'ok', created_at: 'x' }],
  page: { language: 'en', ocr_text: 'the harshest weather', confirmed_text: 'the harshest weather', version: 2 },
  ...extra,
});

test('the results are built from what the job stored', () => {
  const data = toJobResult(rows(), refs, info);
  assert.equal(data.vocabulary[0].word, 'harsh');
  assert.equal(data.vocabulary[0].lemma, 'harsh');
  assert.equal(data.vocabulary[0].surfaceForm, 'harshest');
  assert.deepEqual(data.summary.points, ['요약']);
  assert.deepEqual(data.bookPage, { bookId: 'b1', pageNumber: 3, pageId: 'p1', version: 2 });
  assert.equal(data.listId, 'l1');
  assert.equal(data.requestedCount, 10);
});

test('no words, no summary and broken rows are told apart', () => {
  const none = toJobResult(rows({ entries: null }), { ...refs, listId: null }, info);
  assert.deepEqual(none.vocabulary, []);
  assert.equal('listId' in none, false);
  assert.equal(toJobResult(rows({ textResults: [] }), { ...refs, summaryStatus: 'error' }, info).summary.status, 'error');
  assert.equal(toJobResult(rows(), { ...refs, summaryStatus: 'disabled' }, info).summary.status, 'disabled');
  // All points refused by the server's check: nothing is stored.
  assert.deepEqual(toJobResult(rows({ textResults: [] }), { ...refs, summaryStatus: 'needs_review' }, info).summary, { status: 'needs_review', points: [], warnings: [] });
  assert.equal(toJobResult(rows({ entries: [] }), refs, info), undefined, 'a list without words');
  assert.equal(toJobResult(rows({ entries: [{}] }), refs, info), undefined);
  assert.equal(toJobResult(rows({ page: null }), refs, info), undefined);
});

// --- following it -------------------------------------------------------------------

const ok = (data) => ({ ok: true, data });
const fail = (kind) => ({ ok: false, error: { kind, message: kind } });
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

function fake({ creates = [], checks = [], finds = [], loads = [], prepares = [], stored } = {}) {
  const log = [];
  let storage = stored;
  let ids = 0;
  let time = 0;
  const stores = [];
  const next = (list, or) => (list.length > 0 ? list.shift() : or);
  const store = createJobStore({
    prepare: async () => next(prepares, ok('a.jpg')),
    create: async (i) => { log.push(`create ${i.requestId} stored:${storage?.requestId}`); return next(creates, ok('j1')); },
    find: async (id) => { log.push(`find ${id}`); return next(finds, ok(null)); },
    check: async (id) => { log.push(`check ${id}`); return next(checks, ok(toJob(doneRow()))); },
    load: async () => { log.push('load'); return next(loads, ok(toJobResult(rows(), refs, info))); },
    read: async () => storage,
    write: async (i) => { storage = i ?? undefined; },
    onStored: (i, r) => stores.push(r?.pageId ?? null),
    wait: async () => { time += 60_000; },
    newId: () => `r${++ids}`,
    now: () => time,
    pollMs: 1,
  });
  return { store, log, stores, storage: () => storage, setTime: (t) => { time = t; } };
}

test('sent once, followed through its stages, then the results', async () => {
  const seen = [];
  const { store, log, stores, storage } = fake({ checks: [ok({ status: 'pending' }), ok({ status: 'running', stage: 'summary' }), ok(toJob(doneRow()))] });
  store.subscribe(() => seen.push(store.get().step + (store.get().stage ? ':' + store.get().stage : '')));
  await Promise.all([store.start(request), store.start(request)]);
  assert.equal(store.get().step, 'done');
  assert.deepEqual(log, ['create r1 stored:r1', 'check j1', 'check j1', 'check j1', 'load']);
  assert.deepEqual([...new Set(seen)], ['preparing', 'sending', 'running:queued', 'running:summary', 'loading', 'done']);
  assert.deepEqual(stores, ['p1']);
  assert.equal(storage().jobId, 'j1', 'kept until the words are saved');
  await store.start(request);
  assert.equal(log.filter((l) => l.startsWith('create')).length, 1, 'a result is not replaced');
  await store.forget();
  assert.equal(store.get().step, 'idle');
  assert.equal(storage(), undefined);
});

test('the answer to the upload is lost: found by its ID, not sent again', async () => {
  for (const kind of ['network', 'timeout', 'busy', 'server']) {
    const { store, log } = fake({ creates: [fail(kind)], finds: [ok({ jobId: 'j7', job: { status: 'pending' } })] });
    await store.start(request);
    assert.equal(store.get().step, 'done', kind);
    assert.deepEqual(log, ['create r1 stored:r1', 'find r1', 'check j7', 'load']);
  }
});

test('not on the server: sending again uses the same ID', async () => {
  const { store, log } = fake({ creates: [fail('network'), ok('j1')] });
  await store.start(request);
  assert.equal(store.get().step, 'sendFailed');
  assert.equal(store.get().error.message, 'network');
  await store.retry();
  assert.equal(store.get().step, 'done');
  assert.deepEqual(log.filter((l) => l.startsWith('create')), ['create r1 stored:r1', 'create r1 stored:r1']);
});

test('what can not work again is told apart', async () => {
  for (const [kind, failure] of [['invalid', 'photo'], ['notFound', 'book'], ['auth', 'other'], ['conflict', 'other']]) {
    const { store, log } = fake({ creates: [fail(kind)] });
    await store.start(request);
    assert.equal(store.get().step, 'sendFailed', kind);
    assert.equal(store.get().failure, failure, kind);
    assert.equal(log.some((l) => l.startsWith('find')), false, 'the answer was clear');
  }
  const photo = fake({ prepares: [fail('invalid')] });
  await photo.store.start(request);
  assert.equal(photo.store.get().failure, 'photo');
  assert.deepEqual(photo.log, []);
});

test('the reason to take the photo again, and nothing else', () => {
  for (const reason of Object.keys(translations.ko.errors.retakeReasons)) assert.equal(toRetakeReason(reason), reason);
  for (const code of ['HTTP_422', 'JOB_FAILED', '', 'toString', 'image_too_dark']) assert.equal(toRetakeReason(code), undefined, code);
});

test('failed jobs: the photo, the words, the book, or the server', async () => {
  const cases = [
    [{ error_code: 'HTTP_422' }, 'photo'],
    [{ error_code: 'HTTP_422', page_id: 'p1' }, 'words'],
    [{ error_code: 'IMAGE_TOO_DARK', stage: 'ocr' }, 'photo'],
    [{ error_code: 'IMAGE_TOO_BRIGHT' }, 'photo'],
    [{ error_code: 'MULTIPLE_PAGES_SUSPECTED' }, 'photo'],
    [{ error_code: 'NO_TEXT' }, 'photo'],
    [{ error_code: 'LOW_OCR_CONFIDENCE' }, 'photo'],
    [{ error_code: 'SOMETHING_NEW' }, 'other'],
    [{ error_code: 'HTTP_404' }, 'book'],
    [{ error_code: 'JOB_INTERRUPTED' }, 'other'],
    [{ error_code: 'HTTP_503' }, 'other'],
  ];
  for (const [extra, failure] of cases) {
    const { store, log } = fake({ checks: [ok(toJob(row({ status: 'failed', ...extra }))), ok(toJob(doneRow()))] });
    await store.start(request);
    assert.equal(store.get().step, 'failed');
    assert.equal(store.get().failure, failure, JSON.stringify(extra));
    await store.retry();
    assert.equal(store.get().step, 'done');
    assert.deepEqual(log.filter((l) => l.startsWith('create')), ['create r1 stored:r1', 'create r2 stored:r2'], 'a new job');
  }
});

test('only the preparation for questions failed: the words are shown', async () => {
  const { store, stores } = fake({ checks: [ok(toJob(row({ status: 'failed', error_code: 'HTTP_503', page_id: 'p1', result: result({ indexed: undefined }) })))] });
  await store.start(request);
  assert.equal(store.get().step, 'done');
  assert.deepEqual(stores, ['p1']);
});

test('no answer about the progress: keeps asking, says so', async () => {
  const seen = [];
  const { store } = fake({ checks: [fail('network'), fail('busy'), ok({ status: 'running', stage: 'ocr' }), ok(toJob(doneRow()))] });
  store.subscribe(() => { const s = store.get(); if (s.step === 'running') seen.push(s.offline); });
  await store.start(request);
  assert.equal(store.get().step, 'done');
  assert.deepEqual(seen, [false, true, true, false]);
});

test('the job is gone with its book', async () => {
  const { store } = fake({ checks: [fail('notFound')] });
  await store.start(request);
  assert.deepEqual([store.get().step, store.get().failure], ['failed', 'book']);
});

test('the results fail to load: only loading them is tried again', async () => {
  const { store, log } = fake({ loads: [fail('network')] });
  await store.start(request);
  assert.equal(store.get().step, 'loadFailed');
  await store.retry();
  assert.equal(store.get().step, 'done');
  assert.deepEqual(log.slice(1), ['check j1', 'load', 'load']);
});

test('far too long: a new one can be started', async () => {
  const pending = Array.from({ length: 9 }, () => ok({ status: 'running', stage: 'ocr' }));
  const { store } = fake({ checks: [...pending, ok(toJob(doneRow()))] });
  const stuck = [];
  store.subscribe(() => { const s = store.get(); if (s.step === 'running') stuck.push(s.stuck); });
  await store.start(request);
  assert.equal(stuck[0], false);
  assert.equal(stuck.at(-1), true);
});

test('after a restart it is followed, or looked for when its upload was unclear', async () => {
  const known = fake({ stored: info });
  await known.store.restore();
  assert.equal(known.store.get().step, 'done');
  assert.deepEqual(known.log, ['check j1', 'load']);

  const unclear = fake({ stored: { ...info, jobId: null }, finds: [ok({ jobId: 'j5', job: { status: 'pending' } })] });
  await unclear.store.restore();
  assert.equal(unclear.store.get().step, 'done');
  assert.deepEqual(unclear.log, ['find r1', 'check j5', 'load']);
  assert.equal(unclear.storage().jobId, 'j5');

  const never = fake({ stored: { ...info, jobId: null } });
  await never.store.restore();
  assert.equal(never.store.get().step, 'sendFailed');
  assert.equal(never.store.get().error.message, '', 'the screen says it did not start');
  await never.store.retry();
  assert.deepEqual(never.log.slice(0, 2), ['find r1', 'create r1 stored:r1'], 'the same ID');

  const offline = fake({ stored: { ...info, jobId: null }, finds: [fail('network')] });
  await offline.store.restore();
  assert.equal(offline.store.get().error.message, 'network', 'not known: not said that it did not start');

  const nothing = fake();
  await nothing.store.restore();
  assert.equal(nothing.store.get().step, 'idle');
});

test('forgetting it: a late answer changes nothing', async () => {
  let answer;
  const { store } = fake({ checks: [new Promise((resolve) => { answer = resolve; })] });
  const started = store.start(request);
  await flush();
  assert.equal(store.get().step, 'running');
  await store.forget();
  answer(ok(toJob(doneRow())));
  await started;
  assert.equal(store.get().step, 'idle');
});

test('the same request means the same photo, page and settings', () => {
  assert.equal(isSameRequest(info, request), true);
  for (const change of [{ photoUri: 'b' }, { bookId: 'b2' }, { pageNumber: 4 }, { level: 'advanced' }, { wordCount: 5 }, { meaningLanguage: 'ja' }]) {
    assert.equal(isSameRequest(info, { ...request, ...change }), false, JSON.stringify(change));
  }
});
