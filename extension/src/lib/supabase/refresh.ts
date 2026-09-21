import type { Session } from '@supabase/supabase-js';
import type { SupabaseSessionPayload } from '../../shared/types';
import { sessionToPayload } from '../auth/session-mapper';

/**
 * Refreshes the service worker's own session snapshot.
 *
 * Deliberately not `supabase.auth.refreshSession()` on the singleton in
 * `./client.ts` (#123): that client is the side panel's, configured with
 * `persistSession: true` + `autoRefreshToken: true` against the shared
 * `odinSupabaseAuthStorage` key. Calling it from the service worker would make
 * two independent refreshers rotate the same refresh token from two contexts
 * with no coordination — and since Supabase rotates refresh tokens, whichever
 * one loses the race gets signed out. The worker keeps its own snapshot under
 * `odinSupabaseSession` precisely so the two cannot clobber each other.
 *
 * The response mapping does go through `sessionToPayload`, so there is one
 * `Session -> SupabaseSessionPayload` mapping in the codebase, not two.
 */
export async function refreshSupabaseSession(
  supabaseUrl: string,
  anonKey: string,
  refreshToken: string
): Promise<SupabaseSessionPayload | null> {
  // Refresh-token rotation belongs exclusively to the service worker. The
  // side panel receives the resulting snapshot through browser.storage.local
  // and must never exchange a refresh token independently.
  const res = await fetch(`${supabaseUrl.replace(/\/$/, '')}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: anonKey,
      Authorization: `Bearer ${anonKey}`
    },
    body: JSON.stringify({ refresh_token: refreshToken })
  });

  if (!res.ok) {
    return null;
  }

  const session = (await res.json()) as Partial<Session>;
  if (!session.access_token) {
    return null;
  }

  const payload = sessionToPayload(session as Session);
  const expiresIn = payload.expires_in ?? 3600;
  return {
    ...payload,
    // Keep the rotated token, but never drop to undefined if the response omits
    // one; and derive expires_at ourselves when the endpoint leaves it out.
    refresh_token: payload.refresh_token ?? refreshToken,
    expires_in: expiresIn,
    expires_at: payload.expires_at ?? Math.floor(Date.now() / 1000) + expiresIn
  };
}
