// No Expo dependencies: exercise the exact HTTP/JWT contract in Node tests.
// `body`: FormData = multipart, string = JSON, null = no body.
// `method`: defaults to GET without a body and POST with one.

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export async function authorizedFetch(
  url: string,
  body: FormData | string | null,
  signal: AbortSignal,
  getToken: (forceRefresh?: boolean) => Promise<string>,
  method: HttpMethod = body === null ? 'GET' : 'POST',
): Promise<Response> {
  const tokenWithCancellation = (forceRefresh: boolean) => new Promise<string>((resolve, reject) => {
    if (signal.aborted) { reject(new Error('CANCELLED')); return; }
    const onAbort = () => reject(new Error('CANCELLED'));
    signal.addEventListener('abort', onAbort, { once: true });
    getToken(forceRefresh).then(resolve, () => reject(new Error('AUTH_FAILED')))
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await tokenWithCancellation(attempt > 0);
    if (signal.aborted) throw new Error('CANCELLED');
    // Multipart gets no Content-Type on purpose: fetch adds it with the boundary.
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (typeof body === 'string') headers['Content-Type'] = 'application/json';
    const response = await fetch(url, body === null ? { method, signal, headers } : { method, body, signal, headers });
    // Only retry unauthorized requests, which the backend rejects before AI or DB work.
    if (response.status !== 401 || attempt === 1) return response;
    await response.text();
  }
  throw new Error('AUTH_FAILED');
}
