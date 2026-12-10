// Fake POST /api/v1/scan (the current, synchronous analysis).
// The error messages are copied from the backend code.

import { findVersion, registerScan } from './books';
import { pages } from './db';
import { errorBody, networkError, never, scenarioGroup, wait, type MockRoute, type RawResponse } from './core';
import { englishPage, japanesePage, koreanPage, type RawItem, type RawPage } from './pages-data';
import { summaryFields } from './summary';

export type MockScenario =
  | 'success-en'
  | 'success-ja'
  | 'success-ko'
  | 'success-no-words'
  | 'error-retake'
  | 'error-422'
  | 'error-422-validation'
  | 'error-413'
  | 'error-500'
  | 'error-500-plain'
  | 'error-502'
  | 'error-504'
  | 'network'
  | 'lost'
  | 'timeout';

export const scan = scenarioGroup<MockScenario>('scan', 'MOCK · 다음 스캔 결과', [
  { id: 'success-en', label: 'EN' },
  { id: 'success-ja', label: 'JA' },
  { id: 'success-ko', label: 'KO' },
  // No word qualified, but the page still has a summary (backend status "no_candidates").
  { id: 'success-no-words', label: '단어 없음' },
  // The backend's photo check failed: only a new photo helps.
  { id: 'error-retake', label: '재촬영' },
  { id: 'error-422', label: '422' },
  { id: 'error-422-validation', label: '422 (검증)' },
  { id: 'error-413', label: '413' },
  { id: 'error-500', label: '500' },
  { id: 'error-500-plain', label: '500 (텍스트)' },
  { id: 'error-502', label: '502' },
  { id: 'error-504', label: '504' },
  { id: 'network', label: '네트워크' },
  // The server stores the page, but the first answer of each request never arrives.
  { id: 'lost', label: '응답 유실' },
  { id: 'timeout', label: '타임아웃' },
]);

export type MockWordsScenario = 'words-ok' | 'words-review' | 'words-failed' | 'words-old';

// The word list inside a successful scan; "요약 결과" sets the summary separately.
export const words = scenarioGroup<MockWordsScenario>('words', 'MOCK · 단어장 상태', [
  { id: 'words-ok', label: '완료' },
  // The AI's checks flagged something (metadata.validation_warnings, ai/local_ai.py).
  { id: 'words-review', label: '검증 경고' },
  // Only the summary worked. The backend can't answer this yet: it fails the whole scan.
  { id: 'words-failed', label: '단어장만 실패' },
  // What the backend sends today: no part of speech, position or requested count.
  { id: 'words-old', label: '품사·위치 없음' },
]);

// Where the word is in the text, counted like Python does (code points).
function sourceOffset(page: RawPage, item: RawItem): number {
  const index = page.extracted_text.indexOf(item.surface_form, page.extracted_text.indexOf(item.example));
  return [...page.extracted_text.slice(0, index)].length;
}

function wordMetadata(items: RawItem[], asked: number, language: RawPage['language']): Record<string, unknown> {
  const state = words.get();
  if (state === 'words-failed') return { status: 'error' };
  const status = items.length === 0 ? 'no_candidates' : state === 'words-review' ? 'needs_review' : 'ok';
  if (state === 'words-old') return { status };
  return {
    status,
    requested_word_count: asked,
    returned_word_count: items.length,
    missing_word_count: asked - items.length,
    validation_warnings:
      state !== 'words-review'
        ? []
        : [
            { code: 'candidate_skipped', candidate_number: 3, surface_form: 'lighthouse', reason: 'duplicate_lemma' },
            { code: 'refill_failed', reason: 'TimeoutError' },
            ...(language === 'ja' && items.length > 0 ? [{ code: 'reading_unverified', lemma: items[0].lemma }] : []),
          ],
  };
}

/** The page the current scan scenario returns (also used by the v1 upload mock). */
export function scenarioPage(): RawPage {
  const scenario = scan.get();
  return scenario === 'success-ja' ? japanesePage : scenario === 'success-ko' || scenario === 'success-no-words' ? koreanPage : englishPage;
}

// Builds a success body in the AI v11 format (ai/schemas/response_schema.json and
// reading_pipeline.py), which the backend is expected to pass on. The app also still
// accepts the current backend's word / meaning / example (see response-data.ts).
// It returns at most `wordCount` items, but can return fewer (like the real AI might).
// With no items, metadata.status is "no_candidates", like the backend's.
// The sample meanings are Korean text; metadata reports the chosen language anyway, so saving
// follows the setting the way it does with the real backend.
function successBody(page: RawPage, wordCount: number, meaningLanguage: string, bookPage?: object): string {
  const items = words.get() === 'words-failed' ? [] : page.vocabulary.slice(0, wordCount);
  const extras = words.get() !== 'words-old';
  return JSON.stringify({
    status: 'success',
    data: {
      extracted_text: page.extracted_text,
      vocabulary: items.map((item) => ({
        lemma: item.lemma,
        surface_form: item.surface_form,
        reading: item.reading ?? null, // null for English and Korean
        context_meaning: item.meaning,
        // Since v1.1 both are the sentence from the page.
        example_sentence: item.example,
        source_context: item.example,
        ...(extras ? { pos: item.pos, source_offset: sourceOffset(page, item), in_source: true } : {}),
      })),
      metadata: {
        source_language: page.language,
        meaning_language: meaningLanguage,
        model: 'mock-model',
        prompt_version: 'miri-vocab-1.1.1',
        pipeline_version: 'miri-reading-1.0.0',
        ...wordMetadata(items, wordCount, page.language),
        ...(bookPage ? { book_page: bookPage } : {}),
      },
      ...summaryFields(page, meaningLanguage),
    },
  });
}

// Like the backend, the summary made with the scan is stored on the book's page.
export function storeSummary(pageId: string, page: RawPage, meaningLanguage: string) {
  const stored = pages.get(pageId);
  const fields = summaryFields(page, meaningLanguage) as { summary?: string | null; summary_metadata?: { status: string } };
  if (!stored || stored.textResults.length > 0 || !fields.summary) return;
  stored.textResults.push({
    task: 'summarize',
    target_language: meaningLanguage,
    translation: null,
    summary: fields.summary,
    details: fields,
    status: fields.summary_metadata?.status,
    created_at: new Date().toISOString(),
  });
}

// Request IDs whose answer was already lost once ('lost').
const lost = new Set<string>();

type MockScanBook = { bookId: string; pageNumber: number; requestId: string };

export async function mockRequest(
  wordCount: number,
  meaningLanguage: string,
  signal: AbortSignal,
  book?: MockScanBook,
): Promise<RawResponse> {
  const scenario = scan.get();
  console.info(`[mock] scan request ${book?.requestId ?? '(no book)'}`);

  // Never answers, so the timeout in scan.ts has to kick in.
  if (scenario === 'timeout') await never(signal);

  await wait(2000, signal); // pretend the server is working

  switch (scenario) {
    case 'success-en':
    case 'success-ja':
    case 'success-ko':
    case 'success-no-words':
    case 'lost': {
      const page = scenarioPage();
      const bookPage = book ? registerScan(book.bookId, book.pageNumber, page) : undefined;
      if (book && !bookPage) return { status: 404, bodyText: errorBody('요청한 데이터를 찾을 수 없습니다.') };
      if (bookPage) console.info(`[mock] page ${bookPage.page_number} version ${bookPage.version} new ${bookPage.is_new}`);
      if (bookPage) storeSummary(bookPage.page_id, page, meaningLanguage);
      const lostKey = book?.requestId ?? '';
      if (scenario === 'lost' && !lost.has(lostKey)) {
        lost.add(lostKey);
        throw networkError();
      }
      const count = scenario === 'success-no-words' ? 0 : wordCount;
      return { status: 200, bodyText: successBody(page, count, meaningLanguage, bookPage) };
    }
    case 'error-retake':
      // Same shape as the backend's RetakeRequired answer (backend/main.py).
      return {
        status: 422,
        bodyText: JSON.stringify({
          detail: '사진이 너무 어두워요. 밝은 곳에서 다시 촬영해 주세요.',
          status: 'retake_required',
          reason: 'IMAGE_TOO_DARK',
          retake_required: true,
        }),
      };
    case 'error-422':
      return {
        status: 422,
        bodyText: errorBody('유효한 텍스트를 충분히 추출할 수 없습니다. 글자가 선명한 책 본문을 촬영해 주세요.'),
      };
    case 'error-422-validation':
      // What FastAPI sends when a form field is invalid: `detail` is a list, not a string.
      return {
        status: 422,
        bodyText: errorBody([
          {
            type: 'string_pattern_mismatch',
            loc: ['body', 'level'],
            msg: "String should match pattern '^(초급|중급|고급)$'",
            input: 'easy',
          },
        ]),
      };
    case 'error-413':
      return { status: 413, bodyText: errorBody('파일 용량이 너무 큽니다. 최대 15MB까지만 허용됩니다.') };
    case 'error-500':
      return { status: 500, bodyText: errorBody('이미지 처리 중 서버 내부 오류가 발생했습니다.') };
    case 'error-500-plain':
      // A crash outside the backend's error handling returns plain text, not JSON.
      return { status: 500, bodyText: 'Internal Server Error' };
    case 'error-502':
      return { status: 502, bodyText: errorBody('AI 서버 통신 오류가 발생했습니다.') };
    case 'error-504':
      return { status: 504, bodyText: errorBody('OCR 분석 시간이 초과되었습니다.') };
    case 'network':
      throw networkError();
    default:
      throw new Error('Unknown mock scenario');
  }
}

// Re-analysis from a corrected text (reanalyze.ts): not on the backend yet, our proposal.
// Words whose sentence is no longer in the text are left out, so the result visibly changes.
// Errors follow the "다음 스캔 결과" scenario.
export const reanalyzeRoutes: MockRoute[] = [
  {
    method: 'POST',
    pattern: /^\/api\/v1\/books\/([^/]+)\/pages\/([^/]+)\/analyze$/,
    handle: async ({ match, body, signal }) => {
      const [, bookId, pageId] = match;
      console.info(`[mock] reanalyze request ${String(body.request_id)}`);
      if (scan.get() === 'timeout') await never(signal);
      await wait(2000, signal);
      if (scan.get() === 'network') throw networkError();
      if (scan.get() === 'error-502') return { status: 502, bodyText: errorBody('AI 서버 통신 오류가 발생했습니다.') };
      const version = findVersion(bookId, pageId);
      if (!version) return { status: 404, bodyText: errorBody('요청한 데이터를 찾을 수 없습니다.') };
      const base = [englishPage, japanesePage, koreanPage].find((page) => page.language === version.language) ?? englishPage;
      const page: RawPage = {
        ...base,
        extracted_text: version.text,
        vocabulary: base.vocabulary.filter((item) => version.text.includes(item.surface_form)),
      };
      const bookPage = {
        book_id: bookId,
        page_number: version.pageNumber,
        page_id: pageId,
        version: version.version,
        content_hash: '0'.repeat(64),
        is_new: false,
      };
      storeSummary(pageId, page, String(body.meaning_language));
      return { status: 200, bodyText: successBody(page, Number(body.word_count), String(body.meaning_language), bookPage) };
    },
  },
];
