import assert from 'node:assert/strict';
import test from 'node:test';
import { createAskStore } from '../src/api/ask-store.ts';
import { createIndexer } from '../src/api/indexer.ts';
import { findParagraph, toChunks } from '../src/api/page-text.ts';
import {
  isOutdated,
  MAX_QUESTION_LENGTH,
  questionProblem,
  quotesPage,
  toAnswer,
  toHistory,
  toIndexed,
} from '../src/api/qa-data.ts';

// --- answers ----------------------------------------------------------------

const source = (extra = {}) => ({
  book_id: 'b1', paragraph_id: '7', page_id: 'p1', page_number: 3, version: 2, chunk_index: 0, content: '본문', ...extra,
});
const reply = (extra = {}, meta = {}) => ({
  book_id: 'b1', answer: '답', sources: [source()], metadata: { status: 'ok', pending_pages: [], ...meta }, ...extra,
});

test('an answer is read with its sources, by their IDs', () => {
  assert.deepEqual(toAnswer(reply({}, { pending_pages: [9, 2] }), 'b1'), {
    status: 'ok',
    answer: '답',
    sources: [{ pageId: 'p1', paragraphId: '7', pageNumber: 3, version: 2, chunkIndex: 0, content: '본문' }],
    pendingPages: [2, 9],
  });
});

test('an answer without a basis, or from another book, is never accepted', () => {
  assert.equal(toAnswer(reply({ sources: [] }), 'b1'), undefined);
  assert.equal(toAnswer(reply({ answer: ' ' }), 'b1'), undefined);
  assert.equal(toAnswer(reply({ book_id: 'b2' }), 'b1'), undefined);
  assert.equal(toAnswer(reply({ sources: [source(), source({ book_id: 'b2' })] }), 'b1'), undefined);
  assert.equal(toAnswer(reply({ sources: [source({ paragraph_id: 7 })] }), 'b1'), undefined, 'IDs are strings');
  assert.equal(toAnswer(reply({}, { status: 'no_evidence' }), 'b1'), undefined, 'says nothing was found, but answers');
  assert.equal(toAnswer(reply({}, { status: 'other' }), 'b1'), undefined);
  assert.equal(toAnswer(reply({}, { pending_pages: undefined }), 'b1'), undefined);
});

test('"no evidence" and "not ready" are their own results', () => {
  const none = { answer: null, sources: [] };
  assert.deepEqual(toAnswer(reply(none, { status: 'no_evidence' }), 'b1'), { status: 'no_evidence', pendingPages: [] });
  assert.deepEqual(toAnswer(reply(none, { status: 'index_pending', pending_pages: [1] }), 'b1'), {
    status: 'index_pending',
    pendingPages: [1],
  });
});

test('whether the answer is in the history: its ID, not stored, or not told', () => {
  const id = (history) => toAnswer(reply({ history }), 'b1').historyId;
  assert.equal(id({ saved: true, qa_id: 'q1', is_new: true }), 'q1');
  assert.equal(id({ saved: false, reason: 'history_unavailable' }), null);
  for (const odd of [undefined, null, {}, { saved: true }, { saved: 'yes', qa_id: 'q1' }]) assert.equal(id(odd), undefined);
  // An answer given again says whether its text is still the newest.
  assert.equal(toAnswer(reply({ sources: [source({ is_latest: false })] }), 'b1').sources[0].isLatest, false);
});

test('a prepared page is confirmed by its own ID', () => {
  assert.equal(toIndexed({ page_id: 'p1', indexed: true, is_new: false, saved_count: 3 }, 'p1'), true);
  assert.equal(toIndexed({ page_id: 'p2', indexed: true }, 'p1'), undefined);
  assert.equal(toIndexed({ page_id: 'p1', indexed: false }, 'p1'), undefined);
});

test('a question has 1 to 2000 characters', () => {
  assert.equal(questionProblem('무엇인가요?'), undefined);
  assert.equal(questionProblem('  \n'), 'empty');
  assert.equal(questionProblem('가'.repeat(MAX_QUESTION_LENGTH)), undefined);
  assert.equal(questionProblem('가'.repeat(MAX_QUESTION_LENGTH + 1)), 'tooLong');
});

// --- history ----------------------------------------------------------------

const logSource = (extra = {}) => ({
  rank: 1, paragraph_id: 7, page_id: 'p1', page_number: 3, version: 2, similarity: 0.8, content: '본문', is_latest: true, ...extra,
});
const log = (extra = {}) => ({
  qa_id: 'q1', question: 'Q', answer: '답', llm_model: 'm', created_at: '2026-11-25T00:00:00Z', sources: [logSource()], ...extra,
});

test('the history is read with its sources, by their IDs', () => {
  assert.deepEqual(toHistory({ logs: [log()], next_before: null }), [{
    id: 'q1', question: 'Q', askedAt: '2026-11-25T00:00:00Z',
    answer: {
      status: 'ok', answer: '답', pendingPages: [], historyId: 'q1',
      sources: [{ pageId: 'p1', paragraphId: '7', pageNumber: 3, version: 2, chunkIndex: null, content: '본문', isLatest: true }],
    },
  }]);
  assert.deepEqual(toHistory({ logs: [] }), []);
  for (const bad of [null, [], {}, { logs: {} }]) assert.equal(toHistory(bad), undefined);
});

test('a deleted paragraph keeps only its page', () => {
  for (const gone of [{ paragraph_id: null, content: null, is_latest: false }, { content: null }]) {
    const [entry] = toHistory({ logs: [log({ sources: [logSource(gone)] })] });
    assert.deepEqual(entry.answer.sources, [{ gone: true, pageNumber: 3, version: 2 }]);
    assert.equal(isOutdated(entry.answer, undefined), true);
  }
});

test('a broken entry, or an answer without a basis, is left out and hides no other', () => {
  const broken = [
    5, log({ sources: [] }), log({ sources: undefined }), log({ answer: ' ' }), log({ qa_id: null }), log({ created_at: '' }),
    log({ sources: [logSource(), logSource({ page_number: 0 })] }), log({ sources: [logSource({ is_latest: 'yes' })] }),
    log({ sources: [logSource({ page_id: null })] }),
  ];
  assert.deepEqual(toHistory({ logs: [...broken, log({ qa_id: 'q2' })] }).map((entry) => entry.id), ['q2']);
});

test('an answer is told to quote a page', () => {
  assert.equal(quotesPage(toAnswer(reply(), 'b1'), 3), true);
  assert.equal(quotesPage(toAnswer(reply(), 'b1'), 4), false);
  assert.equal(quotesPage({ status: 'no_evidence', pendingPages: [] }, 3), false);
});

test('an answer is outdated when a source page changed or is gone; unknown is not claimed', () => {
  const answer = toAnswer(reply(), 'b1');
  const page = (pageId) => ({ pageId, pageNumber: 3, version: 2, indexed: true });
  assert.equal(isOutdated(answer, [page('p1')]), false);
  assert.equal(isOutdated(answer, [page('p9')]), true, 'the page has a newer text');
  assert.equal(isOutdated(answer, []), true, 'the page was deleted');
  assert.equal(isOutdated(answer, undefined), false);
  const [old] = toHistory({ logs: [log({ sources: [logSource({ is_latest: false })] })] });
  assert.equal(isOutdated(old.answer, undefined), true, 'the server says so');
  assert.equal(isOutdated({ status: 'no_evidence', pendingPages: [] }, []), false);
});

// --- paragraphs on a page -----------------------------------------------------

test('a paragraph is found by its ID, also when another one has the same words', () => {
  const text = 'Yes.\n\nNo.\n\nYes.';
  const chunks = toChunks([
    { id: 1, chunk_index: 0, content: 'Yes.', embed_model: 'm' },
    { id: 2, chunk_index: 1, content: 'No.', embed_model: 'm' },
    { id: 3, chunk_index: 2, content: 'Yes.', embed_model: 'm' },
    { id: 8, chunk_index: 0, content: 'No.', embed_model: 'other' },
  ]);
  assert.deepEqual(findParagraph(text, chunks, '1'), { start: 0, end: 4 });
  assert.deepEqual(findParagraph(text, chunks, '3'), { start: 11, end: 15 });
  assert.deepEqual(findParagraph(text, chunks, '8'), { start: 6, end: 9 }, 'each model has its own set');
  assert.equal(findParagraph(text, chunks, '99'), undefined);
  assert.equal(findParagraph('Other text', chunks, '1'), undefined);
  assert.equal(toChunks([{ id: 1, chunk_index: 0, content: '' }]), undefined);
});

// --- preparing pages ------------------------------------------------------------

const job = (pageId, bookId = 'b1') => ({ bookId, pageId });
const ok = { ok: true, data: true };
const fail = (kind) => ({ ok: false, error: { kind, message: kind } });
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

// A fake server whose answers are given one by one.
function fakeIndexer() {
  const calls = [];
  const waits = [];
  const changed = [];
  const indexer = createIndexer({
    index: ({ pageId }) => new Promise((resolve) => calls.push({ pageId, answer: resolve })),
    wait: () => new Promise((resolve) => waits.push(resolve)),
    retryDelayMs: 1,
    onChanged: (bookId) => changed.push(bookId),
  });
  const step = (pageId) => indexer.snapshot().get(pageId)?.step;
  return { indexer, calls, waits, changed, step };
}

test('pages are prepared one at a time, each once', async () => {
  const { indexer, calls, changed, step } = fakeIndexer();
  indexer.enqueue(job('p1'), job('p2'));
  indexer.enqueue(job('p1')); // already on its way
  await settle();
  assert.deepEqual(calls.map((c) => c.pageId), ['p1']);
  assert.equal(step('p1'), 'running');
  assert.equal(step('p2'), 'waiting');
  calls[0].answer(ok);
  await settle();
  assert.equal(step('p1'), undefined, 'the server list says the rest');
  assert.deepEqual(calls.map((c) => c.pageId), ['p1', 'p2']);
  calls[1].answer(ok);
  await settle();
  assert.deepEqual(changed, ['b1', 'b1']);
  assert.equal(indexer.snapshot().size, 0);
});

test('a busy server gets one more try later, then it is shown as failed', async () => {
  const { indexer, calls, waits, step } = fakeIndexer();
  indexer.enqueue(job('p1'));
  await settle();
  calls[0].answer(fail('busy'));
  await settle();
  assert.equal(step('p1'), 'waiting');
  assert.equal(calls.length, 1, 'not sent again right away');
  waits[0]();
  await settle();
  calls[1].answer(fail('busy'));
  await settle();
  assert.equal(step('p1'), 'failed');
  assert.equal(indexer.snapshot().get('p1').canRetry, true);
  assert.equal(calls.length, 2);
  indexer.enqueue(job('p1')); // the user tries again
  await settle();
  calls[2].answer(ok);
  await settle();
  assert.equal(step('p1'), undefined);
});

test('a refused page is not tried again, and a replaced one is not a failure', async () => {
  const { indexer, calls, changed, step } = fakeIndexer();
  indexer.enqueue(job('p1'), job('p2'));
  await settle();
  calls[0].answer(fail('invalid'));
  await settle();
  assert.equal(step('p1'), 'failed');
  assert.equal(indexer.snapshot().get('p1').canRetry, false);
  calls[1].answer(fail('conflict'));
  await settle();
  assert.equal(step('p2'), undefined);
  assert.deepEqual(changed, ['b1']);
});

test('deleted pages and books are forgotten, also in the middle of it', async () => {
  const { indexer, calls, waits, changed, step } = fakeIndexer();
  indexer.enqueue(job('p1'), job('p2'), job('x1', 'b2'));
  await settle();
  indexer.drop(['p2']);
  indexer.dropBook('b1');
  calls[0].answer(ok);
  await settle();
  assert.equal(step('p1'), undefined);
  assert.deepEqual(changed, [], 'nothing to reload for a deleted book');
  assert.deepEqual(calls.map((c) => c.pageId), ['p1', 'x1']);
  calls[1].answer(fail('busy'));
  await settle();
  indexer.dropBook('b2');
  waits[0]();
  await settle();
  assert.equal(calls.length, 2, 'not tried again after the delete');
  assert.equal(indexer.snapshot().size, 0);
});

// --- asking -----------------------------------------------------------------------

function fakeStore() {
  const sent = [];
  const answeredBooks = [];
  let ids = 0;
  const store = createAskStore({
    send: (bookId, question, language, signal, requestId) =>
      new Promise((resolve) => sent.push({ bookId, question, language, signal, requestId, answer: resolve })),
    onAnswered: (bookId) => answeredBooks.push(bookId),
    newId: () => `id${++ids}`,
    now: () => 0,
  });
  return { store, sent, answeredBooks };
}
const answered = (history = { saved: true, qa_id: 'q1', is_new: true }) => ({ ok: true, data: toAnswer(reply({ history }), 'b1') });

test('a question is sent once, and its answer is in the history', async () => {
  const { store, sent, answeredBooks } = fakeStore();
  store.setDraft('b1', 'Q ');
  void store.ask('b1', 'Q', 'ko');
  void store.ask('b1', 'Q', 'ko');
  assert.equal(sent.length, 1);
  assert.equal(store.get('b1').step, 'asking');
  sent[0].answer(answered());
  await settle();
  assert.equal(store.get('b1').step, 'answered');
  assert.equal(store.get('b1').kept, 'yes');
  assert.equal(store.get('b1').entry.id, 'q1', 'the same as in the history, to show it once');
  assert.deepEqual(answeredBooks, ['b1']);
  assert.equal(store.draft('b1'), '', 'the asked question leaves the box');
});

test('a failed question stays in the box; a lost answer is called unclear', async () => {
  for (const [kind, unclear] of [['busy', false], ['conflict', false], ['network', true], ['timeout', true]]) {
    const { store, sent, answeredBooks } = fakeStore();
    store.setDraft('b1', 'Q');
    void store.ask('b1', 'Q', 'ko');
    sent[0].answer(fail(kind));
    await settle();
    assert.equal(store.get('b1').step, 'failed');
    assert.equal(store.get('b1').unclear, unclear, kind);
    assert.equal(store.draft('b1'), 'Q');
    assert.equal(answeredBooks.length, 0);
  }
});

test('"not ready" is shown but not kept, and the question stays', async () => {
  const { store, sent, answeredBooks } = fakeStore();
  store.setDraft('b1', 'Q');
  void store.ask('b1', 'Q', 'ko');
  sent[0].answer({ ok: true, data: { status: 'index_pending', pendingPages: [1] } });
  await settle();
  assert.equal(store.get('b1').kept, 'no');
  assert.equal(answeredBooks.length, 0);
  assert.equal(store.draft('b1'), 'Q');
});

test('"no evidence" is not a failure to keep it', async () => {
  const { store, sent } = fakeStore();
  store.setDraft('b1', 'Q');
  void store.ask('b1', 'Q', 'ko');
  sent[0].answer({ ok: true, data: { status: 'no_evidence', pendingPages: [] } });
  await settle();
  assert.equal(store.get('b1').kept, 'no');
  assert.equal(store.draft('b1'), '');
});

test('an answer that could not be kept says so; not told says nothing', async () => {
  for (const [history, kept] of [[{ saved: false, reason: 'history_unavailable' }, 'failed'], [null, 'no']]) {
    const { store, sent } = fakeStore();
    void store.ask('b1', 'Q', 'ko');
    sent[0].answer(answered(history));
    await settle();
    assert.equal(store.get('b1').kept, kept);
    assert.equal(store.get('b1').entry.id, 'id1');
  }
});

test('the same question again keeps its ID only when an answer may exist', async () => {
  const idsAfter = async (...steps) => {
    const { store, sent } = fakeStore();
    for (const [question, language, kind] of steps) {
      void store.ask('b1', question, language);
      if (kind === 'stop') store.stop('b1');
      sent.at(-1).answer(kind === 'ok' ? answered() : fail(kind));
      await settle();
    }
    return sent.map((item) => item.requestId);
  };
  assert.deepEqual(await idsAfter(['Q', 'ko', 'timeout'], ['Q', 'ko', 'network'], ['Q', 'ko', 'ok']), ['id1', 'id1', 'id1']);
  assert.deepEqual(await idsAfter(['Q', 'ko', 'stop'], ['Q', 'ko', 'ok']), ['id1', 'id1'], 'stopped waiting');
  assert.deepEqual(await idsAfter(['Q', 'ko', 'timeout'], ['Q2', 'ko', 'ok']), ['id1', 'id2'], 'another question');
  assert.deepEqual(await idsAfter(['Q', 'ko', 'timeout'], ['Q', 'en', 'ok']), ['id1', 'id2'], 'another language');
  assert.deepEqual(await idsAfter(['Q', 'ko', 'ok'], ['Q', 'ko', 'ok']), ['id1', 'id2'], 'asked anew');
  for (const kind of ['conflict', 'server', 'busy', 'notFound']) {
    assert.deepEqual(await idsAfter(['Q', 'ko', kind], ['Q', 'ko', 'ok']), ['id1', 'id2'], kind);
  }
});

test('a late answer after stopping, or for a deleted book, is thrown away', async () => {
  const { store, sent, answeredBooks } = fakeStore();
  store.setDraft('b1', 'Q');
  void store.ask('b1', 'Q', 'ko');
  store.stop('b1');
  assert.equal(sent[0].signal.aborted, true);
  sent[0].answer(answered());
  await settle();
  assert.equal(store.get('b1').step, 'idle');
  assert.equal(store.draft('b1'), 'Q', 'stopping keeps the question');
  void store.ask('b1', 'Q', 'ko');
  store.drop('b1');
  sent[1].answer(answered());
  await settle();
  assert.equal(store.get('b1').step, 'idle');
  assert.equal(store.draft('b1'), '');
  assert.equal(answeredBooks.length, 0);
});
