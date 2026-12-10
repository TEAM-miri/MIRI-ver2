// Reads a backend response in either format and turns errors into a message ready to show.
// No Expo dependencies, so Node tests can run it. Value imports between such files keep
// their `.ts` extension, because Node can't find `../strings` without it.
//
// Two formats are accepted, because the v1 API isn't final:
// - current backend: success { "status": "success", "data": ... }, error { "detail": "..." }
//   (`detail` is a list for FastAPI input-validation errors)
// - v1 spec §4:      success { "ok": true, "data": ... },          error { "ok": false, "error": { "code", "message" } }

import { currentLanguage, currentStrings } from '../strings.ts';

// `cancelled` means the screen was closed: show nothing for it.
// `auth`: the session couldn't be restored (shown as "session expired" with a retry).
// `conflict` (409): something different is already stored, e.g. another summary for a page.
export type ApiErrorKind =
  | 'auth'
  | 'busy'
  | 'notFound'
  | 'invalid'
  | 'conflict'
  | 'server'
  | 'network'
  | 'timeout'
  | 'cancelled';

/** `code` is the server's error code when it sent one (v1 format), for screens that react to it. */
export type ApiError = { kind: ApiErrorKind; message: string; code?: string };
export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiError };

export function apiFailure(kind: ApiErrorKind, message: string, code?: string): { ok: false; error: ApiError } {
  return { ok: false, error: code ? { kind, message, code } : { kind, message } };
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * The `data` of a successful response in either format, or undefined when the body isn't one.
 * Used by new services; older parsers (vocab-data.ts, saved-data.ts) read the whole body.
 */
export function unwrapData(body: unknown): { data: unknown } | undefined {
  if (!isObject(body) || !('data' in body)) return undefined;
  if (body.status === 'success' || body.ok === true) return { data: body.data };
  return undefined;
}

/** True when a 2xx body is really an error in the v1 format ({ ok: false, ... }). */
function isErrorBody(body: unknown): boolean {
  return isObject(body) && (body.ok === false || body.status === 'error');
}

export function errorKindForStatus(status: number): ApiErrorKind {
  if (status === 401 || status === 403) return 'auth';
  if (status === 404) return 'notFound';
  if (status === 409) return 'conflict';
  if (status === 400 || status === 413 || status === 415 || status === 422) return 'invalid';
  // 503 includes "the DB migration isn't applied yet".
  if (status === 429 || status === 502 || status === 503 || status === 504) return 'busy';
  return 'server';
}

/**
 * The error in a response, with a message in the app language:
 * 1. a message the app has for the server's error code (every language),
 * 2. else the server's own message, only when the app is in Korean (the backend writes Korean),
 * 3. else the app's message for the kind of error.
 */
export function readError(status: number, body: unknown): ApiError {
  const strings = currentStrings();
  const error = isObject(body) && isObject(body.error) ? body.error : undefined;
  const detail = isObject(body) ? body.detail : undefined;
  // The v2 backend sends some codes as the whole `detail`, e.g. { "detail": "JOB_CONFLICT" }.
  const detailCode = typeof detail === 'string' && /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/.test(detail) ? detail : undefined;
  const rawCode = error?.code ?? (isObject(body) ? body.code ?? body.error_code : undefined) ?? detailCode;
  const code = typeof rawCode === 'string' && rawCode.trim() !== '' ? rawCode : undefined;
  // A bare code is never a message to show.
  const serverMessage = error?.message ?? (detailCode ? undefined : detail);

  // A v1 error inside a 2xx answer has no useful status: decide from the code alone.
  const kind = status >= 200 && status < 300 ? 'server' : errorKindForStatus(status);

  const codes: Record<string, string> = strings.errors.codes;
  if (code && codes[code]) return { kind, message: codes[code], code };
  if (currentLanguage() === 'ko' && typeof serverMessage === 'string' && serverMessage.trim() !== '') {
    return code ? { kind, message: serverMessage, code } : { kind, message: serverMessage };
  }
  const message =
    status === 413
      ? strings.errors.fileTooLarge
      : status === 415
        ? strings.errors.fileType
        : kind === 'busy'
          ? strings.errors.busy
          : kind === 'auth'
            ? strings.errors.auth
            : kind === 'invalid'
              ? strings.errors.rejected
              : strings.errors.generic;
  return code ? { kind, message, code } : { kind, message };
}

/**
 * A whole response → result.
 * @param parse  checks the success part; returns undefined if it isn't shaped as expected
 * @param unwrap true = `parse` gets the `data` (new services), false = the whole body (older parsers)
 */
export function readResponse<T>(
  status: number,
  bodyText: string,
  parse: (value: unknown) => T | undefined,
  unwrap: boolean,
): ApiResult<T> {
  const body = parseJson(bodyText);
  if (status >= 200 && status < 300 && !isErrorBody(body)) {
    const value = unwrap ? unwrapData(body) : { data: body };
    const data = value ? parse(value.data) : undefined;
    return data === undefined ? apiFailure('server', currentStrings().errors.generic) : { ok: true, data };
  }
  return { ok: false, error: readError(status, body) };
}
