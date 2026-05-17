"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { isPhoneVerificationEnabled } from "@/lib/phone-verification";
import { OnboardingStepShell } from "@/components/onboarding/step-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fetchAccount, onboardingRedirectPath } from "@/lib/backend-api";
import { createClient } from "@/lib/supabase/client";

export default function OnboardingPhonePage() {
  const router = useRouter();

  useEffect(() => {
    if (!isPhoneVerificationEnabled()) {
      router.replace("/onboarding/billing");
    }
  }, [router]);

  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function sendOtp(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const supabase = createClient();
    const { error: otpError } = await supabase.auth.signInWithOtp({ phone });
    setLoading(false);
    if (otpError) {
      setError(otpError.message);
      return;
    }
    setSent(true);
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
      setError(verifyError.message);
      return;
    }
    const account = await fetchAccount();
    router.push(onboardingRedirectPath(account));
  }

  return (
    <OnboardingStepShell
      active="phone"
      title="Verify your phone"
      description="We use your phone number to secure your account before video checks."
    >
      {!sent ? (
        <form className="space-y-4" onSubmit={sendOtp}>
          <Input
            type="tel"
            placeholder="+1 555 000 0000"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            required
          />
          {error ? <p className="text-sm text-red-400">{error}</p> : null}
          <Button type="submit" disabled={loading}>
            Send code
          </Button>
        </form>
      ) : (
        <form className="space-y-4" onSubmit={verifyOtp}>
          <Input
            type="text"
            inputMode="numeric"
            placeholder="6-digit code"
            value={otp}
            onChange={(e) => setOtp(e.target.value)}
            required
          />
          {error ? <p className="text-sm text-red-400">{error}</p> : null}
          <Button type="submit" disabled={loading}>
            Verify
          </Button>
        </form>
      )}
    </OnboardingStepShell>
  );
}
