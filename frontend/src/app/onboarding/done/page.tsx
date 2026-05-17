"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { BackendUnreachable } from "@/components/onboarding/backend-unreachable";
import { FormError } from "@/components/onboarding/form-error";
import { OnboardingStepShell } from "@/components/onboarding/step-shell";
import { StepLoading } from "@/components/onboarding/step-loading";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useOnboardingGuard } from "@/hooks/use-onboarding-guard";
import { fetchAccount, type AccountResponse } from "@/lib/backend-api";
import { postSessionToExtension } from "@/lib/extension-handoff";
import {
  isAccountBlocked,
  labelAccessStatus,
  labelOnboardingStatus,
  labelPaymentStatus,
} from "@/lib/onboarding-labels";
import { isBackendUnreachableError } from "@/lib/onboarding-errors";
import { createClient } from "@/lib/supabase/client";

const POLL_MS = 2000;
const POLL_TIMEOUT_MS = 60_000;

export default function OnboardingDonePage() {
  const searchParams = useSearchParams();
  const fromExtension = searchParams.get("source") === "extension";
  const guard = useOnboardingGuard("done", { allowWaitingOnDone: true });

  const [polledAccount, setPolledAccount] = useState<AccountResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [pollKey, setPollKey] = useState(0);

  const account = polledAccount ?? guard.account;

  const refresh = useCallback(async () => {
    setError(null);
    setTimedOut(false);
    try {
      const acc = await fetchAccount();
      setPolledAccount(acc);
      return acc;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load account");
      return null;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const started = Date.now();

    const poll = async () => {
      const acc = await refresh();
      if (cancelled || !acc) {
        return;
      }
      if (acc.onboarding_status === "ready") {
        return;
      }
      if (Date.now() - started >= POLL_TIMEOUT_MS) {
        setTimedOut(true);
        return;
      }
      window.setTimeout(poll, POLL_MS);
    };

    void poll();
    return () => {
      cancelled = true;
    };
  }, [refresh, pollKey]);

  const ready = account?.onboarding_status === "ready";
  const blocked = account ? isAccountBlocked(account) : false;

  useEffect(() => {
    if (!fromExtension || !ready) {
      return;
    }
    void createClient().auth.getSession().then(({ data }) => {
      if (!data.session) {
        return;
      }
      postSessionToExtension({
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
        expires_at: data.session.expires_at ?? undefined,
      });
    });
  }, [fromExtension, ready]);

  if (guard.loading && !account) {
    return (
      <OnboardingStepShell active="done" title="Finishing setup…">
        <StepLoading />
      </OnboardingStepShell>
    );
  }

  if (error && isBackendUnreachableError(error)) {
    return (
      <OnboardingStepShell active="done" title="Finishing setup…">
        <BackendUnreachable onRetry={() => void refresh()} />
      </OnboardingStepShell>
    );
  }

  return (
    <OnboardingStepShell
      active="done"
      title={ready ? "You are all set" : "Finishing setup…"}
      description={
        ready
          ? fromExtension
            ? "Return to YouTube and tap Check in the extension."
            : "Your account is active. Install the extension to check videos on YouTube."
          : "Confirming your subscription. This usually takes a few seconds."
      }
    >
      {ready ? (
        <p className="mb-6 text-sm text-verdict-real">
          Your trial is active. You can start checking videos.
        </p>
      ) : null}

      {blocked ? (
        <div className="mb-4 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm">
          <p className="text-foreground">Your account needs attention before checks can run.</p>
          <Link href="/account" className="mt-2 inline-block text-primary hover:underline">
            Manage subscription
          </Link>
        </div>
      ) : null}

      {error && !isBackendUnreachableError(error) ? <FormError message={error} className="mb-4" /> : null}

      {timedOut && !ready ? (
        <div className="mb-4 rounded-lg border border-border bg-muted/50 p-4 text-sm text-muted-foreground">
          <p>Payment confirmation is taking longer than expected.</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-3"
            onClick={() => {
              setPollKey((k) => k + 1);
              void refresh();
            }}
          >
            Refresh status
          </Button>
        </div>
      ) : null}

      {!ready && !timedOut ? (
        <p className="mb-4 text-sm text-muted-foreground" aria-live="polite">
          Waiting for payment confirmation…
        </p>
      ) : null}

      {account ? (
        <details
          className="mb-6 text-sm"
          open={detailsOpen}
          onToggle={(e) => setDetailsOpen((e.target as HTMLDetailsElement).open)}
        >
          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
            Account details
          </summary>
          <dl className="mt-3 space-y-2 border-t border-border pt-3 text-foreground">
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Setup</dt>
              <dd className="text-right">{labelOnboardingStatus(account.onboarding_status)}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Access</dt>
              <dd className="text-right">{labelAccessStatus(account.access_status)}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Billing</dt>
              <dd className="text-right">{labelPaymentStatus(account.payment_status)}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Checks today</dt>
              <dd className="text-right">
                {account.videos_checked_today} / {account.daily_limit}
              </dd>
            </div>
          </dl>
        </details>
      ) : null}

      <div className="flex flex-col gap-2 sm:flex-row">
        {fromExtension && ready ? (
          <a
            href="https://www.youtube.com"
            target="_blank"
            rel="noopener noreferrer"
            className={cn(buttonVariants(), "w-full sm:flex-1")}
          >
            Open YouTube
          </a>
        ) : null}
        <Link
          href="/"
          className={cn(
            buttonVariants({ variant: fromExtension && ready ? "outline" : "default" }),
            "w-full sm:flex-1"
          )}
        >
          Back to home
        </Link>
      </div>
    </OnboardingStepShell>
  );
}
