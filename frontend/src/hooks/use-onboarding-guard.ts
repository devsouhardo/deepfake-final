"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  fetchAccount,
  onboardingPathForAccount,
  type UserAccount,
} from "@/lib/backend-api";
import { isBackendUnreachableError } from "@/lib/onboarding-errors";
import type { OnboardingStepId } from "@/components/onboarding/onboarding-steps";
import { createClient } from "@/lib/supabase/client";

type GuardState = {
  loading: boolean;
  hasSession: boolean;
  account: UserAccount | null;
  error: string | null;
};

export function useOnboardingGuard(
  step: OnboardingStepId,
  options?: { allowWaitingOnDone?: boolean }
): GuardState {
  const router = useRouter();
  const pathname = usePathname();
  const [state, setState] = useState<GuardState>({
    loading: true,
    hasSession: false,
    account: null,
    error: null,
  });

  useEffect(() => {
    let cancelled = false;

    async function run() {
      const supabase = createClient();
      const { data: sessionData } = await supabase.auth.getSession();
      const session = sessionData.session;

      if (!session) {
        if (step !== "auth") {
          router.replace("/onboarding");
          return;
        }
        if (!cancelled) {
          setState({ loading: false, hasSession: false, account: null, error: null });
        }
        return;
      }

      try {
        const account = await fetchAccount();
        if (cancelled) {
          return;
        }

        const targetPath = onboardingPathForAccount(account);
        const onDoneWaiting =
          step === "done" &&
          options?.allowWaitingOnDone &&
          pathname === "/onboarding/done" &&
          account.onboarding_status !== "ready";

        if (pathname !== targetPath && !onDoneWaiting) {
          if (step === "auth" && targetPath === "/onboarding") {
            setState({ loading: false, hasSession: true, account, error: null });
            return;
          }
          router.replace(targetPath);
          return;
        }

        setState({ loading: false, hasSession: true, account, error: null });
      } catch (err) {
        if (cancelled) {
          return;
        }
        const message = err instanceof Error ? err.message : "Could not load account";
        if (step === "auth" && !isBackendUnreachableError(message)) {
          const fallback =
            process.env.NEXT_PUBLIC_PHONE_VERIFICATION_REQUIRED === "true"
              ? "/onboarding/phone"
              : "/onboarding/billing";
          router.replace(fallback);
          return;
        }
        setState({
          loading: false,
          hasSession: true,
          account: null,
          error: message,
        });
      }
    }

    void run();
    return () => {
      cancelled = true;
    };
  }, [step, pathname, router, options?.allowWaitingOnDone]);

  return state;
}
