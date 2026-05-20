"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { BackendUnreachable } from "@/components/onboarding/backend-unreachable";
import { FormError } from "@/components/onboarding/form-error";
import { OnboardingStepShell } from "@/components/onboarding/step-shell";
import { StepLoading } from "@/components/onboarding/step-loading";
import { Button } from "@/components/ui/button";
import { useOnboardingGuard } from "@/hooks/use-onboarding-guard";
import { createCheckoutSession } from "@/lib/backend-api";
import { isBackendUnreachableError } from "@/lib/onboarding-errors";

export default function OnboardingBillingPage() {
  const searchParams = useSearchParams();
  const canceled = searchParams.get("canceled") === "true";
  const guard = useOnboardingGuard("billing");

  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const cancelMessage = canceled
    ? "Checkout was canceled. You can try again when you are ready."
    : null;
  const displayError = error ?? cancelMessage;

  async function startCheckout() {
    setLoading(true);
    setError(null);
    try {
      const url = await createCheckoutSession();
      window.location.href = url;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not start checkout";
      setError(message);
      setLoading(false);
    }
  }

  if (guard.loading) {
    return (
      <OnboardingStepShell active="billing" title="Start your free trial">
        <StepLoading />
      </OnboardingStepShell>
    );
  }

  if (guard.error && isBackendUnreachableError(guard.error)) {
    return (
      <OnboardingStepShell active="billing" title="Start your free trial">
        <BackendUnreachable onRetry={() => window.location.reload()} />
      </OnboardingStepShell>
    );
  }

  return (
    <OnboardingStepShell
      active="billing"
      title="Start your free trial"
      description="Add a payment method to unlock video checks. You are not charged until the trial ends."
    >
      <ul className="mb-6 list-inside list-disc space-y-2 text-sm text-muted-foreground">
        <li>Stripe opens in a secure checkout window.</li>
        <li>When you return here, we confirm your subscription automatically.</li>
        <li>Cancel anytime before the trial ends to avoid charges.</li>
      </ul>
      {displayError ? <FormError message={displayError} className="mb-4" /> : null}
      <Button type="button" className="w-full" disabled={loading} onClick={() => void startCheckout()}>
        {loading ? "Redirecting…" : "Continue to Stripe"}
      </Button>
    </OnboardingStepShell>
  );
}
