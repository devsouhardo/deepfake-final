import { useCallback, useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { getAccount, type UserAccount } from '../lib/backend-api';

const POLL_MS = 2000;
const POLL_TIMEOUT_MS = 60_000;

export function useAccount(session: Session | null) {
  const [account, setAccount] = useState<UserAccount | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [polling, setPolling] = useState(false);
  const [pollTimedOut, setPollTimedOut] = useState(false);

  const refreshAccount = useCallback(async (): Promise<UserAccount | null> => {
    if (!session?.access_token) {
      setAccount(null);
      return null;
    }
    setLoading(true);
    setError(null);
    try {
      const acc = await getAccount(session.access_token);
      setAccount(acc);
      return acc;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load account';
      setError(message);
      return null;
    } finally {
      setLoading(false);
    }
  }, [session?.access_token]);

  useEffect(() => {
    if (!session?.access_token) {
      setAccount(null);
      setError(null);
      return;
    }
    void refreshAccount();
  }, [session?.access_token, refreshAccount]);

  const pollUntilReady = useCallback(async (): Promise<UserAccount | null> => {
    if (!session?.access_token) {
      return null;
    }
    setPolling(true);
    setPollTimedOut(false);
    setError(null);
    const started = Date.now();

    const poll = async (): Promise<UserAccount | null> => {
      try {
        const acc = await getAccount(session.access_token);
        setAccount(acc);
        if (acc.onboarding_status === 'ready') {
          setPolling(false);
          return acc;
        }
        if (Date.now() - started >= POLL_TIMEOUT_MS) {
          setPollTimedOut(true);
          setPolling(false);
          return acc;
        }
        await new Promise((resolve) => window.setTimeout(resolve, POLL_MS));
        return poll();
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to load account';
        setError(message);
        setPolling(false);
        return null;
      }
    };

    return poll();
  }, [session?.access_token]);

  return {
    account,
    loading,
    error,
    polling,
    pollTimedOut,
    refreshAccount,
    pollUntilReady
  };
}
