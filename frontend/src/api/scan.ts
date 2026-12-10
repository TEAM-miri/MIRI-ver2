// The photo scan: POST /api/v1/scan (the current, synchronous analysis).
// Screens call `scanImage()` and get back app-friendly data or a ready-to-show error.
// If the scan response format changes, only this file and response-data.ts should need editing.

import { File as DeviceFile } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { Platform } from 'react-native';

import { API_URL, USE_MOCK } from '@/config';
import type { Level } from '@/constants';
import { releaseImages } from '@/photo';
import { currentLanguage, currentStrings } from '@/strings';

import { mockRequest, type RawResponse } from './mock';
import { getAccessToken } from './auth';
import { authorizedFetch } from './transport';
import { toScanData, type Language, type ScanData } from './response-data';
export type { ScanData, VocabItem } from './response-data';

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

// Backends before v2 only take the Korean level names, so a scan without a book still sends
// those. A scan into a book needs v2, which takes the English ones.
const SCAN_LEVELS: Record<Level, string> = { beginner: '초급', intermediate: '중급', advanced: '고급' };

const MAX_IMAGE_SIDE = 1600; // px, longest side after resizing
const JPEG_QUALITY = 0.7; // 0 = smallest file, 1 = best quality

// How long to wait for the server before giving up: the backend itself takes up to 180 seconds
// (it checks the summary). Mock mode uses a shorter value so the timeout error is quick to test.
const TIMEOUT_MS = USE_MOCK ? 5_000 : 200_000;

// ---------------------------------------------------------------------------
// Types the rest of the app uses (camelCase, independent of the server's field names)
// ---------------------------------------------------------------------------

// `cancelled` means the user pressed Cancel: screens should show nothing for it.
// `retake` means the photo itself is the problem (too dark, two pages, blurry...):
// sending it again can't help, only a new photo.
// `bookNotFound`: the chosen book was deleted, so another one must be picked.
export type ScanErrorKind =
  | 'bookNotFound'
  | 'noText'
  | 'retake'
  | 'busy'
  | 'server'
  | 'network'
  | 'timeout'
  | 'image'
  | 'cancelled'
  | 'auth';

export type ScanError = {
  kind: ScanErrorKind;
  message: string; // Korean, safe to show to the user as-is
};

// Either it worked (`ok: true`, with data) or it didn't (`ok: false`, with an error).
// Returning this instead of throwing means screens never need try/catch.
export type ScanResult = { ok: true; data: ScanData } | { ok: false; error: ScanError };

// ---------------------------------------------------------------------------
// Main function
// ---------------------------------------------------------------------------

export type ScanRequest = {
  uri: string; // local photo URI from the image picker
  level: Level;
  wordCount: number;
  meaningLanguage: Language;
  // Where to store the page (v1). Sending the same photo again for the same page is safe:
  // the server answers with the version it already stored.
  book?: ScanBook;
};

// `requestId` is the same for every retry of one "시작" tap. The backend ignores it for now.
export type ScanBook = { bookId: string; pageNumber: number; requestId: string };

/**
 * Uploads a photo and returns the vocabulary list.
 * @param signal     abort this (e.g. from the Cancel button) to stop the request
 * @param onSending  called when the photo is ready and the request starts
 */
export async function scanImage(request: ScanRequest, signal: AbortSignal, onSending?: () => void): Promise<ScanResult> {
  // 1. Shrink the photo and convert it to JPEG.
  let jpegUri: string;
  try {
    jpegUri = await prepareImageOnce(request.uri);
  } catch (error) {
    // Development builds only: the real reason in the terminal, since the screen shows
    // just the friendly message.
    if (__DEV__) console.warn('[scan] preparing the photo failed:', error);
    return failure('image', currentStrings().errors.image);
  }
  if (signal.aborted) return failure('cancelled', '');
  onSending?.();

  // 2. Send it, with a timeout. We use our own AbortController so that both
  //    the timeout and the caller's Cancel button can stop the request.
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, TIMEOUT_MS);
  const onCancel = () => controller.abort();
  signal.addEventListener('abort', onCancel);

  try {
    const response = USE_MOCK
      ? await mockRequest(request.wordCount, request.meaningLanguage, controller.signal, request.book)
      : await sendRequest(jpegUri, request, controller.signal);
    // 3. Turn the raw response into data or a friendly error.
    if (signal.aborted) return failure('cancelled', '');
    if (timedOut) return failure('timeout', currentStrings().errors.timeout);
    return parseResponse(response, request.book !== undefined);
  } catch (error) {
    // fetch throws (instead of returning a status) when the request never completed.
    if (signal.aborted) return failure('cancelled', '');
    if (timedOut) return failure('timeout', currentStrings().errors.timeout);
    if (error instanceof Error && error.message === 'AUTH_FAILED') return failure('auth', currentStrings().errors.auth);
    // Development builds only: the real reason in the terminal. "Network" also covers
    // errors thrown while building the request, not just an unreachable server.
    if (__DEV__) console.warn('[scan] request failed:', error);
    return failure('network', currentStrings().errors.network);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onCancel);
  }
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

type ManipulatorContext = ReturnType<typeof ImageManipulator.manipulate>;
type NativeImage = Awaited<ReturnType<ManipulatorContext['renderAsync']>>;

// Resizes so the longest side is at most MAX_IMAGE_SIDE, then saves as JPEG.
// This avoids iPhone HEIC photos (server answers 415) and huge files (server answers 413).
//
// Everything is released as soon as it's done, also when a step fails (photo.ts): leftovers
// from one scan made the next one fail on Android.
async function prepareImage(uri: string): Promise<string> {
  const readContext = ImageManipulator.manipulate(uri);
  let original: NativeImage | undefined;
  let resizeContext: ManipulatorContext | undefined;
  let resized: NativeImage | undefined;
  try {
    original = await readContext.renderAsync();
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(original.width, original.height)); // never enlarge

    resizeContext = ImageManipulator.manipulate(original);
    resizeContext.resize({ width: Math.round(original.width * scale), height: Math.round(original.height * scale) });
    resized = await resizeContext.renderAsync();
    // The saved JPEG is a file on disk, so it outlives the released images.
    const saved = await resized.saveAsync({ format: SaveFormat.JPEG, compress: JPEG_QUALITY });
    return saved.uri;
  } finally {
    releaseImages(resized, resizeContext, original, readContext);
  }
}

// The last prepared photo. A retry must send exactly the same bytes: the server recognises
// them and reuses the text it read, so the page isn't stored as a new version.
let prepared: { uri: string; jpegUri: string } | null = null;

/** The photo as a small JPEG file. The same file again for the same photo. */
export async function prepareImageOnce(uri: string): Promise<string> {
  if (prepared?.uri === uri && isStillThere(prepared.jpegUri)) return prepared.jpegUri;
  const jpegUri = await prepareImage(uri);
  prepared = { uri, jpegUri };
  return jpegUri;
}

// Phones may clear the cache folder; on the web the photo lives in the page's memory.
function isStillThere(jpegUri: string): boolean {
  return Platform.OS === 'web' || new DeviceFile(jpegUri).exists;
}

/** The fields of one scan, for POST /api/v1/scan and POST /api/v1/jobs. */
export async function scanForm(jpegUri: string, request: ScanRequest, signal: AbortSignal): Promise<FormData> {
  const { level, wordCount, meaningLanguage, book } = request;
  const form = new FormData();
  if (Platform.OS === 'web') {
    const image = await fetch(jpegUri, { signal });
    form.append('file', await image.blob(), 'photo.jpg');
  } else {
    // On phones Expo 57 replaces fetch with expo/fetch, which can't upload React Native's
    // old `{ uri, name, type }` file object: it throws before sending ("Unsupported
    // FormDataPart implementation"). A file-system File reads its own bytes, and its type
    // comes from the extension (.jpg → image/jpeg). TypeScript's FormData only knows Blob.
    form.append('file', new DeviceFile(jpegUri) as unknown as Blob);
  }
  form.append('level', book ? level : SCAN_LEVELS[level]);
  form.append('word_count', String(wordCount));
  // Language of the meanings and the summary. Backends before AI v11 ignore this field.
  form.append('meaning_language', meaningLanguage);
  if (book) {
    form.append('book_id', book.bookId);
    form.append('page_number', String(book.pageNumber));
    form.append('request_id', book.requestId);
  }
  return form;
}

async function sendRequest(jpegUri: string, request: ScanRequest, signal: AbortSignal): Promise<RawResponse> {
  const form = await scanForm(jpegUri, request, signal);

  // No Content-Type header on purpose: fetch adds `multipart/form-data` together with
  // the "boundary" value the server needs. Setting it by hand breaks the upload.
  const response = await authorizedFetch(`${API_URL}/api/v1/scan`, form, signal, getAccessToken);
  return { status: response.status, bodyText: await response.text() };
}

function parseResponse({ status, bodyText }: RawResponse, hasBook: boolean): ScanResult {
  const body = parseJson(bodyText);
  const strings = currentStrings();

  if (status === 200) {
    const data = toScanData(body);
    return data ? { ok: true, data } : failure('server', strings.errors.generic);
  }

  // FastAPI errors look like { "detail": ... }. When `detail` is a string it's a friendly
  // message written by the backend, in Korean: shown as is only when the app is in Korean.
  const detail = isObject(body) ? body.detail : undefined;
  const backendMessage = currentLanguage() === 'ko' && typeof detail === 'string' && detail.trim() !== '' ? detail : null;

  // The backend's photo checks answer 422 with "retake_required": true and a `reason`
  // (IMAGE_TOO_DARK, MULTIPLE_PAGES_SUSPECTED, ...); the reason has a message in every language.
  if (isObject(body) && (body.retake_required === true || body.status === 'retake_required')) {
    const reason = body.reason;
    const reasons: Record<string, string> = strings.errors.retakeReasons;
    const translated = typeof reason === 'string' ? reasons[reason] : undefined;
    return failure('retake', backendMessage ?? translated ?? strings.errors.retakeMessage);
  }

  // Only a missing book answers 404 (the backend's message doesn't say what is missing).
  if (hasBook && status === 404) return failure('bookNotFound', strings.errors.codes.BOOK_NOT_FOUND);

  const kind = errorKindForStatus(status);
  if (backendMessage) return failure(kind, backendMessage);
  // `detail` is a list (a FastAPI input-validation error) or missing (e.g. a plain-text
  // "Internal Server Error"). Neither is readable for users, so use our own message.
  if (Array.isArray(detail)) return failure(kind, strings.errors.generic);
  return failure(kind, fallbackMessage(kind, status));
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function failure(kind: ScanErrorKind, message: string): ScanResult {
  return { ok: false, error: { kind, message } };
}

function errorKindForStatus(status: number): ScanErrorKind {
  if (status === 422) return 'noText';
  if (status === 401 || status === 403) return 'auth';
  if (status === 429 || status === 502 || status === 503 || status === 504) return 'busy';
  return 'server'; // 413, 415, 500 and anything unexpected
}

function fallbackMessage(kind: ScanErrorKind, status: number): string {
  const strings = currentStrings();
  if (status === 413) return strings.errors.fileTooLarge;
  if (status === 415) return strings.errors.fileType;
  if (kind === 'noText') return strings.errors.noText;
  if (kind === 'busy') return strings.errors.busy;
  if (kind === 'auth') return strings.errors.auth;
  return strings.errors.generic;
}

// Returns the parsed JSON, or undefined if the text isn't JSON.
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

