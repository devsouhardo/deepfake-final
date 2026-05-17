"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { BackendUnreachable } from "@/components/onboarding/backend-unreachable";
import { FormError } from "@/components/onboarding/form-error";
import { OnboardingStepShell } from "@/components/onboarding/step-shell";
import { StepLoading } from "@/components/onboarding/step-loading";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useOnboardingGuard } from "@/hooks/use-onboarding-guard";
import { onboardingRedirectPath } from "@/lib/backend-api";
import { postSessionToExtension } from "@/lib/extension-handoff";
import { friendlyAuthError } from "@/lib/onboarding-errors";
import { createClient } from "@/lib/supabase/client";

type AuthMode = "signin" | "signup";

export default function OnboardingAuthPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const fromExtension = searchParams.get("source") === "extension";
  const guard = useOnboardingGuard("auth");

  const [mode, setMode] = useState<AuthMode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [sessionChecked, setSessionChecked] = useState(false);

  useEffect(() => {
    const supabase = createClient();
    void supabase.auth.getSession().then(async ({ data }) => {
      setSessionChecked(true);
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
      if (guard.account) {
        router.replace(onboardingRedirectPath(guard.account));
      }
    });
  }, [fromExtension, guard.account, router]);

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
    const { fetchAccount } = await import("@/lib/backend-api");
    const account = await fetchAccount();
    router.push(onboardingRedirectPath(account));
  }

  async function submitPasswordAuth(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    const supabase = createClient();
    const { error: authError } =
      mode === "signin"
        ? await supabase.auth.signInWithPassword({ email, password })
        : await supabase.auth.signUp({ email, password });
    setSubmitting(false);
    if (authError) {
      setError(friendlyAuthError(authError.message));
      return;
    }
    try {
      await afterAuth();
    } catch (err) {
      setError(err instanceof Error ? friendlyAuthError(err.message) : "Could not continue");
    }
  }

  async function signInWithGoogle() {
    setSubmitting(true);
    setError(null);
    const supabase = createClient();
    const redirectTo = `${window.location.origin}/onboarding${fromExtension ? "?source=extension" : ""}`;
    const { error: oauthError } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo },
    });
    setSubmitting(false);
    if (oauthError) {
      setError(friendlyAuthError(oauthError.message));
    }
  }

  if (!sessionChecked || guard.loading) {
    return (
      <OnboardingStepShell active="auth" title="Account" meta="About 2 minutes">
        <StepLoading />
      </OnboardingStepShell>
    );
  }

  if (guard.error) {
    return (
      <OnboardingStepShell
        active="auth"
        title="Account"
        meta="About 2 minutes"
        description="Sign in to verify videos and sync with the browser extension."
      >
        <BackendUnreachable onRetry={() => window.location.reload()} />
      </OnboardingStepShell>
    );
  }

  return (
    <OnboardingStepShell
      active="auth"
      title={mode === "signin" ? "Sign in" : "Create your account"}
      meta="About 2 minutes"
      description={
        fromExtension
          ? "Finish setup so the extension can check videos on YouTube."
          : "Sign in to save checks and use the browser extension."
      }
    >
      <p className="mb-4 text-sm text-muted-foreground">
        New here?{" "}
        <Link href="/" className="text-primary hover:underline">
          Try a free scan on the homepage
        </Link>
        .
      </p>

      <div className="mb-4 flex rounded-lg border border-border p-1">
        <button
          type="button"
          className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
            mode === "signin" ? "bg-primary text-primary-foreground" : "text-muted-foreground"
          }`}
          onClick={() => setMode("signin")}
        >
          Sign in
        </button>
        <button
          type="button"
          className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
            mode === "signup" ? "bg-primary text-primary-foreground" : "text-muted-foreground"
          }`}
          onClick={() => setMode("signup")}
        >
          Create account
        </button>
      </div>

      <form className="space-y-4" onSubmit={submitPasswordAuth}>
        <Input
          type="email"
          placeholder="Email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
        <Input
          type="password"
          placeholder="Password"
          autoComplete={mode === "signin" ? "current-password" : "new-password"}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          minLength={6}
        />
        {error ? <FormError message={error} /> : null}
        <Button type="submit" className="w-full" disabled={submitting}>
          {submitting ? "Please wait…" : mode === "signin" ? "Sign in" : "Create account"}
        </Button>
        <Button
          type="button"
          variant="secondary"
          className="w-full"
          disabled={submitting}
          onClick={() => void signInWithGoogle()}
        >
          Continue with Google
        </Button>
      </form>
    </OnboardingStepShell>
  );
}
