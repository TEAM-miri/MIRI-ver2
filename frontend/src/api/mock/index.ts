// Fake server used when EXPO_PUBLIC_USE_MOCK=true, so the app works without the backend.
//
// One file per area: scan.ts (POST /api/v1/scan), db.ts (save and "내 단어장"), summary.ts,
// and one per v1 feature. MOCK_GROUPS lists every scenario row for the Home panel.

import type { HttpMethod } from '../transport';
import { bookRoutes, books } from './books';
import { type MockGroup, type MockRoute, type RawResponse } from './core';
import { mockDbRequest, save } from './db';
import { jobRoutes, jobs } from './jobs';
import { index, qa, qaRoutes } from './qa';
import { quiz, quizRoutes } from './quiz';
import { reanalyzeRoutes, scan, words } from './scan';
import { settings, settingsRoutes } from './settings';
import { study, studyRoutes } from './study';
import { mockTextSummary, summary } from './summary';

export type { MockGroup, RawResponse } from './core';
export {
  mockBookListSettings,
  mockBookRows,
  mockChunkRows,
  mockCountBook,
  mockCountPage,
  mockDeleteBook,
  mockDeletePage,
  mockPageRows,
} from './books';
export { mockCreateJob, mockFindJob, mockJobRows } from './jobs';
export { mockDeleteSavedList, mockListSettings, mockSavedList, mockSavedLists } from './db';
export { mockRequest } from './scan';
export { mockReviewDateRows } from './quiz';
export { mockWordRows } from './study';

/** Every scenario row on the Home panel, in order. */
export const MOCK_GROUPS: MockGroup[] = [scan.group, jobs.group, words.group, books.group, index.group, qa.group, study.group, quiz.group, save.group, summary.group, settings.group];

// v1 feature endpoints. Each feature adds its routes here.
const routes: MockRoute[] = [...settingsRoutes, ...bookRoutes, ...reanalyzeRoutes, ...qaRoutes, ...studyRoutes, ...quizRoutes, ...jobRoutes];

/**
 * The fake JSON API used by json-api.ts. `json` is the request body, or null.
 * v1 routes are tried first; anything else goes to the legacy DB endpoints (404 when unknown).
 */
export async function mockJsonRequest(
  path: string,
  json: string | null,
  signal: AbortSignal,
  method: HttpMethod = json === null ? 'GET' : 'POST',
): Promise<RawResponse> {
  if (path === '/api/v1/text/summary') return mockTextSummary(json ?? '{}', signal);
  const pathOnly = path.split('?')[0];
  for (const route of routes) {
    const match = route.method === method ? pathOnly.match(route.pattern) : null;
    if (match) {
      const body = json === null ? {} : (JSON.parse(json) as Record<string, unknown>);
      return route.handle({ method, path, match, body, signal });
    }
  }
  return mockDbRequest(path, json, signal);
}
