import assert from 'node:assert/strict';
import test from 'node:test';
import { findWord, toParagraphs, toSourcePage, toUtf16Offset } from '../src/api/page-text.ts';
import { toScanData } from '../src/api/response-data.ts';
import { describeResults } from '../src/api/results-data.ts';

const item = (extra = {}) => ({
  lemma: 'harsh',
  surface_form: 'harshest',
  reading: null,
  context_meaning: '혹독한',
  example_sentence: 'in the harshest weather.',
  source_context: 'in the harshest weather.',
  ...extra,
});
const summaryOk = {
  summary_points: [{ text: '요약', source_ids: ['p0'] }],
  summary_warnings: [],
  summary_metadata: { status: 'ok' },
};
const summaryError = { summary_points: [], summary_warnings: [], summary_metadata: { status: 'error' } };

function scan({ items = [item()], meta = {}, summary = summaryOk } = {}) {
  return toScanData({
    status: 'success',
    data: { extracted_text: 'in the harshest weather.', vocabulary: items, metadata: { status: 'ok', ...meta }, ...summary },
  });
}

// --- statuses ---------------------------------------------------------------

test('both parts made: complete, nothing to report', () => {
  assert.deepEqual(describeResults(scan(), 1), { words: 'done', summary: 'done', partial: undefined, shortfall: undefined });
});

test('only one part made is partial, whichever one it is', () => {
  const wordsOnly = describeResults(scan({ summary: summaryError }), 1);
  assert.equal(wordsOnly.summary, 'failed');
  assert.equal(wordsOnly.partial, 'wordsOnly');

  const summaryOnly = scan({ items: [], meta: { status: 'error' } });
  assert.deepEqual(summaryOnly.vocabulary, []);
  assert.equal(describeResults(summaryOnly, 10).words, 'failed');
  assert.equal(describeResults(summaryOnly, 10).partial, 'summaryOnly');

  // A backend without summaries isn't a full success either.
  const none = describeResults(scan({ summary: {} }), 1);
  assert.equal(none.summary, 'missing');
  assert.equal(none.partial, 'wordsOnly');
});

test('a failed word list without a summary is an error, not a result', () => {
  assert.equal(scan({ items: [], meta: { status: 'error' }, summary: summaryError }), undefined);
  assert.equal(scan({ items: [], meta: { status: 'ok' } }), undefined);
});

test('empty is neither failed nor partial', () => {
  const view = describeResults(scan({ items: [], meta: { status: 'no_candidates' } }), 10);
  assert.equal(view.words, 'empty');
  assert.equal(view.partial, undefined);
  assert.equal(view.shortfall, undefined, '"no words" is said on its own');

  const noText = describeResults(scan({ summary: { ...summaryError, summary_metadata: { status: 'no_text' } } }), 1);
  assert.equal(noText.summary, 'empty');
  assert.equal(noText.partial, undefined);

  const explained = { summary_points: [], summary_warnings: ['too short'], summary_metadata: { status: 'needs_review' } };
  assert.equal(describeResults(scan({ summary: explained }), 1).summary, 'empty');
});

test('a summary the server was told not to make is not reported', () => {
  const view = describeResults(scan({ summary: { ...summaryError, summary_metadata: { status: 'disabled' } } }), 1);
  assert.equal(view.summary, undefined);
  assert.equal(view.partial, undefined);
});

test('validation warnings make a part "review"', () => {
  const flagged = scan({
    meta: { status: 'needs_review', validation_warnings: [{ code: 'candidate_skipped', reason: 'duplicate_lemma' }, { code: 'refill_failed' }] },
  });
  assert.deepEqual(flagged.wordWarnings, ['skipped', 'refillFailed']);
  assert.equal(describeResults(flagged, 1).words, 'review');
  // Flagged without details, and an unknown code, are still shown as "check".
  assert.equal(describeResults(scan({ meta: { status: 'needs_review' } }), 1).words, 'review');
  assert.deepEqual(scan({ meta: { validation_warnings: [{ code: 'new_code' }] } }).wordWarnings, ['other']);
  // Already corrected by the AI: nothing to check.
  const corrected = scan({ meta: { validation_warnings: [{ code: 'reading_corrected' }, { code: 'suru_form_corrected' }] } });
  assert.equal(corrected.wordWarnings, undefined);
  assert.equal(describeResults(corrected, 1).words, 'done');

  const warned = { ...summaryOk, summary_warnings: ['흐린 글자'], summary_metadata: { status: 'needs_review' } };
  assert.equal(describeResults(scan({ summary: warned }), 1).summary, 'review');
});

test('fewer words than asked for is reported, with the server count first', () => {
  assert.deepEqual(describeResults(scan(), 10).shortfall, { asked: 10, got: 1 });
  assert.deepEqual(describeResults(scan({ meta: { requested_word_count: 5 } }), 10).shortfall, { asked: 5, got: 1 });
  assert.equal(describeResults(scan({ meta: { requested_word_count: 1 } }), 10).shortfall, undefined);
  assert.equal(scan({ meta: { requested_word_count: '5' } }).requestedCount, undefined);
});

// --- word fields ------------------------------------------------------------

test('part of speech and position are read only when valid', () => {
  const [word] = scan({ items: [item({ pos: 'adjective', source_offset: 7 })] }).vocabulary;
  assert.equal(word.pos, 'adjective');
  assert.equal(word.sourceOffset, 7);
  const [odd] = scan({ items: [item({ pos: 'gerund', source_offset: -1 })] }).vocabulary;
  assert.equal('pos' in odd, false);
  assert.equal('sourceOffset' in odd, false);
  // The DB's `position` is the display order, never a place in the text.
  assert.equal('sourceOffset' in scan({ items: [item({ position: 1 })] }).vocabulary[0], false);
});

test('only the words whose reading was not verified are marked', () => {
  const result = scan({
    items: [item({ lemma: '躊躇', reading: 'ちゅうちょ' }), item({ lemma: '扉', reading: 'とびら' })],
    meta: { validation_warnings: [{ code: 'reading_unverified', lemma: '扉' }] },
  });
  assert.equal(result.vocabulary[0].readingUnverified, undefined);
  assert.equal(result.vocabulary[1].readingUnverified, true);
  assert.deepEqual(result.wordWarnings, ['reading']);
});

// --- finding a word on its page -----------------------------------------------

test('offsets count characters, like Python', () => {
  assert.equal(toUtf16Offset('abc', 2), 2);
  assert.equal(toUtf16Offset('📖abc', 1), 2);
  assert.equal(toUtf16Offset('𠮷野家', 1), 2);
  assert.equal(toUtf16Offset('abc', 3), 3);
  assert.equal(toUtf16Offset('abc', 4), undefined);
  assert.equal(toUtf16Offset('abc', -1), undefined);
  assert.equal(toUtf16Offset('abc', Number.NaN), undefined);
});

test('a word is highlighted at its position, only if it is really there', () => {
  const text = '📖 a cat and a cat.';
  assert.deepEqual(findWord(text, { offset: 14, surfaceForm: 'cat' }), { start: 15, end: 18 });
  assert.equal(text.slice(15, 18), 'cat', 'one more than the offset: the emoji takes two units');
  // Wrong position, no sentence: nothing is guessed.
  assert.equal(findWord(text, { offset: 2, surfaceForm: 'cat' }), undefined);
  assert.equal(findWord(text, { surfaceForm: 'cat' }), undefined, 'two matches: never picked by text');
});

test('without a usable position the sentence is highlighted, only if it is unique', () => {
  const text = 'One day. One day. The end.';
  assert.deepEqual(findWord(text, { sentence: 'The end.' }), { start: 18, end: 26 });
  assert.deepEqual(findWord(text, { offset: 999, surfaceForm: 'end', sentence: 'The end.' }), { start: 18, end: 26 });
  assert.equal(findWord(text, { sentence: 'One day.' }), undefined);
  assert.equal(findWord(text, { sentence: 'Missing.' }), undefined);
});

test('the text is cut into lines, keeping the highlighted part', () => {
  const text = 'first line\n\nsecond line';
  assert.deepEqual(toParagraphs(text), [
    { before: 'first line', highlight: '', after: '' },
    { before: 'second line', highlight: '', after: '' },
  ]);
  const start = text.indexOf('second');
  assert.deepEqual(toParagraphs(text, { start, end: start + 6 })[1], { before: '', highlight: 'second', after: ' line' });
  // A sentence that runs over a line break is highlighted on both lines.
  const over = toParagraphs('one two\nthree four', { start: 4, end: 13 });
  assert.deepEqual(over.map((p) => p.highlight), ['two', 'three']);
  for (const p of toParagraphs(text, { start, end: start + 6 })) assert.ok(text.includes(p.before + p.highlight + p.after));
});

// --- stored page ---------------------------------------------------------------

test('a stored page says whether it is the newest version', () => {
  const row = { id: 'p1', book_id: 'b1', page_number: 3, confirmed_text: '본문' };
  assert.deepEqual(toSourcePage(row, [{ id: 'p1' }], { title: '책' }), {
    pageId: 'p1',
    text: '본문',
    bookId: 'b1',
    pageNumber: 3,
    isLatest: true,
    bookTitle: '책',
  });
  assert.equal(toSourcePage(row, [{ id: 'p2' }], null).isLatest, false);
  assert.equal(toSourcePage(row, [], null), undefined, 'unknown newest version is not assumed');
  // A page saved before books has no versions.
  assert.deepEqual(toSourcePage({ id: 'p1', book_id: null, page_number: null, confirmed_text: '본문' }, null, null), {
    pageId: 'p1',
    text: '본문',
    isLatest: true,
  });
  assert.equal(toSourcePage({ id: 'p1', book_id: null, confirmed_text: ' ' }, null, null), undefined);
});
