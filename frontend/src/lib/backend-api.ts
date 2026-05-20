import { createClient } from "@/lib/supabase/client";
import { isPhoneVerificationEnabledForAccount } from "@/lib/phone-verification";

const backendBase =
  process.env.NEXT_PUBLIC_BACKEND_BASE ?? "http://127.0.0.1:8003";

export type UserAccount = {
  user_id: string;
  email?: string | null;
  phone_number?: string | null;
  phone_verified_at?: string | null;
  phone_verification_required?: boolean;
  onboarding_status: string;
  payment_status: string;
  access_status: string;
  trial_ends_at?: string | null;
  videos_checked_today: number;
  daily_limit: number;
  usage_date?: string | null;
};

export type AccountResponse = UserAccount;

export type GateErrorDetail = {
  code?: string;
  message?: string;
};

async function authHeaders(accessToken?: string): Promise<HeadersInit> {
  let token = accessToken;
  if (!token) {
    const supabase = createClient();
    const { data } = await supabase.auth.getSession();
    token = data.session?.access_token;
  }
  if (!token) {
    throw new Error("Not signed in");
  }
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
}

export async function getAccount(accessToken: string): Promise<UserAccount> {
  let res: Response;
  try {
    res = await fetch(`${backendBase}/v1/me/account`, {
      headers: await authHeaders(accessToken),
      cache: "no-store",
    });
  } catch (err) {
    if (err instanceof TypeError && err.message === "Failed to fetch") {
      throw new Error(backendUnreachableMessage());
    }
    throw err;
  }
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `Account fetch failed (${res.status})`);
  }
  return res.json() as Promise<UserAccount>;
}

export async function fetchAccount(): Promise<UserAccount> {
  return getAccount("");
}

export function onboardingPathForAccount(account: UserAccount): string {
  const phoneRequired = isPhoneVerificationEnabledForAccount(account);
  if (
    phoneRequired &&
    (!account.phone_verified_at || account.onboarding_status === "phone_required")
  ) {
    return "/onboarding/phone";
  }
  if (account.onboarding_status === "card_required") {
    return "/onboarding/billing";
  }
  if (account.onboarding_status === "ready") {
    return "/onboarding/done";
  }
  return "/onboarding";
}

export function onboardingRedirectPath(account: UserAccount): string {
  return onboardingPathForAccount(account);
}

export function backendUnreachableMessage(): string {
  return (
    `Cannot reach backend at ${backendBase} — is it running on port 8003? ` +
    "Open the app at http://localhost:3000 (not the LAN Network URL) unless you added that origin to CORS_ALLOW_ORIGINS."
  );
}

export async function createCheckoutSession(accessToken?: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`${backendBase}/v1/billing/checkout-session`, {
      method: "POST",
      headers: await authHeaders(accessToken),
    });
  } catch (err) {
    if (err instanceof TypeError && err.message === "Failed to fetch") {
      throw new Error(backendUnreachableMessage());
    }
    throw err;
  }
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `Checkout session failed (${res.status})`);
  }
  const body = (await res.json()) as { url: string };
  return body.url;
}

export async function createPortalSession(accessToken?: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`${backendBase}/v1/billing/portal-session`, {
      method: "POST",
      headers: await authHeaders(accessToken),
    });
  } catch (err) {
    if (err instanceof TypeError && err.message === "Failed to fetch") {
      throw new Error(backendUnreachableMessage());
    }
    throw err;
  }
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `Portal session failed (${res.status})`);
  }
  const body = (await res.json()) as { url: string };
  return body.url;
}
