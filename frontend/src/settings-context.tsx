// The saved learning settings (FE-01), shared by every screen.
// At start: the copy saved on this phone shows right away, then the server's answer replaces
// it. The meaning language is the app language (language.tsx), so it always follows the
// language picked on Home or saved here.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import type { ApiError, ApiResult } from '@/api/envelope';
import { loadSettings, saveSettings } from '@/api/settings';
import { defaultSettings, invalidFields, usableSettings, type LearningSettings } from '@/api/settings-data';
import { useLanguage } from '@/language';

const STORAGE_KEY = 'miri.settings';

// Where the shown values come from:
// default = nothing saved anywhere yet, device = this phone's copy, server = confirmed by the server.
export type SettingsSource = 'default' | 'device' | 'server';

type SettingsState = {
  // As saved, even if the server holds invalid values: the settings screen flags those.
  settings: LearningSettings;
  // Safe to use and send: invalid fields replaced by the defaults. Every other screen uses this.
  usable: LearningSettings;
  source: SettingsSource;
  loading: boolean;
  // The last load from the server failed (the shown values are the phone's or the defaults).
  loadError: ApiError | null;
  // Asks the server again.
  reload: () => void;
  // Saves, and on success updates every screen and the app language.
  save: (next: LearningSettings, signal: AbortSignal) => Promise<ApiResult<LearningSettings>>;
};

const SettingsContext = createContext<SettingsState | null>(null);

// Inside LanguageProvider (see _layout.tsx).
export function SettingsProvider({ children }: { children: ReactNode }) {
  const { language, setLanguage } = useLanguage();
  const [stored, setStored] = useState<{ settings: LearningSettings; source: SettingsSource } | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const controller = useRef<AbortController | null>(null);

  // Asks the server, cancelling a request still running. Sets state only when it answers.
  const fetchFromServer = useCallback(() => {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    loadSettings(current.signal).then((result) => {
      if (current.signal.aborted) return;
      setLoading(false);
      if (!result.ok) {
        if (result.error.kind !== 'cancelled') setLoadError(result.error);
        return;
      }
      setLoadError(null);
      // null = never saved on the server: keep whatever the phone has.
      if (result.data) {
        setStored({ settings: result.data, source: 'server' });
        writeDeviceCopy(result.data);
      }
    });
  }, []);

  const reload = useCallback(() => {
    setLoading(true);
    fetchFromServer();
  }, [fetchFromServer]);

  // The phone's copy first, then the server (`loading` starts as true).
  useEffect(() => {
    let active = true;
    readDeviceCopy().then((copy) => {
      if (active && copy) setStored((now) => now ?? { settings: copy, source: 'device' });
    });
    fetchFromServer();
    return () => {
      active = false;
      controller.current?.abort();
    };
  }, [fetchFromServer]);

  async function save(next: LearningSettings, signal: AbortSignal): Promise<ApiResult<LearningSettings>> {
    const result = await saveSettings(next, signal);
    if (result.ok) {
      setStored({ settings: result.data, source: 'server' });
      setLoadError(null);
      writeDeviceCopy(result.data);
      // The server already has the meaning language: don't save it to the profile again.
      if (result.data.meaningLanguage !== language) setLanguage(result.data.meaningLanguage, { syncProfile: false });
    }
    return result;
  }

  const defaults = defaultSettings(language);
  // The meaning language is always the current app language.
  const settings = { ...(stored?.settings ?? defaults), meaningLanguage: language };
  const value: SettingsState = {
    settings,
    usable: usableSettings(settings, defaults),
    source: stored?.source ?? 'default',
    loading,
    loadError,
    reload,
    save,
  };
  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useLearningSettings(): SettingsState {
  const state = useContext(SettingsContext);
  if (!state) throw new Error('useLearningSettings() must be used inside <SettingsProvider>');
  return state;
}

// ---------------------------------------------------------------------------
// The copy on this phone. Best effort: storage errors never stop the app.
// ---------------------------------------------------------------------------

async function readDeviceCopy(): Promise<LearningSettings | undefined> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as LearningSettings;
    // Never show a broken copy (e.g. one saved before the level values changed).
    return invalidFields(parsed).length === 0 ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function writeDeviceCopy(settings: LearningSettings) {
  AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(settings)).catch(() => {});
}
