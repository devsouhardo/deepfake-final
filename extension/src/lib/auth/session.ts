import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
import type { SupabaseSessionPayload } from '../../shared/types';
import { createClient } from '../supabase/client';
import { sessionToPayload } from './session-mapper';

type WorkerSessionSnapshot = SupabaseSessionPayload & { refresh_token: string };

function isWorkerSessionSnapshot(value: unknown): value is WorkerSessionSnapshot {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const snapshot = value as Partial<WorkerSessionSnapshot>;
  return typeof snapshot.access_token === 'string' && typeof snapshot.refresh_token === 'string';
}

export async function syncSessionToServiceWorker(session: Session | null): Promise<void> {
  if (!session) {
    await browser.runtime.sendMessage({ type: 'SIGN_OUT' });
    return;
  }
  await browser.runtime.sendMessage({
    type: 'SUPABASE_SESSION',
    session: sessionToPayload(session)
  });
}

/** Apply the service worker's current session without enabling panel persistence or refresh. */
export async function setSessionFromWorkerSnapshot(snapshot: unknown): Promise<Session | null> {
  const supabase = createClient();
  if (!isWorkerSessionSnapshot(snapshot)) {
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    if (error) {
      throw error;
    }
    return null;
  }

  const { data, error } = await supabase.auth.setSession(
    snapshot as { access_token: string; refresh_token: string }
  );
  if (error) {
    throw error;
  }
  return data.session;
}

export function onAuthStateChange(
  callback: (event: AuthChangeEvent, session: Session | null) => void
): { unsubscribe: () => void } {
  const supabase = createClient();
  const { data } = supabase.auth.onAuthStateChange((event, session) => {
    void syncSessionToServiceWorker(session);
    callback(event, session);
  });
  return { unsubscribe: () => data.subscription.unsubscribe() };
}

export async function signInWithPassword(email: string, password: string): Promise<Session> {
  const supabase = createClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) {
    throw error;
  }
  if (!data.session) {
    throw new Error('Sign in succeeded but no session was returned.');
  }
  await syncSessionToServiceWorker(data.session);
  return data.session;
}

export async function signUpWithPassword(email: string, password: string): Promise<Session | null> {
  const supabase = createClient();
  const { data, error } = await supabase.auth.signUp({ email, password });
  if (error) {
    throw error;
  }
  if (data.session) {
    await syncSessionToServiceWorker(data.session);
  }
  return data.session;
}

export async function signOut(): Promise<void> {
  const supabase = createClient();
  await supabase.auth.signOut();
  await syncSessionToServiceWorker(null);
}
