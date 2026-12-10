import 'react-native-url-polyfill/auto';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { AppState, Platform } from 'react-native';

import { createTokenProvider } from './session';

let client: SupabaseClient | undefined;
let provider: ReturnType<typeof createTokenProvider> | undefined;

// Lazy initialization: mock mode must work without Supabase configuration.
function getClient(): SupabaseClient | undefined {
  if (!client) {
    const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
    const key = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (!url || !key) return undefined;
    client = createClient(url, key, {
      auth: {
        ...(Platform.OS !== 'web' ? { storage: AsyncStorage } : {}),
        autoRefreshToken: true, persistSession: true, detectSessionInUrl: false,
      },
      global: {
        // Every Supabase request gives up after 15 seconds, or earlier if its caller cancels.
        fetch: async (input, init) => {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 15_000);
          const outer = init?.signal;
          const onAbort = () => controller.abort();
          if (outer?.aborted) controller.abort();
          else outer?.addEventListener('abort', onAbort, { once: true });
          try { return await fetch(input, { ...init, signal: controller.signal }); }
          finally {
            clearTimeout(timer);
            outer?.removeEventListener('abort', onAbort);
          }
        },
      },
    });
    if (Platform.OS !== 'web') {
      if (AppState.currentState === 'active') client.auth.startAutoRefresh();
      AppState.addEventListener('change', state => {
        if (state === 'active') client?.auth.startAutoRefresh();
        else client?.auth.stopAutoRefresh();
      });
    }
    provider = createTokenProvider(client.auth);
  }
  return client;
}

export function getAccessToken(forceRefresh = false): Promise<string> {
  if (!getClient() || !provider) return Promise.reject(new Error('AUTH_CONFIG'));
  return provider(forceRefresh);
}

/**
 * The Supabase client with a signed-in (anonymous) session, for reading the user's own
 * rows directly. Row-level security lets each user see only their own data.
 */
export async function getSignedInClient(): Promise<SupabaseClient> {
  await getAccessToken();
  return client as SupabaseClient;
}
