"use client";

import { useState } from "react";
import { OnboardingStepShell } from "@/components/onboarding/step-shell";
import { Button } from "@/components/ui/button";
import { createCheckoutSession } from "@/lib/backend-api";

export default function OnboardingBillingPage() {
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function startCheckout() {
    setLoading(true);
    setError(null);
    try {
      const url = await createCheckoutSession();
      window.location.href = url;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start checkout");
      setLoading(false);
    }
  }

  return (
    <OnboardingStepShell
      active="billing"
      title="Start your free trial"
      description="Add a payment method to begin checking videos. You will not be charged until the trial ends."
    >
      <p className="mb-4 text-sm text-slate-400">
        Stripe Checkout opens in a new step. When you return, your account will be ready for
        extension checks.
      </p>
      {error ? <p className="mb-4 text-sm text-red-400">{error}</p> : null}
      <Button type="button" disabled={loading} onClick={() => void startCheckout()}>
        {loading ? "Redirecting…" : "Continue to Stripe"}
      </Button>
    </OnboardingStepShell>
  );
}
