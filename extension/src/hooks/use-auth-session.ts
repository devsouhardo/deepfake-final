import type { Session } from '@supabase/supabase-js';
import { useCallback, useEffect, useState } from 'react';
import {
  onAuthStateChange,
  setSessionFromWorkerSnapshot
} from '../lib/auth/session';
import { SUPABASE_SESSION_STORAGE_KEY } from '../shared/storage-keys';

export async function bootstrapAuthSession(): Promise<Session | null> {
  const data = await browser.storage.local.get(SUPABASE_SESSION_STORAGE_KEY);
  return setSessionFromWorkerSnapshot(data[SUPABASE_SESSION_STORAGE_KEY]);
}

export function useAuthSession() {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;

    const applyWorkerSnapshot = async (snapshot: unknown) => {
      try {
        const active = await setSessionFromWorkerSnapshot(snapshot);
        if (!cancelled) {
          setSession(active);
          setLoading(false);
        }
      } catch {
        if (!cancelled) {
          setSession(null);
          setLoading(false);
        }
      }
    };

    const { unsubscribe } = onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setLoading(false);
    });

    const onStorageChanged = (
      changes: Record<string, Browser.storage.StorageChange>,
      area: string
    ) => {
      if (area === 'local' && changes[SUPABASE_SESSION_STORAGE_KEY]) {
        void applyWorkerSnapshot(changes[SUPABASE_SESSION_STORAGE_KEY].newValue);
      }
    };
    browser.storage.onChanged.addListener(onStorageChanged);
    void bootstrapAuthSession()
      .then((active) => {
        if (!cancelled) {
          setSession(active);
          setLoading(false);
        }
      })
      .catch(() => applyWorkerSnapshot(undefined));

    return () => {
      cancelled = true;
      unsubscribe();
      browser.storage.onChanged.removeListener(onStorageChanged);
    };
  }, []);

  const refreshSession = useCallback(async () => {
    try {
      const active = await bootstrapAuthSession();
      setSession(active);
      return active;
    } catch {
      setSession(null);
      return null;
    }
  }, []);

  return { session, loading, refreshSession };
}
