"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { BackendUnreachable } from "@/components/onboarding/backend-unreachable";
import { FormError } from "@/components/onboarding/form-error";
import { StepLoading } from "@/components/onboarding/step-loading";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  createCheckoutSession,
  createPortalSession,
  fetchAccount,
  type UserAccount,
} from "@/lib/backend-api";
import {
  isAccountBlocked,
  labelAccessStatus,
  labelOnboardingStatus,
  labelPaymentStatus,
} from "@/lib/onboarding-labels";
import { isBackendUnreachableError } from "@/lib/onboarding-errors";
import { cn } from "@/lib/utils";
import { createClient } from "@/lib/supabase/client";

type BillingAction = "checkout" | "portal" | "portal_or_checkout";

function billingActionFor(account: UserAccount): BillingAction {
  if (account.onboarding_status === "card_required") {
    return "checkout";
  }
  if (isAccountBlocked(account)) {
    return "portal_or_checkout";
  }
  if (
    account.access_status === "trial" ||
    account.access_status === "paid" ||
    account.payment_status === "trialing" ||
    account.payment_status === "active"
  ) {
    return "portal";
  }
  return "portal_or_checkout";
}

function primaryCtaLabel(action: BillingAction, blocked: boolean): string {
  if (action === "checkout") {
    return "Start subscription";
  }
  if (blocked) {
    return "Fix billing";
  }
  return "Manage subscription";
}

function formatTrialEnd(iso: string | null | undefined): string | null {
  if (!iso) {
    return null;
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toLocaleDateString(undefined, { dateStyle: "medium" });
}

export default function AccountPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const updated = searchParams.get("updated") === "1";

  const [loading, setLoading] = useState(true);
  const [account, setAccount] = useState<UserAccount | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState(false);

  const loadAccount = useCallback(async () => {
    setError(null);
    try {
      const acc = await fetchAccount();
      setAccount(acc);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load account");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function init() {
      const supabase = createClient();
      const { data } = await supabase.auth.getSession();
      if (!data.session) {
        router.replace("/onboarding?next=/account");
        return;
      }
      await loadAccount();
      if (!cancelled) {
        setLoading(false);
      }
    }

    void init();
    return () => {
      cancelled = true;
    };
  }, [loadAccount, router]);

  async function handleBillingAction() {
    if (!account) {
      return;
    }
    const action = billingActionFor(account);
    setActionLoading(true);
    setError(null);

    try {
      if (action === "checkout") {
        const url = await createCheckoutSession();
        window.location.href = url;
        return;
      }
      if (action === "portal") {
        const url = await createPortalSession();
        window.location.href = url;
        return;
      }
      try {
        const url = await createPortalSession();
        window.location.href = url;
      } catch (portalErr) {
        const message = portalErr instanceof Error ? portalErr.message : "";
        if (message.includes("Stripe customer") || message.includes("checkout first")) {
          const url = await createCheckoutSession();
          window.location.href = url;
          return;
        }
        throw portalErr;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open billing");
      setActionLoading(false);
    }
  }

  if (loading) {
    return (
      <div className="mx-auto flex min-h-[70vh] w-full max-w-lg flex-col justify-center px-4 py-12">
        <div className="rounded-xl border border-border bg-card p-6 shadow-lg ring-1 ring-border/50">
          <h1 className="text-xl font-semibold text-card-foreground">Account</h1>
          <div className="mt-6">
            <StepLoading />
          </div>
        </div>
      </div>
    );
  }

  if (error && isBackendUnreachableError(error)) {
    return (
      <div className="mx-auto flex min-h-[70vh] w-full max-w-lg flex-col justify-center px-4 py-12">
        <div className="rounded-xl border border-border bg-card p-6 shadow-lg ring-1 ring-border/50">
          <h1 className="text-xl font-semibold text-card-foreground">Account</h1>
          <div className="mt-6">
            <BackendUnreachable onRetry={() => void loadAccount()} />
          </div>
        </div>
      </div>
    );
  }

  const blocked = account ? isAccountBlocked(account) : false;
  const action = account ? billingActionFor(account) : "checkout";
  const trialEnd = formatTrialEnd(account?.trial_ends_at);

  return (
    <div className="mx-auto flex min-h-[70vh] w-full max-w-lg flex-col justify-center px-4 py-12">
      <div className="rounded-xl border border-border bg-card p-6 shadow-lg ring-1 ring-border/50">
        <h1 className="text-xl font-semibold text-card-foreground">Account</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Billing status, daily usage, and subscription management.
        </p>

        {updated ? (
          <p className="mt-4 rounded-lg border border-verdict-real/30 bg-verdict-real/10 px-3 py-2 text-sm text-verdict-real">
            Billing details updated. Changes may take a moment to appear.
          </p>
        ) : null}

        {blocked ? (
          <div className="mt-4 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-foreground">
            Your account needs attention before video checks can run.
          </div>
        ) : null}

        {error && !isBackendUnreachableError(error) ? (
          <FormError message={error} className="mt-4" />
        ) : null}

        {account ? (
          <dl className="mt-6 space-y-3 border-t border-border pt-4 text-sm">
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
            {trialEnd ? (
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">Trial ends</dt>
                <dd className="text-right">{trialEnd}</dd>
              </div>
            ) : null}
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Checks today</dt>
              <dd className="text-right">
                {account.videos_checked_today} / {account.daily_limit}
              </dd>
            </div>
          </dl>
        ) : null}

        <div className="mt-6 flex flex-col gap-2">
          <Button
            type="button"
            className="w-full"
            disabled={actionLoading || !account}
            onClick={() => void handleBillingAction()}
          >
            {actionLoading ? "Redirecting…" : primaryCtaLabel(action, blocked)}
          </Button>
          {account?.onboarding_status !== "ready" ? (
            <Link
              href="/onboarding"
              className={cn(buttonVariants({ variant: "outline" }), "w-full")}
            >
              Continue setup
            </Link>
          ) : null}
          <Link
            href="/"
            className={cn(buttonVariants({ variant: "ghost" }), "w-full")}
          >
            Back to home
          </Link>
        </div>
      </div>
    </div>
  );
}
