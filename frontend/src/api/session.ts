// Pure session logic, shared by the native client and integration tests.
type Session = { access_token: string; expires_at?: number };
type Result = { data: { session: Session | null }; error: unknown };
export type AuthClient = {
  getSession(): Promise<Result>;
  signInAnonymously(): Promise<Result>;
  refreshSession(): Promise<Result>;
};

export function createTokenProvider(auth: AuthClient) {
  let pending: Promise<string> | undefined;
  let pendingRefresh = false;
  return async function getAccessToken(forceRefresh = false): Promise<string> {
    while (pending) {
      const refreshInFlight = pendingRefresh;
      const token = await pending;
      if (!forceRefresh || refreshInFlight) return token;
    }
    pendingRefresh = forceRefresh;
    pending = (async () => {
      let result = await auth.getSession();
      if (result.error) throw new Error('AUTH_FAILED');
      if (!result.data.session) {
        // Never silently create a new identity after a rejected saved session.
        if (forceRefresh) throw new Error('AUTH_FAILED');
        result = await auth.signInAnonymously();
      } else if (forceRefresh || (result.data.session.expires_at ?? 0) < Date.now() / 1000 + 120) {
        result = await auth.refreshSession();
      }
      if (result.error || !result.data.session?.access_token) throw new Error('AUTH_FAILED');
      return result.data.session.access_token;
    })();
    try { return await pending; } finally { pending = undefined; }
  };
}
