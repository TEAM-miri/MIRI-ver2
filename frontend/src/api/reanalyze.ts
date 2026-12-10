// Making the word list and summary again from a page's corrected text (FE-02).
// The backend can't do this yet: /scan always reads the photo again, which would replace the
// correction. Until it can, only the mock answers unless EXPO_PUBLIC_REANALYZE is on, and
// screens must check REANALYZE_READY (config.ts).
// The path and fields below are our proposal; the answer is the same as POST /api/v1/scan.

import { USE_MOCK } from '@/config';
import type { Level } from '@/constants';

import { callJsonApi, type ApiResult } from './json-api';
import { toScanData, type Language, type ScanData } from './response-data';

// The same as a scan (scan.ts).
const TIMEOUT_MS = USE_MOCK ? 5_000 : 200_000;

export type ReanalyzeRequest = {
  bookId: string;
  pageId: string;
  level: Level;
  wordCount: number;
  meaningLanguage: Language;
  // The same for every retry of one "다시 분석" tap.
  requestId: string;
};

export function reanalyzePage(request: ReanalyzeRequest, signal: AbortSignal): Promise<ApiResult<ScanData>> {
  return callJsonApi(
    `/api/v1/books/${encodeURIComponent(request.bookId)}/pages/${encodeURIComponent(request.pageId)}/analyze`,
    {
      level: request.level,
      word_count: request.wordCount,
      meaning_language: request.meaningLanguage,
      request_id: request.requestId,
    },
    toScanData,
    signal,
    TIMEOUT_MS,
  );
}
