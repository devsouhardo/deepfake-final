"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { OnboardingStepShell } from "@/components/onboarding/step-shell";
import { Button } from "@/components/ui/button";
import { fetchAccount, type AccountResponse } from "@/lib/backend-api";
import { createClient } from "@/lib/supabase/client";

const EXTENSION_ID = process.env.NEXT_PUBLIC_EXTENSION_ID?.trim() ?? "";

export default function OnboardingDonePage() {
  const searchParams = useSearchParams();
  const fromExtension = searchParams.get("source") === "extension";
  const [account, setAccount] = useState<AccountResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      try {
        const acc = await fetchAccount();
        if (cancelled) {
          return;
        }
        setAccount(acc);
        if (acc.onboarding_status !== "ready") {
          window.setTimeout(poll, 2000);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Could not load account");
        }
      }
    };
    void poll();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!fromExtension || account?.onboarding_status !== "ready") {
      return;
    }
    void createClient().auth.getSession().then(({ data }) => {
      if (!data.session || !EXTENSION_ID || typeof chrome === "undefined") {
        return;
      }
      chrome.runtime?.sendMessage?.(EXTENSION_ID, {
        type: "SUPABASE_SESSION",
        session: {
          access_token: data.session.access_token,
          refresh_token: data.session.refresh_token,
          expires_at: data.session.expires_at ?? undefined,
        },
      });
    });
  }, [account, fromExtension]);

  const ready = account?.onboarding_status === "ready";

  return (
    <OnboardingStepShell
      active="done"
      title={ready ? "You are all set" : "Finishing setup…"}
      description={
        ready
          ? "Your account is active. Return to YouTube and click Check in the extension."
          : "Waiting for payment confirmation from Stripe."
      }
    >
      {error ? <p className="text-sm text-red-400">{error}</p> : null}
      {account ? (
        <dl className="mb-6 space-y-2 text-sm text-slate-300">
          <div className="flex justify-between">
            <dt className="text-slate-500">Status</dt>
            <dd>{account.onboarding_status}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-slate-500">Access</dt>
            <dd>{account.access_status}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-slate-500">Checks today</dt>
            <dd>
              {account.videos_checked_today} / {account.daily_limit}
            </dd>
          </div>
        </dl>
      ) : null}
      <Link
        href="/"
        className="inline-flex h-8 items-center justify-center rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground"
      >
        Back to home
      </Link>
    </OnboardingStepShell>
  );
}
