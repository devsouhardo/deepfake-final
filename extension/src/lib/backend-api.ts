import { friendlyApiError } from './onboarding-errors';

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

export type UserCheckHistoryItem = {
  id: number;
  video_uuid: string;
  url: string | null;
  platform_name: string | null;
  channel_id: string | null;
  result_shown: string | null;
  session_status: string;
  final_status: string | null;
  confidence_score: number | null;
  started_at: string;
  ended_at: string | null;
  checked_from_second: number | null;
  checked_to_second: number | null;
  thumbnail_url?: string | null;
};

const backendBase = (import.meta.env.VITE_BACKEND_BASE ?? 'http://127.0.0.1:8003').trim();

function authHeaders(accessToken: string): HeadersInit {
  return {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json'
  };
}

export function backendUnreachableMessage(): string {
  return (
    `Cannot reach backend at ${backendBase}. ` +
    'Ensure the backend is running and VITE_BACKEND_BASE is correct.'
  );
}

export async function getAccount(accessToken: string): Promise<UserAccount> {
  let res: Response;
  try {
    res = await fetch(`${backendBase}/v1/me/account`, {
      headers: authHeaders(accessToken),
      cache: 'no-store'
    });
  } catch (err) {
    if (err instanceof TypeError) {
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

export type UserCheckHistoryResponse = {
  checks: UserCheckHistoryItem[];
  total: number;
  limit: number;
  offset: number;
};

export async function getUserCheckHistoryAll(
  accessToken: string,
  refresh = false
): Promise<UserCheckHistoryResponse> {
  let res: Response;
  try {
    const params = new URLSearchParams({ all: 'true' });
    if (refresh) {
      params.set('refresh', 'true');
    }
    res = await fetch(`${backendBase}/v1/me/checks?${params}`, {
      headers: authHeaders(accessToken),
      cache: 'no-store'
    });
  } catch (err) {
    if (err instanceof TypeError) {
      throw new Error(backendUnreachableMessage());
    }
    throw err;
  }
  if (!res.ok) {
    const text = await res.text();
    throw new Error(friendlyApiError(res.status, text || `Check history fetch failed (${res.status})`));
  }
  return res.json() as Promise<UserCheckHistoryResponse>;
}

export async function getUserCheckHistory(
  accessToken: string,
  limit = 10,
  offset = 0
): Promise<UserCheckHistoryResponse> {
  let res: Response;
  try {
    const params = new URLSearchParams({
      limit: String(limit),
      offset: String(offset)
    });
    res = await fetch(`${backendBase}/v1/me/checks?${params}`, {
      headers: authHeaders(accessToken),
      cache: 'no-store'
    });
  } catch (err) {
    if (err instanceof TypeError) {
      throw new Error(backendUnreachableMessage());
    }
    throw err;
  }
  if (!res.ok) {
    const text = await res.text();
    throw new Error(friendlyApiError(res.status, text || `Check history fetch failed (${res.status})`));
  }
  return res.json() as Promise<UserCheckHistoryResponse>;
}

export async function createCheckoutSession(accessToken: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`${backendBase}/v1/billing/checkout-session`, {
      method: 'POST',
      headers: authHeaders(accessToken)
    });
  } catch (err) {
    if (err instanceof TypeError) {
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

export async function createPortalSession(accessToken: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`${backendBase}/v1/billing/portal-session`, {
      method: 'POST',
      headers: authHeaders(accessToken)
    });
  } catch (err) {
    if (err instanceof TypeError) {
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
