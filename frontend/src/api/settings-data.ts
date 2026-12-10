// Learning settings (spec FE-01, §3.4): checking them and converting to and from the server.
// No Expo dependencies, so Node tests can run it.

import { DEFAULT_LEVEL, DEFAULT_WORD_COUNT, isLevel, MAX_WORD_COUNT, MIN_WORD_COUNT, type Level } from '../constants.ts';
import { isLanguage, type Language } from './response-data.ts';

export type LearningSettings = {
  studyLanguage: Language; // the language of the books the user reads
  meaningLanguage: Language; // the language of meanings and summaries (also the app language)
  level: Level;
  targetWordCount: number; // words per page
};

export type SettingsField = keyof LearningSettings;

/** Used until the user saves their own settings. */
export function defaultSettings(meaningLanguage: Language): LearningSettings {
  return {
    // A Korean speaker most likely reads English or Japanese books: start with English.
    studyLanguage: meaningLanguage === 'en' ? 'ja' : 'en',
    meaningLanguage,
    level: DEFAULT_LEVEL,
    targetWordCount: DEFAULT_WORD_COUNT,
  };
}

/** The fields that aren't valid; empty when everything can be saved. */
export function invalidFields(settings: LearningSettings): SettingsField[] {
  const invalid: SettingsField[] = [];
  if (!isLanguage(settings.studyLanguage)) invalid.push('studyLanguage');
  if (!isLanguage(settings.meaningLanguage)) invalid.push('meaningLanguage');
  if (!isLevel(settings.level)) invalid.push('level');
  const count = settings.targetWordCount;
  if (!Number.isInteger(count) || count < MIN_WORD_COUNT || count > MAX_WORD_COUNT) invalid.push('targetWordCount');
  return invalid;
}

/**
 * The settings with each invalid field replaced by its default, for screens that need values
 * they can send (the settings screen shows the raw ones so the user can fix them).
 */
export function usableSettings(settings: LearningSettings, defaults: LearningSettings): LearningSettings {
  const invalid = invalidFields(settings);
  if (invalid.length === 0) return settings;
  const usable = { ...settings };
  for (const field of invalid) (usable as Record<SettingsField, unknown>)[field] = defaults[field];
  return usable;
}

export function sameSettings(a: LearningSettings, b: LearningSettings): boolean {
  return (
    a.studyLanguage === b.studyLanguage &&
    a.meaningLanguage === b.meaningLanguage &&
    a.level === b.level &&
    a.targetWordCount === b.targetWordCount
  );
}

// ---------------------------------------------------------------------------
// v1 API: GET / PUT /api/v1/settings (spec §4; route not final)
// ---------------------------------------------------------------------------

export type SettingsBody = {
  study_language: Language;
  meaning_language: Language;
  level: Level;
  target_word_count: number;
};

export function toSettingsBody(settings: LearningSettings): SettingsBody {
  return {
    study_language: settings.studyLanguage,
    meaning_language: settings.meaningLanguage,
    level: settings.level,
    target_word_count: settings.targetWordCount,
  };
}

/**
 * The `data` of a settings answer. `{ settings: null }` = the user never saved any.
 * Values the server sends are taken as they are, even invalid ones: the screen shows them as
 * invalid instead of the app quietly replacing them (spec §5.1).
 * Returns undefined when the answer isn't shaped as expected.
 */
export function toSettings(data: unknown): { settings: LearningSettings | null } | undefined {
  if (data === null) return { settings: null };
  if (typeof data !== 'object' || Array.isArray(data)) return undefined;
  const raw = data as Record<string, unknown>;
  const { study_language, meaning_language, level, target_word_count } = raw;
  if (typeof study_language !== 'string' || typeof meaning_language !== 'string' || typeof level !== 'string') {
    return undefined;
  }
  if (typeof target_word_count !== 'number') return undefined;
  return {
    settings: {
      studyLanguage: study_language as Language,
      meaningLanguage: meaning_language as Language,
      level: level as Level,
      targetWordCount: target_word_count,
    },
  };
}

// ---------------------------------------------------------------------------
// The user's `profiles` row (database/RPC.md)
// ---------------------------------------------------------------------------

export type ProfileRow = {
  learning_language: string;
  meaning_language: string;
  default_level: string | null;
  default_word_count: number | null;
};

/**
 * A profile row → settings; columns never set (null) get the defaults. `studyLanguage` is the
 * one an older version of the app kept on the phone, before the profile had it.
 */
export function fromProfileRow(row: unknown, studyLanguage: Language | undefined): LearningSettings | undefined {
  if (typeof row !== 'object' || row === null) return undefined;
  const { default_level, default_word_count, meaning_language, learning_language } = row as Record<string, unknown>;
  if (!isLanguage(meaning_language)) return undefined;
  const defaults = defaultSettings(meaning_language);
  return {
    studyLanguage: isLanguage(learning_language) ? learning_language : (studyLanguage ?? defaults.studyLanguage),
    meaningLanguage: meaning_language,
    level: default_level === null || default_level === undefined ? defaults.level : (default_level as Level),
    targetWordCount: typeof default_word_count === 'number' ? default_word_count : defaults.targetWordCount,
  };
}

export function toProfileUpdate(settings: LearningSettings): ProfileRow {
  return {
    learning_language: settings.studyLanguage,
    meaning_language: settings.meaningLanguage,
    default_level: settings.level,
    default_word_count: settings.targetWordCount,
  };
}
