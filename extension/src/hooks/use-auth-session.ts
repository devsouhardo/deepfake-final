import type { Session } from '@supabase/supabase-js';
import { useCallback, useEffect, useState } from 'react';
import { getSession, onAuthStateChange } from '../lib/auth/session';

export function useAuthSession() {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;

    void getSession()
      .then((active) => {
        if (!cancelled) {
          setSession(active);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    const { unsubscribe } = onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setLoading(false);
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  const refreshSession = useCallback(async () => {
    const active = await getSession();
    setSession(active);
    return active;
  }, []);

  return { session, loading, refreshSession };
}
