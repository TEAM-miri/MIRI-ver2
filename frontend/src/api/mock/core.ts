// Shared pieces of the fake server (EXPO_PUBLIC_USE_MOCK=true).
//
// The mock returns the same raw HTTP status + body text the real server would send, so the
// real response-parsing code runs in mock mode too.

import type { HttpMethod } from '../transport';

export type RawResponse = { status: number; bodyText: string };

// ---------------------------------------------------------------------------
// Scenarios: each group is one row of chips in the developer panel on Home (MockPanel).
// ---------------------------------------------------------------------------

export type MockGroup = {
  id: string;
  label: string; // not translated on purpose: users never see the panel
  scenarios: { id: string; label: string }[];
  get: () => string;
  set: (id: string) => void;
};

/** A group of scenarios; the first one is the default. `onSet` runs when one is picked. */
export function scenarioGroup<T extends string>(
  id: string,
  label: string,
  scenarios: { id: T; label: string }[],
  onSet?: (scenario: T) => void,
): { group: MockGroup; get: () => T } {
  let current: T = scenarios[0].id;
  return {
    get: () => current,
    group: {
      id,
      label,
      scenarios,
      get: () => current,
      set: (scenario) => {
        current = scenario as T;
        onSet?.(current);
      },
    },
  };
}

// ---------------------------------------------------------------------------
// JSON routes for the v1 features (books, jobs, Q&A, ...). Each feature file exports its own.
// ---------------------------------------------------------------------------

export type MockRequest = {
  method: HttpMethod;
  path: string;
  match: RegExpMatchArray; // the route pattern's groups, e.g. ids from the path
  body: Record<string, unknown>; // parsed JSON body, {} when there is none
  signal: AbortSignal;
};

export type MockRoute = {
  method: HttpMethod;
  pattern: RegExp;
  handle: (request: MockRequest) => Promise<RawResponse>;
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Waits `ms` milliseconds, but stops early (by throwing) if the request is aborted.
export function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    });
  });
}

// Never answers (waits until aborted), so the caller's timeout has to kick in.
export function never(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('Aborted'))));
}

// The same error React Native's fetch throws when the server can't be reached.
export function networkError(): TypeError {
  return new TypeError('Network request failed');
}

// Current backend: FastAPI error body { "detail": ... } and success { "status": "success", "data" }.
export function errorBody(detail: unknown): string {
  return JSON.stringify({ detail });
}

export function ok(data: unknown): RawResponse {
  return { status: 200, bodyText: JSON.stringify({ status: 'success', data }) };
}

// v1 spec format: { ok: true, data } / { ok: false, error: { code, message } }. The new
// mocks use it, so both formats keep getting exercised (envelope.ts accepts either).
export function v1Ok(data: unknown, status = 200): RawResponse {
  return { status, bodyText: JSON.stringify({ ok: true, data }) };
}

export function v1Error(status: number, code: string, message: string): RawResponse {
  return { status, bodyText: JSON.stringify({ ok: false, error: { code, message } }) };
}

// Shaped like a UUID; real ones come from the DB.
let nextId = 1;
export function fakeId(): string {
  return `00000000-0000-4000-8000-${String(nextId++).padStart(12, '0')}`;
}
