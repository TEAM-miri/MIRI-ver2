// App-wide settings. The defaults are NOT final: the team still has to agree on them.

import type { Language } from './api/response-data';

// The app's name, the same in every language.
export const APP_NAME = 'Miri';

// The level values the app sends and receives (v1 spec §3.1; the AI and the DB use the same ones,
// ai/docs/LEVEL_CONTRACT.md). Screens show translated names (strings.levels).
// Only the current scan endpoint still wants 초급 / 중급 / 고급: scan.ts converts for it.
export const LEVELS = ['beginner', 'intermediate', 'advanced'] as const;
export type Level = (typeof LEVELS)[number];

export function isLevel(value: unknown): value is Level {
  return value === 'beginner' || value === 'intermediate' || value === 'advanced';
}

// Sent when the user skips the settings step. Same default as the backend, AI and DB.
export const DEFAULT_LEVEL: Level = 'beginner';
export const DEFAULT_WORD_COUNT = 10;

// Limits the backend enforces for `word_count`.
export const MIN_WORD_COUNT = 1;
export const MAX_WORD_COUNT = 20;

// The app's languages. One choice sets the interface and the language of the word meanings
// and the summary (`meaning_language`: the backend, AI and DB accept ko / en / ja).
// Labels are each language's own name, so everyone can find theirs.
export const LANGUAGES: { code: Language; label: string }[] = [
  { code: 'ko', label: '한국어' },
  { code: 'en', label: 'English' },
  { code: 'ja', label: '日本語' },
];

// First launch on a phone set to another language.
export const FALLBACK_LANGUAGE: Language = 'en';
