// The book used for the last scan, so the next photo starts with it selected.
// Best effort: a storage error only means no book is remembered.

import AsyncStorage from '@react-native-async-storage/async-storage';

const STORAGE_KEY = 'miri.lastBook';

export async function lastBookId(): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export async function rememberBook(bookId: string): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_KEY, bookId);
  } catch {
    // No storage (e.g. a private browser window).
  }
}

/** After the book was deleted. */
export async function forgetBook(bookId: string): Promise<void> {
  if ((await lastBookId()) !== bookId) return;
  try {
    await AsyncStorage.removeItem(STORAGE_KEY);
  } catch {
    // No storage: nothing was remembered.
  }
}
