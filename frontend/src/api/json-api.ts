// JSON requests to the backend. Like scan.ts, they return `{ ok, data }` or
// `{ ok: false, error }` with a message ready to show, and never throw.
// - callJsonApi: GET or POST; `parse` gets the whole body (vocab.ts, saved.ts).
// - requestJson: any method; `parse` gets the `data` of either response format (v1 services).

import { API_URL, USE_MOCK } from '@/config';
import { currentStrings } from '@/strings';

import { getAccessToken } from './auth';
import { apiFailure, readResponse, type ApiResult } from './envelope';
import { mockJsonRequest, type RawResponse } from './mock';
import { authorizedFetch, type HttpMethod } from './transport';
export type { ApiError, ApiErrorKind, ApiResult } from './envelope';

type Request<T> = {
  method: HttpMethod;
  path: string;
  body: object | null;
  parse: (value: unknown) => T | undefined;
  signal: AbortSignal;
  timeoutMs: number;
  unwrap: boolean;
};

/**
 * @param parse      checks the success body; returns undefined if it isn't shaped as expected
 * @param timeoutMs  how long to wait before giving up
 */
export function callJsonApi<T>(
  path: string,
  body: object | null,
  parse: (body: unknown) => T | undefined,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<ApiResult<T>> {
  return send({ method: body === null ? 'GET' : 'POST', path, body, parse, signal, timeoutMs, unwrap: false });
}

/**
 * One request to a v1 endpoint. `parse` checks the response's `data`
 * ({ status: "success", data } or { ok: true, data }).
 */
export function requestJson<T>(options: {
  method: HttpMethod;
  path: string;
  body?: object | null;
  parse: (data: unknown) => T | undefined;
  signal: AbortSignal;
  timeoutMs: number;
}): Promise<ApiResult<T>> {
  return send({ ...options, body: options.body ?? null, unwrap: true });
}

async function send<T>({ method, path, body, parse, signal, timeoutMs, unwrap }: Request<T>): Promise<ApiResult<T>> {
  if (signal.aborted) return apiFailure('cancelled', '');

  // Our own controller, so both the timeout and the caller can stop the request.
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onCancel = () => controller.abort();
  signal.addEventListener('abort', onCancel);

  try {
    const json = body === null ? null : JSON.stringify(body);
    let response: RawResponse;
    if (USE_MOCK) {
      response = await mockJsonRequest(path, json, controller.signal, method);
    } else {
      const res = await authorizedFetch(`${API_URL}${path}`, json, controller.signal, getAccessToken, method);
      response = { status: res.status, bodyText: await res.text() };
    }
    if (signal.aborted) return apiFailure('cancelled', '');
    if (timedOut) return apiFailure('timeout', currentStrings().errors.timeout);
    return readResponse(response.status, response.bodyText, parse, unwrap);
  } catch (error) {
    if (signal.aborted) return apiFailure('cancelled', '');
    if (timedOut) return apiFailure('timeout', currentStrings().errors.timeout);
    if (error instanceof Error && error.message === 'AUTH_FAILED') return apiFailure('auth', currentStrings().errors.auth);
    if (__DEV__) console.warn(`[api] ${method} ${path} failed:`, error);
    return apiFailure('network', currentStrings().errors.network);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onCancel);
  }
}
