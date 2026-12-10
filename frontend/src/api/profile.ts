// Saves the app language as the meaning language in the user's own DB profile row
// (profiles.meaning_language), so the server-side default matches the app. Each user may
// update only their own row (RLS), and only the settings columns
// (database/supabase/migrations/..._init.sql). The phone remembers the choice itself
// (language.tsx); this is best effort and never blocks the app.

import { USE_MOCK } from '@/config';

import { getSignedInClient } from './auth';
import type { Language } from './response-data';

/** Returns whether it was saved. */
export async function saveMeaningLanguage(language: Language): Promise<boolean> {
  if (USE_MOCK) return true;
  try {
    const db = await getSignedInClient();
    const { data } = await db.auth.getSession();
    const userId = data.session?.user.id;
    if (!userId) return false;
    const { error } = await db.from('profiles').update({ meaning_language: language }).eq('id', userId);
    if (error) throw error;
    return true;
  } catch (error) {
    if (__DEV__) console.warn('[profile] saving the meaning language failed:', error);
    return false;
  }
}
