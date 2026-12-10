// The meaning language of each list saved on this phone, remembered when it's saved.
// A page saved more than once (the same text) can have summaries in several languages: this
// picks the list's own when the server can't tell it (get_vocab_list_settings).
// Best effort: a storage error never stops saving or opening a list.

import AsyncStorage from '@react-native-async-storage/async-storage';

import type { Language } from './response-data';

const STORAGE_KEY = 'miri.listLanguages';

async function readAll(): Promise<Record<string, unknown>> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// One change at a time, so two quick saves can't overwrite each other's entry.
let pending: Promise<void> = Promise.resolve();

function update(change: (all: Record<string, unknown>) => void): Promise<void> {
  pending = pending.then(async () => {
    try {
      const all = await readAll();
      change(all);
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(all));
    } catch {
      // No storage (e.g. a private browser window): the list falls back to its first summary.
    }
  });
  return pending;
}

export function rememberListLanguage(listId: string, language: Language): Promise<void> {
  return update((all) => {
    all[listId] = language;
  });
}

export function forgetListLanguage(listId: string): Promise<void> {
  return update((all) => {
    delete all[listId];
  });
}

/** The list's meaning language, or undefined when this phone didn't save it. */
export async function listLanguage(listId: string): Promise<Language | undefined> {
  await pending; // a list saved a moment ago
  const value = (await readAll())[listId];
  return value === 'ko' || value === 'en' || value === 'ja' ? value : undefined;
}
