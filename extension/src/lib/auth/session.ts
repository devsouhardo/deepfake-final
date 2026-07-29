import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
import { createClient } from '../supabase/client';
import { sessionToPayload } from './session-mapper';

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

export async function getSession(): Promise<Session | null> {
  const supabase = createClient();
  const { data } = await supabase.auth.getSession();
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
