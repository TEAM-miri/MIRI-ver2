// Fake page summary. AI v11 (reading_pipeline.py) returns it together with the word list
// (summary_points, summary_warnings, summary_metadata.status); POST /api/v1/text/summary
// makes one for a saved page.

import { errorBody, ok, scenarioGroup, wait, type RawResponse } from './core';
import { pages } from './db';
import { summaries, type RawPage } from './pages-data';

export type MockSummaryScenario = 'summary-ok' | 'summary-review' | 'summary-empty' | 'summary-error' | 'summary-none';

// Applies to the next scan and to summaries made for saved lists.
export const summary = scenarioGroup<MockSummaryScenario>('summary', 'MOCK · 요약 결과', [
  { id: 'summary-ok', label: '성공' },
  // A summary with a warning about uncertain text.
  { id: 'summary-review', label: '검토 필요' },
  // No points; the AI says why in a warning.
  { id: 'summary-empty', label: '요약 없음' },
  // The summary call failed; the word list is kept.
  { id: 'summary-error', label: '오류' },
  // No summary fields at all: what the backend sends before AI v11.
  { id: 'summary-none', label: '미연결' },
]);

const REVIEW_WARNING = '일부 문장이 흐리게 인식되어 요약이 정확하지 않을 수 있습니다.';
const EMPTY_WARNING = '본문이 너무 짧아 요약할 내용이 충분하지 않습니다.';

/** The summary fields added to a successful scan body. */
export function summaryFields(page: RawPage, meaningLanguage: string): Record<string, unknown> {
  const points = summaries[page.language].map((text, i) => ({ text, source_ids: [`p${i}`] }));
  // The page's paragraphs the points refer to (the real ones come from ai.segment_text).
  const segments = points.map((_, i) => ({ source_id: `p${i}`, text: page.extracted_text }));
  const fields = (status: string, summaryPoints: unknown[], warnings: string[]) => ({
    summary: summaryPoints.length ? (summaryPoints as { text: string }[]).map((p) => p.text).join('\n') : null,
    summary_points: summaryPoints,
    summary_source_segments: summaryPoints.length ? segments : [],
    summary_warnings: warnings,
    summary_metadata: {
      status,
      task: 'summarize',
      prompt_version: 'miri-text-1.0.0',
      summary_scope: 'provided_excerpt_only',
      source_language: page.language,
      target_language: meaningLanguage,
    },
  });

  switch (summary.get()) {
    case 'summary-review':
      return fields('needs_review', points, [REVIEW_WARNING]);
    case 'summary-empty':
      return fields('needs_review', [], [EMPTY_WARNING]);
    case 'summary-error':
      return { ...fields('error', [], []), summary: null };
    case 'summary-none':
      return {};
    default:
      return fields('ok', points, []);
  }
}

/**
 * POST /api/v1/text/summary with a page_id: answers like the backend (feat/backend-final)
 * and stores the result on the page, so the next reopen reads it. "미연결" answers 404 like
 * a backend without the endpoint.
 */
export async function mockTextSummary(json: string, signal: AbortSignal): Promise<RawResponse> {
  await wait(1500, signal); // pretend Claude is working
  const body = JSON.parse(json) as Record<string, unknown>;
  const page = pages.get(String(body.page_id));
  const target = String(body.target_language ?? 'ko');
  if (!page) return { status: 404, bodyText: errorBody('요청한 데이터를 찾을 수 없습니다.') };

  const points = summaries[page.language as RawPage['language']] ?? [];
  let status: 'ok' | 'needs_review' = 'ok';
  let summaryPoints = points;
  let warnings: string[] = [];
  switch (summary.get()) {
    case 'summary-review':
      status = 'needs_review';
      warnings = [REVIEW_WARNING];
      break;
    case 'summary-empty':
      status = 'needs_review';
      summaryPoints = [];
      warnings = [EMPTY_WARNING];
      break;
    case 'summary-error':
      return { status: 502, bodyText: errorBody('AI 서버 통신 오류가 발생했습니다.') };
    case 'summary-none':
      return { status: 404, bodyText: errorBody('Not Found') };
  }

  const summary_points = summaryPoints.map((text, i) => ({ text, source_ids: [`p${i}`] }));
  // Stored like save_text_result from the text API: task "summarize", details.warnings.
  page.textResults.push({
    task: 'summarize',
    target_language: target,
    translation: null,
    summary: summaryPoints.join('\n') || null,
    details: { summary_points, warnings },
    status,
    created_at: new Date().toISOString(),
  });
  return ok({
    extracted_text: page.confirmedText,
    source_segments: [],
    summary: summaryPoints.join('\n') || null,
    summary_points,
    warnings,
    metadata: { status, task: 'summarize', target_language: target, api_called: true, cache_hit: false },
  });
}
