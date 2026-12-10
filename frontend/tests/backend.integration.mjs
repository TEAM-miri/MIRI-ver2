import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { toScanData } from '../src/api/response-data.ts';
import { authorizedFetch } from '../src/api/transport.ts';

// Invoked by pytest against a temporary loopback backend, never production.
const [base, imagePath] = process.argv.slice(2);
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
const form = new FormData();
form.append('file', new Blob([readFileSync(imagePath)], { type: 'image/png' }), 'page.png');
form.append('level', '초급');
form.append('word_count', '1');
const response = await authorizedFetch(`${base}/api/v1/scan`, form,
  new AbortController().signal, async () => 'integration-token');
assert.equal(response.status, 200, await response.clone().text());
assert.match(response.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);

// Parse with the app's own code, so the test checks what the screens will show.
// It accepts both the older word/meaning/example format and AI v11 (lemma, surface_form, ...).
const scan = toScanData(await response.json());
assert.ok(scan, 'the app must accept the scan response');
assert.equal(scan.extractedText, 'Learning new words makes reading enjoyable.');
// The word as it appears on the page: surface_form in v11, word in the older format.
assert.equal(scan.vocabulary[0].surfaceForm ?? scan.vocabulary[0].word, 'Learning');
assert.equal(typeof scan.ocrReviewRequired, 'boolean');

// Order: sign-in check, OCR submit and poll, then Claude: once for the word list, and once
// more for the summary when the backend includes one (AI v11 reading_pipeline).
const calls = await (await fetch(`${base}/test/calls`)).json();
assert.deepEqual(calls.slice(0, 4), [['auth.test','GET'],['ocr.test','POST'],['ocr.test','GET'],['api.anthropic.com','POST']]);
assert.ok(calls.slice(4).every(([host, method]) => host === 'api.anthropic.com' && method === 'POST'),
  `unexpected calls after the word list: ${JSON.stringify(calls.slice(4))}`);
// "disabled" and "no_text" summaries are decided without calling Claude.
const summaryCalled = scan.summary !== undefined && !['disabled', 'no_text'].includes(scan.summary.status);
assert.equal(calls.length, summaryCalled ? 5 : 4);
console.log('PASS frontend JWT/multipart -> backend -> AI ordering/cleanup -> Claude -> app parsing');
