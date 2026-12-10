import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toScanData } from '../src/api/response-data.ts';
import { toListId, toPageId, toSavedList, toSavedTitle, toSaveRequest } from '../src/api/vocab-data.ts';
import { authorizedFetch } from '../src/api/transport.ts';

const item = { word: 'dared', meaning: '감히 ~했다', example: 'They never dared to say so.',
  lemma: 'dare', surface_form: 'dared' };
const scanBody = (vocabulary, extra = {}) => ({ status: 'success', data: {
  extracted_text: 'They never dared to say so.', vocabulary,
  language: 'en', llm_model: 'claude-sonnet-5-5', prompt_version: 'v1', ...extra } });

test('a scan with storage fields becomes the DB save request', () => {
  const scan = toScanData(scanBody([item]));
  assert.deepEqual(toSaveRequest(scan, 'intermediate', 10, 'They never dared to say so.'), {
    page: { language: 'en', ocr_text: 'They never dared to say so.', confirmed_text: 'They never dared to say so.' },
    list: { llm_model: 'claude-sonnet-5-5', prompt_version: 'v1', meaning_language: 'ko',
      level: 'intermediate', requested_count: 10,
      entries: [{ lemma: 'dare', reading: null, surface_form: 'dared',
        context_meaning: '감히 ~했다', example_sentence: 'They never dared to say so.' }] },
  });
});

test('missing storage fields make the result unsaveable instead of guessed', () => {
  const { lemma, ...noLemma } = item;
  const { surface_form, ...noSurface } = item;
  for (const body of [scanBody([noLemma]), scanBody([noSurface]), scanBody([item], { language: 'fr' }),
    scanBody([item], { llm_model: undefined }), scanBody([item], { prompt_version: ' ' })]) {
    const scan = toScanData(body);
    assert.ok(scan, 'still a valid scan to display');
    assert.equal(toSaveRequest(scan, 'beginner', 10, 'text'), undefined);
  }
  assert.equal(toSaveRequest(toScanData(scanBody([item])), 'beginner', 10, '   '), undefined);
});

test('DB API success bodies are checked before use', () => {
  const ok = data => ({ status: 'success', data });
  assert.equal(toPageId(ok({ page_id: 'p1', content_hash: 'h', is_new: true })), 'p1');
  assert.equal(toListId(ok({ list_id: 'l1', generation_id: 'g', entry_count: 1, cache_hit: false })), 'l1');
  assert.equal(toSavedTitle(ok({ list_id: 'l1', title: '단어장', saved_at: '2026-10-21T00:00:00Z' })), '단어장');
  for (const body of [null, {}, ok({}), { status: 'error', data: { page_id: 'p1' } }]) {
    assert.equal(toPageId(body), undefined);
    assert.equal(toListId(body), undefined);
    assert.equal(toSavedTitle(body), undefined);
  }
});

test('a stored list converts to rows the vocabulary screen can show', () => {
  const entry = { position: 1, surface_form: '響いて', context_meaning: '울리다', example_sentence: '音が響いていた。',
    in_source: true, meaning_check: 'unchecked', words: { lemma: '響く', reading: 'ひびく' } };
  const body = { status: 'success', data: { id: 'l1', title: '단어장', saved_at: null, page_id: 'p', generation_id: 'g',
    vocab_entries: [entry] } };
  assert.deepEqual(toSavedList(body), { id: 'l1', title: '단어장', savedAt: null, vocabulary: [{
    word: '響く', reading: 'ひびく', meaning: '울리다', example: '音が響いていた。', lemma: '響く', surfaceForm: '響いて' }] });
  body.data.vocab_entries = [{ ...entry, context_meaning: ' ' }];
  assert.equal(toSavedList(body), undefined);
});

test('JSON and GET requests carry the user JWT; only JSON sets a content type', async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push(init); return new Response('{}', { status: 200 }); };
  try {
    const signal = new AbortController().signal;
    await authorizedFetch('http://api/x', '{"a":1}', signal, async () => 'jwt');
    await authorizedFetch('http://api/y', null, signal, async () => 'jwt');
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].body, '{"a":1}');
  assert.equal(calls[0].headers['Content-Type'], 'application/json');
  assert.equal(calls[1].method, 'GET');
  assert.equal(calls[1].body, undefined);
  assert.equal(calls[1].headers['Content-Type'], undefined);
  assert.ok(calls.every(init => init.headers.Authorization === 'Bearer jwt'));
});

test('an AI v11 scan saves with its meaning language, model and page sentence', () => {
  const scan = toScanData({ status: 'success', data: { extracted_text: '昨日、公園を歩きました。',
    vocabulary: [{ lemma: '歩く', surface_form: '歩きました', reading: 'あるく', context_meaning: 'to walk',
      example_sentence: '昨日、公園を歩きました。', source_context: '昨日、公園を歩きました。' }],
    metadata: { source_language: 'ja', meaning_language: 'en', model: 'claude-sonnet-5-5',
      prompt_version: 'miri-vocab-1.1.1' } } });
  const request = toSaveRequest(scan, 'beginner', 5, scan.extractedText);
  assert.equal(request.page.language, 'ja');
  assert.deepEqual({ ...request.list, entries: undefined }, { llm_model: 'claude-sonnet-5-5',
    prompt_version: 'miri-vocab-1.1.1', meaning_language: 'en', level: 'beginner', requested_count: 5, entries: undefined });
  assert.deepEqual(request.list.entries, [{ lemma: '歩く', reading: 'あるく', surface_form: '歩きました',
    context_meaning: 'to walk', example_sentence: '昨日、公園を歩きました。' }]);
});
