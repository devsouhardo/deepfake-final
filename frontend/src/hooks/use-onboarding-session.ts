"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { Session } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/client";
import {
  getAccount,
  onboardingPathForAccount,
  type UserAccount,
} from "@/lib/backend-api";
import {
  isExtensionOnboardingSource,
  sendSessionToExtension,
} from "@/lib/extension-handoff";

export function useOnboardingSession() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const supabase = useMemo(() => createClient(), []);

  const [session, setSession] = useState<Session | null>(null);
  const [account, setAccount] = useState<UserAccount | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fromExtension = isExtensionOnboardingSource(searchParams);

  const handoffToExtension = useCallback(
    (activeSession: Session) => {
      if (fromExtension) {
        sendSessionToExtension(activeSession);
      }
    },
    [fromExtension]
  );

  const refreshAccount = useCallback(async (accessToken: string) => {
    return getAccount(accessToken);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function init() {
      setLoading(true);
      setError(null);

      const { data, error: sessionError } = await supabase.auth.getSession();
      if (cancelled) return;

      if (sessionError) {
        setError(sessionError.message);
        setLoading(false);
        return;
      }

      const activeSession = data.session;
      setSession(activeSession);

      if (activeSession) {
        handoffToExtension(activeSession);
        try {
          const acct = await refreshAccount(activeSession.access_token);
          if (!cancelled) {
            setAccount(acct);
          }
        } catch (err) {
          if (!cancelled) {
            setError(err instanceof Error ? err.message : "Failed to load account");
          }
        }
      }

      if (!cancelled) {
        setLoading(false);
      }
    }

    void init();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      if (nextSession) {
        handoffToExtension(nextSession);
        void refreshAccount(nextSession.access_token)
          .then(setAccount)
          .catch((err) =>
            setError(err instanceof Error ? err.message : "Failed to load account")
          );
      } else {
        setAccount(null);
      }
    });

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, [supabase, handoffToExtension, refreshAccount]);

  const requireSession = useCallback(() => {
    if (!session) {
      router.replace(
        fromExtension ? "/onboarding?source=extension" : "/onboarding"
      );
      return null;
    }
    return session;
  }, [session, router, fromExtension]);

  const redirectForAccount = useCallback(
    (acct: UserAccount, currentPath: string) => {
      const target = onboardingPathForAccount(acct);
      if (target !== currentPath) {
        const qs = fromExtension ? "?source=extension" : "";
        router.replace(`${target}${qs}`);
      }
    },
    [router, fromExtension]
  );

  const signOut = useCallback(async () => {
    await supabase.auth.signOut();
    router.replace(fromExtension ? "/onboarding?source=extension" : "/onboarding");
  }, [supabase.auth, router, fromExtension]);

  return {
    supabase,
    session,
    account,
    loading,
    error,
    fromExtension,
    requireSession,
    redirectForAccount,
    refreshAccount,
    handoffToExtension,
    signOut,
    querySuffix: fromExtension ? "?source=extension" : "",
  };
}
