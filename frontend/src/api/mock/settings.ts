// Fake GET / PUT /api/v1/settings (FE-01). Uses the v1 response format ({ ok, data }).
// Saved settings live in memory until reload, like the other mocks.

import type { SettingsBody } from '../settings-data';
import { networkError, scenarioGroup, v1Error, v1Ok, wait, type MockRoute } from './core';

export type MockSettingsScenario =
  | 'settings-ok'
  | 'settings-slow'
  | 'settings-load-fail'
  | 'settings-save-fail'
  | 'settings-rejected'
  | 'settings-bad-values'
  | 'settings-expired'
  | 'settings-network';

export const settings = scenarioGroup<MockSettingsScenario>('settings', 'MOCK · 학습 설정', [
  { id: 'settings-ok', label: '성공' },
  // 3 seconds per request, to see the loading and saving states.
  { id: 'settings-slow', label: '느림' },
  { id: 'settings-load-fail', label: '불러오기 실패' },
  { id: 'settings-save-fail', label: '저장 실패' },
  // The server refuses the values (422 INVALID_SETTINGS).
  { id: 'settings-rejected', label: '저장 거부' },
  // The server holds values the app doesn't accept: the screen must flag them, not hide them.
  { id: 'settings-bad-values', label: '잘못된 값' },
  // The sign-in can't be restored (401 SESSION_EXPIRED).
  { id: 'settings-expired', label: '세션 만료' },
  { id: 'settings-network', label: '네트워크' },
]);

// null = never saved: the app shows its defaults.
let stored: SettingsBody | null = null;

async function common(signal: AbortSignal) {
  await wait(settings.get() === 'settings-slow' ? 3000 : 500, signal);
  if (settings.get() === 'settings-network') throw networkError();
}

const expired = () => v1Error(401, 'SESSION_EXPIRED', '로그인이 만료되었습니다.');

export const settingsRoutes: MockRoute[] = [
  {
    method: 'GET',
    pattern: /^\/api\/v1\/settings$/,
    handle: async ({ signal }) => {
      await common(signal);
      switch (settings.get()) {
        case 'settings-load-fail':
          return v1Error(503, 'DB_UNAVAILABLE', '설정을 불러오지 못했습니다.');
        case 'settings-expired':
          return expired();
        case 'settings-bad-values':
          return v1Ok({ study_language: 'en', meaning_language: 'ko', level: 'expert', target_word_count: 40 });
        default:
          return v1Ok(stored);
      }
    },
  },
  {
    method: 'PUT',
    pattern: /^\/api\/v1\/settings$/,
    handle: async ({ body, signal }) => {
      await common(signal);
      switch (settings.get()) {
        case 'settings-save-fail':
          return v1Error(503, 'DB_UNAVAILABLE', '설정을 저장하지 못했습니다.');
        case 'settings-rejected':
          return v1Error(422, 'INVALID_SETTINGS', '설정 값이 올바르지 않습니다.');
        case 'settings-expired':
          return expired();
      }
      stored = body as SettingsBody;
      // Like a real PUT: answers with what it stored, so the app shows the server's values.
      return v1Ok(stored);
    },
  },
];
