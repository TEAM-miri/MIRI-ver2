// The app's language: the interface text and the language of the word meanings and summary.
// First launch: the phone's language when it's Korean, English or Japanese, otherwise English.
// After the user picks one on Home it's remembered on the phone, and also saved to the DB
// profile as the meaning language (best effort).

import AsyncStorage from '@react-native-async-storage/async-storage';
import { getLocales } from 'expo-localization';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

import { saveMeaningLanguage } from '@/api/profile';
import type { Language } from '@/api/response-data';
import { FALLBACK_LANGUAGE } from '@/constants';
import { setCurrentLanguage, translations, type Strings } from '@/strings';

const STORAGE_KEY = 'miri.language';

function isLanguage(value: unknown): value is Language {
  return value === 'ko' || value === 'en' || value === 'ja';
}

function phoneLanguage(): Language {
  const code = getLocales()[0]?.languageCode;
  return isLanguage(code) ? code : FALLBACK_LANGUAGE;
}

// Set before the first screen renders, so code outside screens starts in the right language.
const initialLanguage = phoneLanguage();
setCurrentLanguage(initialLanguage);

type LanguageState = {
  language: Language;
  strings: Strings;
  // Switches the whole app now and remembers the choice. `syncProfile: false` skips the
  // profile update, for callers that already saved the meaning language (settings-context).
  setLanguage: (language: Language, options?: { syncProfile?: boolean }) => void;
};

const LanguageContext = createContext<LanguageState | null>(null);

// Wrap the app in this (see _layout.tsx) so screens can call useStrings() / useLanguage().
export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<Language>(initialLanguage);

  // A language the user picked before wins over the phone's language.
  useEffect(() => {
    let active = true;
    AsyncStorage.getItem(STORAGE_KEY)
      .then((saved) => {
        if (active && isLanguage(saved)) {
          setCurrentLanguage(saved);
          setLanguageState(saved);
        }
      })
      .catch(() => {
        // No storage (e.g. a private browser window): keep the phone's language.
      });
    return () => {
      active = false;
    };
  }, []);

  function setLanguage(next: Language, options?: { syncProfile?: boolean }) {
    if (next === language) return;
    setCurrentLanguage(next);
    setLanguageState(next);
    AsyncStorage.setItem(STORAGE_KEY, next).catch(() => {});
    // Best effort: also the default meaning language in the user's DB profile.
    if (options?.syncProfile !== false) saveMeaningLanguage(next);
  }

  const value: LanguageState = { language, strings: translations[language], setLanguage };
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage(): LanguageState {
  const state = useContext(LanguageContext);
  if (!state) throw new Error('useLanguage() must be used inside <LanguageProvider>');
  return state;
}

/** The interface text in the current language. Screens re-render when it changes. */
export function useStrings(): Strings {
  return useLanguage().strings;
}
