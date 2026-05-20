"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { BackendUnreachable } from "@/components/onboarding/backend-unreachable";
import { FormError } from "@/components/onboarding/form-error";
import { OnboardingStepShell } from "@/components/onboarding/step-shell";
import { StepLoading } from "@/components/onboarding/step-loading";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useOnboardingGuard } from "@/hooks/use-onboarding-guard";
import { fetchAccount, onboardingRedirectPath } from "@/lib/backend-api";
import { friendlyOtpError, isBackendUnreachableError } from "@/lib/onboarding-errors";
import { isPhoneVerificationEnabled } from "@/lib/phone-verification";
import { createClient } from "@/lib/supabase/client";

const RESEND_COOLDOWN_SEC = 30;

export default function OnboardingPhonePage() {
  const router = useRouter();
  const guard = useOnboardingGuard("phone");

  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [resendIn, setResendIn] = useState(0);

  useEffect(() => {
    if (!isPhoneVerificationEnabled()) {
      router.replace("/onboarding/billing");
    }
  }, [router]);

  useEffect(() => {
    if (resendIn <= 0) {
      return;
    }
    const t = window.setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => window.clearTimeout(t);
  }, [resendIn]);

  async function sendOtp(e?: React.FormEvent) {
    e?.preventDefault();
    setLoading(true);
    setError(null);
    const supabase = createClient();
    const { error: otpError } = await supabase.auth.signInWithOtp({ phone });
    setLoading(false);
    if (otpError) {
      setError(friendlyOtpError(otpError.message));
      return;
    }
    setSent(true);
    setResendIn(RESEND_COOLDOWN_SEC);
  }

  async function verifyOtp(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const supabase = createClient();
    const { error: verifyError } = await supabase.auth.verifyOtp({
      phone,
      token: otp,
      type: "sms",
    });
    setLoading(false);
    if (verifyError) {
      setError(friendlyOtpError(verifyError.message));
      return;
    }
    try {
      const account = await fetchAccount();
      router.push(onboardingRedirectPath(account));
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not continue";
      setError(isBackendUnreachableError(message) ? message : friendlyOtpError(message));
    }
  }

  if (guard.loading) {
    return (
      <OnboardingStepShell active="phone" title="Verify your phone">
        <StepLoading />
      </OnboardingStepShell>
    );
  }

  if (guard.error && isBackendUnreachableError(guard.error)) {
    return (
      <OnboardingStepShell active="phone" title="Verify your phone">
        <BackendUnreachable onRetry={() => window.location.reload()} />
      </OnboardingStepShell>
    );
  }

  return (
    <OnboardingStepShell
      active="phone"
      title="Verify your phone"
      description="We send a one-time code to confirm it is you. This helps prevent abuse of video checks."
    >
      {!sent ? (
        <form className="space-y-4" onSubmit={sendOtp}>
          <Input
            type="tel"
            placeholder="+1 555 123 4567"
            autoComplete="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            required
          />
          <p className="text-xs text-muted-foreground">
            Use international format, including country code (E.164).
          </p>
          {error ? <FormError message={error} /> : null}
          <Button type="submit" className="w-full" disabled={loading}>
            {loading ? "Sending…" : "Send code"}
          </Button>
        </form>
      ) : (
        <form className="space-y-4" onSubmit={verifyOtp}>
          <p className="text-sm text-muted-foreground">
            Code sent to <span className="font-medium text-foreground">{phone}</span>.{" "}
            <button
              type="button"
              className="text-primary hover:underline"
              onClick={() => {
                setSent(false);
                setOtp("");
                setError(null);
              }}
            >
              Change number
            </button>
          </p>
          <Input
            type="text"
            inputMode="numeric"
            placeholder="6-digit code"
            autoComplete="one-time-code"
            value={otp}
            onChange={(e) => setOtp(e.target.value)}
            required
          />
          {error ? <FormError message={error} /> : null}
          <Button type="submit" className="w-full" disabled={loading}>
            {loading ? "Verifying…" : "Verify"}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="w-full"
            disabled={loading || resendIn > 0}
            onClick={() => void sendOtp()}
          >
            {resendIn > 0 ? `Resend code in ${resendIn}s` : "Resend code"}
          </Button>
        </form>
      )}
    </OnboardingStepShell>
  );
}
