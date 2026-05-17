"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { OnboardingStepShell } from "@/components/onboarding/step-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fetchAccount, onboardingRedirectPath } from "@/lib/backend-api";
import { isPhoneVerificationEnabled } from "@/lib/phone-verification";
import { createClient } from "@/lib/supabase/client";

const EXTENSION_ID = process.env.NEXT_PUBLIC_EXTENSION_ID?.trim() ?? "";

function postSessionToExtension(session: {
  access_token: string;
  refresh_token: string;
  expires_at?: number;
}) {
  if (!EXTENSION_ID || typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
    return;
  }
  chrome.runtime.sendMessage(EXTENSION_ID, {
    type: "SUPABASE_SESSION",
    session,
  });
}

export default function OnboardingAuthPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const fromExtension = searchParams.get("source") === "extension";

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const supabase = createClient();
    void supabase.auth.getSession().then(async ({ data }) => {
      if (!data.session) {
        return;
      }
      if (fromExtension) {
        postSessionToExtension({
          access_token: data.session.access_token,
          refresh_token: data.session.refresh_token,
          expires_at: data.session.expires_at ?? undefined,
        });
      }
      try {
        const account = await fetchAccount();
        router.replace(onboardingRedirectPath(account));
      } catch {
        router.replace(
          isPhoneVerificationEnabled() ? "/onboarding/phone" : "/onboarding/billing"
        );
      }
    });
  }, [fromExtension, router]);

  async function afterAuth() {
    const supabase = createClient();
    const { data } = await supabase.auth.getSession();
    if (data.session && fromExtension) {
      postSessionToExtension({
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
        expires_at: data.session.expires_at ?? undefined,
      });
    }
    const account = await fetchAccount();
    router.push(onboardingRedirectPath(account));
  }

  async function signUp(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const supabase = createClient();
    const { error: signError } = await supabase.auth.signUp({ email, password });
    setLoading(false);
    if (signError) {
      setError(signError.message);
      return;
    }
    await afterAuth();
  }

  async function signIn(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const supabase = createClient();
    const { error: signError } = await supabase.auth.signInWithPassword({ email, password });
    setLoading(false);
    if (signError) {
      setError(signError.message);
      return;
    }
    await afterAuth();
  }

  async function signInWithGoogle() {
    setLoading(true);
    setError(null);
    const supabase = createClient();
    const redirectTo = `${window.location.origin}/onboarding${fromExtension ? "?source=extension" : ""}`;
    const { error: oauthError } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo },
    });
    setLoading(false);
    if (oauthError) {
      setError(oauthError.message);
    }
  }

  return (
    <OnboardingStepShell
      active="auth"
      title="Create your account"
      description="Sign in to verify videos and sync your session with the browser extension."
    >
      <form className="space-y-4" onSubmit={signIn}>
        <Input
          type="email"
          placeholder="Email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
        <Input
          type="password"
          placeholder="Password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        {error ? <p className="text-sm text-red-400">{error}</p> : null}
        <div className="flex flex-col gap-2">
          <Button type="submit" disabled={loading}>
            Sign in
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={loading}
            onClick={() => {
              void (async () => {
                setLoading(true);
                setError(null);
                const supabase = createClient();
                const { error: signError } = await supabase.auth.signUp({ email, password });
                setLoading(false);
                if (signError) {
                  setError(signError.message);
                  return;
                }
                await afterAuth();
              })();
            }}
          >
            Create account
          </Button>
          <Button type="button" variant="secondary" disabled={loading} onClick={() => void signInWithGoogle()}>
            Continue with Google
          </Button>
        </div>
      </form>
    </OnboardingStepShell>
  );
}
