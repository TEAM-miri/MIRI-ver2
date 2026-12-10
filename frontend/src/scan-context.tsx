// Shared memory for one scan, so every screen can read the photo, settings and result.
// (Route params can only carry short strings, which is awkward for a whole word list.)
// The app language (also the meaning language) lives in language.tsx.

import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';

import type { Book } from '@/api/books-data';
import type { JobInfo } from '@/api/jobs-data';
import type { PageSummary } from '@/api/response-data';
import type { ScanData } from '@/api/scan';
import { DEFAULT_LEVEL, DEFAULT_WORD_COUNT, type Level } from '@/constants';

// The book and page number the photo goes into (v1), chosen before the upload.
export type ScanTarget = { book: Book; pageNumber: number };

// The page text the user corrected after the analysis, as the server stored it. Until the
// page is analyzed again, the result below was made from the old text.
export type EditedText = { pageId: string; version: number; text: string };

type ScanState = {
  // As taken or picked; photoUri is the same photo after cropping (or the same file).
  originalUri: string | null;
  photoUri: string | null;
  level: Level;
  wordCount: number;
  target: ScanTarget | null;
  result: ScanData | null;
  // Changes with every new result, also when the same page is analyzed again.
  resultNumber: number;
  edited: EditedText | null;
  // Corrections not saved yet: kept when the user leaves the text screen or a save fails.
  draftText: string | null;
  // True once the user picked a level and count for a scan in this session; until then the
  // scan settings screen starts from the saved learning settings (settings-context.tsx).
  settingsChosen: boolean;
  // Starts a new scan with a new photo, clearing any old result.
  startScan: (photoUri: string) => void;
  // The cropped photo, or the original when it's used whole.
  setPhoto: (photoUri: string) => void;
  setSettings: (level: Level, wordCount: number) => void;
  setTarget: (target: ScanTarget) => void;
  setResult: (result: ScanData) => void;
  // The result of an analysis that went on without its screen, with what it was made from.
  restoreScan: (info: JobInfo, result: ScanData) => void;
  // A summary made after the scan's own one failed.
  setSummary: (summary: PageSummary) => void;
  setEdited: (edited: EditedText) => void;
  setDraftText: (text: string | null) => void;
};

const ScanContext = createContext<ScanState | null>(null);

// Wrap the app in this (see _layout.tsx) so screens can call useScan().
export function ScanProvider({ children }: { children: ReactNode }) {
  const [originalUri, setOriginalUri] = useState<string | null>(null);
  const [photoUri, setPhotoUri] = useState<string | null>(null);
  const [level, setLevel] = useState<Level>(DEFAULT_LEVEL);
  const [wordCount, setWordCount] = useState(DEFAULT_WORD_COUNT);
  const [result, setResult] = useState<ScanData | null>(null);
  const [resultNumber, setResultNumber] = useState(0);
  const [target, setTarget] = useState<ScanTarget | null>(null);
  const [edited, setEdited] = useState<EditedText | null>(null);
  const [draftText, setDraftText] = useState<string | null>(null);
  const [settingsChosen, setSettingsChosen] = useState(false);

  // Stable, because the analyzing screen's request effect depends on it.
  const saveResult = useCallback((data: ScanData) => {
    setResult(data);
    setResultNumber((current) => current + 1);
    setEdited(null);
    setDraftText(null);
  }, []);

  // Stable, too.
  const restoreScan = useCallback(
    (info: JobInfo, data: ScanData) => {
      setOriginalUri(info.photoUri);
      setPhotoUri(info.photoUri);
      setLevel(info.level);
      setWordCount(info.wordCount);
      setTarget({ book: { id: info.bookId, title: info.bookTitle }, pageNumber: info.pageNumber });
      saveResult(data);
    },
    [saveResult],
  );

  const value: ScanState = {
    originalUri,
    photoUri,
    level,
    wordCount,
    target,
    result,
    resultNumber,
    edited,
    draftText,
    settingsChosen,
    startScan: (uri) => {
      setOriginalUri(uri);
      setPhotoUri(uri);
      setTarget(null);
      setResult(null);
      setEdited(null);
      setDraftText(null);
    },
    setPhoto: (uri) => {
      setPhotoUri(uri);
      // Anything made from another crop doesn't belong to this photo. The book stays chosen.
      setResult(null);
      setEdited(null);
      setDraftText(null);
    },
    setSettings: (newLevel, newCount) => {
      setLevel(newLevel);
      setWordCount(newCount);
      setSettingsChosen(true);
    },
    setTarget,
    setResult: saveResult,
    restoreScan,
    setSummary: (summary) => setResult((current) => (current ? { ...current, summary } : current)),
    setEdited,
    setDraftText,
  };

  return <ScanContext.Provider value={value}>{children}</ScanContext.Provider>;
}

export function useScan(): ScanState {
  const state = useContext(ScanContext);
  if (!state) throw new Error('useScan() must be used inside <ScanProvider>');
  return state;
}
