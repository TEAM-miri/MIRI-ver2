import assert from 'node:assert/strict';
import test from 'node:test';
import { readError, readResponse, unwrapData } from '../src/api/envelope.ts';
import { setCurrentLanguage, translations } from '../src/strings.ts';

const json = (value) => JSON.stringify(value);
const keepAll = (value) => value;

test('both success formats unwrap to their data', () => {
  assert.deepEqual(unwrapData({ status: 'success', data: { a: 1 } }), { data: { a: 1 } });
  assert.deepEqual(unwrapData({ ok: true, data: [] }), { data: [] });
  assert.equal(unwrapData({ data: { a: 1 } }), undefined, 'no success marker');
  assert.equal(unwrapData({ ok: false, data: {} }), undefined);
});

test('readResponse gives new services the data and older parsers the whole body', () => {
  const body = json({ status: 'success', data: { page_id: 'p1' } });
  assert.deepEqual(readResponse(200, body, keepAll, true), { ok: true, data: { page_id: 'p1' } });
  assert.deepEqual(readResponse(201, body, keepAll, false), { ok: true, data: { status: 'success', data: { page_id: 'p1' } } });
});

test('a body the parser rejects is a server error, never a success', () => {
  setCurrentLanguage('en');
  const result = readResponse(200, json({ ok: true, data: {} }), () => undefined, true);
  assert.deepEqual(result, { ok: false, error: { kind: 'server', message: translations.en.errors.generic } });
  assert.equal(readResponse(200, 'not json', keepAll, true).ok, false);
  setCurrentLanguage('ko');
});

test('a v1 error inside a 200 answer is still an error', () => {
  setCurrentLanguage('en');
  const result = readResponse(200, json({ ok: false, error: { code: 'BOOK_NOT_FOUND', message: '책 없음' } }), keepAll, true);
  assert.deepEqual(result, { ok: false, error: { kind: 'server', message: translations.en.errors.codes.BOOK_NOT_FOUND, code: 'BOOK_NOT_FOUND' } });
  setCurrentLanguage('ko');
});

test('a known error code wins in every language', () => {
  for (const language of ['ko', 'en', 'ja']) {
    setCurrentLanguage(language);
    const error = readError(404, { ok: false, error: { code: 'PAGE_NOT_FOUND', message: 'server text' } });
    assert.deepEqual(error, { kind: 'notFound', message: translations[language].errors.codes.PAGE_NOT_FOUND, code: 'PAGE_NOT_FOUND' });
  }
  setCurrentLanguage('ko');
});

test("the server's own message is shown only in Korean, and an unknown code is kept", () => {
  setCurrentLanguage('ko');
  assert.deepEqual(readError(503, { detail: 'DB 점검 중' }), { kind: 'busy', message: 'DB 점검 중' });
  assert.deepEqual(readError(500, { ok: false, error: { code: 'NEW_CODE', message: '새 오류' } }),
    { kind: 'server', message: '새 오류', code: 'NEW_CODE' });
  setCurrentLanguage('en');
  assert.deepEqual(readError(503, { detail: 'DB 점검 중' }), { kind: 'busy', message: translations.en.errors.busy });
  assert.deepEqual(readError(500, { ok: false, error: { code: 'NEW_CODE', message: '새 오류' } }),
    { kind: 'server', message: translations.en.errors.generic, code: 'NEW_CODE' });
  setCurrentLanguage('ko');
});

test('statuses without a readable message map to the right kind and message', () => {
  setCurrentLanguage('en');
  const e = translations.en.errors;
  // FastAPI validation errors have a list as `detail`: never shown.
  assert.deepEqual(readError(422, { detail: [{ msg: 'bad' }] }), { kind: 'invalid', message: e.rejected });
  assert.deepEqual(readError(413, undefined), { kind: 'invalid', message: e.fileTooLarge });
  assert.deepEqual(readError(415, undefined), { kind: 'invalid', message: e.fileType });
  assert.deepEqual(readError(401, undefined), { kind: 'auth', message: e.auth });
  assert.deepEqual(readError(404, undefined), { kind: 'notFound', message: e.generic });
  assert.deepEqual(readError(409, undefined), { kind: 'conflict', message: e.generic });
  for (const status of [429, 502, 503, 504]) assert.equal(readError(status, undefined).kind, 'busy');
  assert.deepEqual(readError(500, 'Internal Server Error'), { kind: 'server', message: e.generic });
  setCurrentLanguage('ko');
});

test('a code sent as the whole detail is a code, never text to show', () => {
  setCurrentLanguage('ko');
  assert.deepEqual(readError(409, { detail: 'SOME_CONFLICT' }),
    { kind: 'conflict', message: translations.ko.errors.generic, code: 'SOME_CONFLICT' });
  // Ordinary text in capitals, or one word, is still a message.
  assert.deepEqual(readError(503, { detail: 'DB' }), { kind: 'busy', message: 'DB' });
  assert.deepEqual(readError(503, { detail: 'GPU BUSY' }), { kind: 'busy', message: 'GPU BUSY' });
});
