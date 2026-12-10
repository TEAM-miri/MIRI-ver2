import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cleanTitle,
  findCreatedBook,
  MAX_TEXT_LENGTH,
  nextPageNumber,
  parsePageNumber,
  textProblem,
  toBookId,
  toBookPages,
  toBooks,
  toRegisteredPage,
} from '../src/api/books-data.ts';
import { toScanData } from '../src/api/response-data.ts';

test('a book title is trimmed and must have 1 to 200 characters', () => {
  assert.equal(cleanTitle('  등대지기 '), '등대지기');
  assert.equal(cleanTitle('   '), undefined);
  assert.equal(cleanTitle('가'.repeat(200))?.length, 200);
  assert.equal(cleanTitle('가'.repeat(201)), undefined);
  // The DB counts characters, not UTF-16 units: an emoji is one.
  assert.notEqual(cleanTitle('📖'.repeat(200)), undefined);
});

test('a page number must be a whole number from 1 to 100,000', () => {
  assert.equal(parsePageNumber('12'), 12);
  assert.equal(parsePageNumber(' 12 '), 12);
  assert.equal(parsePageNumber('１２'), 12, 'full-width digits from a Japanese keyboard');
  assert.equal(parsePageNumber('100000'), 100000);
  for (const bad of ['', '0', '-1', '1.5', '100001', 'abc', '1e3', '12a']) assert.equal(parsePageNumber(bad), undefined, bad);
});

test('the next page number follows the last page, also when pages are missing', () => {
  const page = (pageNumber) => ({ pageId: 'p', pageNumber, version: 1, indexed: false });
  assert.equal(nextPageNumber([]), 1);
  assert.equal(nextPageNumber([page(1), page(40), page(7)]), 41);
  assert.equal(nextPageNumber([page(100000)]), 100000, 'never past the limit');
});

test('an edited text must not be empty or too long', () => {
  assert.equal(textProblem('본문'), undefined);
  assert.equal(textProblem(' \n '), 'empty');
  assert.equal(textProblem('a'.repeat(MAX_TEXT_LENGTH)), undefined);
  assert.equal(textProblem('a'.repeat(MAX_TEXT_LENGTH + 1)), 'tooLong');
});

test('a lost "create" answer is found by title among the books that are new', () => {
  const old = { id: '1', title: '책' };
  const made = { id: '2', title: '책' };
  assert.equal(findCreatedBook([old], [old], '책'), undefined, 'an older book with the same title is not the new one');
  assert.deepEqual(findCreatedBook([made, old], [old], '책'), made);
  assert.equal(findCreatedBook([made, old], [old], '다른 책'), undefined);
});

test('book responses are read, and malformed ones refused', () => {
  assert.deepEqual(toBooks([{ id: 'b1', title: '책', extra: 1 }]), [{ id: 'b1', title: '책' }]);
  assert.deepEqual(toBooks([]), []);
  assert.equal(toBooks([{ id: 'b1' }]), undefined);
  assert.equal(toBooks(null), undefined);
  assert.equal(toBookId({ book_id: 'b1' }), 'b1');
  assert.equal(toBookId({ id: 'b1' }), undefined);
});

test('page responses are read, and malformed ones refused', () => {
  const row = { page_id: 'p1', page_number: 3, version: 2, language: 'en', paragraph_count: 4, indexed: true };
  assert.deepEqual(toBookPages([row]), [{ pageId: 'p1', pageNumber: 3, version: 2, indexed: true }]);
  assert.equal(toBookPages([{ ...row, page_number: '3' }]), undefined);
  assert.equal(toBookPages([{ ...row, page_id: '' }]), undefined);
  assert.equal(toBookPages({}), undefined);

  assert.deepEqual(toRegisteredPage({ page_id: 'p1', version: 1, content_hash: 'x', is_new: true }), {
    pageId: 'p1',
    version: 1,
    isNew: true,
  });
  assert.equal(toRegisteredPage({ page_id: 'p1', version: 0, is_new: true }), undefined);
  assert.equal(toRegisteredPage({ page_id: 'p1', version: 1 }), undefined);
});

// metadata.book_page as backend/main.py sends it.
function scanBody(bookPage) {
  return {
    status: 'success',
    data: {
      extracted_text: 'text',
      vocabulary: [{ word: 'a', meaning: 'b', example: 'c' }],
      metadata: bookPage === undefined ? {} : { book_page: bookPage },
    },
  };
}

test('the scan result says where the page was stored, and never guesses it', () => {
  const stored = { book_id: 'b1', page_number: 3, page_id: 'p1', version: 2, content_hash: 'x', is_new: false };
  assert.deepEqual(toScanData(scanBody(stored))?.bookPage, { bookId: 'b1', pageNumber: 3, pageId: 'p1', version: 2 });
  assert.equal(toScanData(scanBody(undefined))?.bookPage, undefined);
  // An incomplete one doesn't lose the word list.
  const broken = toScanData(scanBody({ book_id: 'b1', page_number: 3 }));
  assert.equal(broken?.bookPage, undefined);
  assert.equal(broken?.vocabulary.length, 1);
});
