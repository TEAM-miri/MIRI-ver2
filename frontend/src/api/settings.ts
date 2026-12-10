// Loading and saving the learning settings (FE-01).
// - Mock mode: GET / PUT /api/v1/settings (the spec's suggested route).
// - Real mode: the user's own `profiles` row in Supabase. When the backend adds a settings
//   route, only this file changes.
// Every function returns `{ ok, data }` or `{ ok: false, error }` and never throws.

import AsyncStorage from '@react-native-async-storage/async-storage';

import { USE_MOCK } from '@/config';
import { currentStrings } from '@/strings';

import { getSignedInClient } from './auth';
import { dbQuery, runDb } from './db-call';
import { type ApiResult } from './envelope';
import { requestJson } from './json-api';
import { isLanguage, type Language } from './response-data';
import { fromProfileRow, toProfileUpdate, toSettings, toSettingsBody, type LearningSettings } from './settings-data';

const TIMEOUT_MS = 20_000;
// Where an older version of the app kept the study language.
const STUDY_LANGUAGE_KEY = 'miri.studyLanguage';
const PROFILE_COLUMNS = 'default_level, default_word_count, meaning_language, learning_language';

/** The saved settings, or null when the user never saved any. */
export async function loadSettings(signal: AbortSignal): Promise<ApiResult<LearningSettings | null>> {
  if (USE_MOCK) {
    const result = await requestJson({ method: 'GET', path: '/api/v1/settings', parse: toSettings, signal, timeoutMs: TIMEOUT_MS });
    return result.ok ? { ok: true, data: result.data.settings } : result;
  }
  return runDb(
    signal,
    async (abort) => {
      const db = await getSignedInClient();
      const userId = await currentUserId(db);
      const row = await dbQuery(db.from('profiles').select(PROFILE_COLUMNS).eq('id', userId).abortSignal(abort).maybeSingle());
      // No row yet: nothing saved.
      if (row === null) return { settings: null };
      const settings = fromProfileRow(row, await readStudyLanguage());
      return settings ? { settings } : undefined;
    },
    currentStrings().prefs.loadFailed,
  ).then((result) => (result.ok ? { ok: true, data: result.data.settings } : result));
}

/**
 * Saves the settings and returns what the server stored. The caller shows "saved" only
 * after this succeeds (spec §5.2), and keeps the user's choices when it fails (§5.4).
 */
export async function saveSettings(settings: LearningSettings, signal: AbortSignal): Promise<ApiResult<LearningSettings>> {
  if (USE_MOCK) {
    const result = await requestJson({
      method: 'PUT',
      path: '/api/v1/settings',
      body: toSettingsBody(settings),
      parse: (data) => toSettings(data)?.settings ?? undefined,
      signal,
      timeoutMs: TIMEOUT_MS,
    });
    return result;
  }
  return runDb(
    signal,
    async (abort) => {
      const db = await getSignedInClient();
      const userId = await currentUserId(db);
      // Each user may update only their own row and only these columns (RLS).
      // .select() returns the stored row, so the app shows what the server really saved.
      const row = await dbQuery(
        db.from('profiles').update(toProfileUpdate(settings)).eq('id', userId).select(PROFILE_COLUMNS).abortSignal(abort).single(),
      );
      return fromProfileRow(row, undefined);
    },
    currentStrings().prefs.saveFailed,
  );
}

async function currentUserId(db: Awaited<ReturnType<typeof getSignedInClient>>): Promise<string> {
  const { data } = await db.auth.getSession();
  const userId = data.session?.user.id;
  if (!userId) throw new Error('AUTH_FAILED');
  return userId;
}

async function readStudyLanguage(): Promise<Language | undefined> {
  try {
    const value = await AsyncStorage.getItem(STUDY_LANGUAGE_KEY);
    return isLanguage(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
