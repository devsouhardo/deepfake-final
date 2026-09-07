import { AGENT_BASE, BACKEND_BASE, USE_BACKEND_ORCHESTRATOR } from '../shared/config';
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
  coverage_status?: string | null;
  analysis_status?: string | null;
  confidence_score: number | null;
  started_at: string;
  ended_at: string | null;
  checked_from_second: number | null;
  checked_to_second: number | null;
  thumbnail_url?: string | null;
};

function requireBackendBase(): string {
  if (!USE_BACKEND_ORCHESTRATOR) {
    throw new Error(backendUnreachableMessage());
  }
  return BACKEND_BASE;
}

function authHeaders(accessToken: string): HeadersInit {
  return {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json'
  };
}

export function backendUnreachableMessage(): string {
  if (!USE_BACKEND_ORCHESTRATOR) {
    return (
      `Account APIs require the orchestrator backend (set VITE_BACKEND_BASE). ` +
      `Agent-only dev uses ${AGENT_BASE} for frame analysis only.`
    );
  }
  return (
    `Cannot reach backend at ${BACKEND_BASE}. ` +
    'Ensure the backend is running and VITE_BACKEND_BASE is correct.'
  );
}

export async function getAccount(accessToken: string): Promise<UserAccount> {
  let res: Response;
  try {
    res = await fetch(`${requireBackendBase()}/v1/me/account`, {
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

export async function connectCheckHistoryEvents(
  accessToken: string,
  onCheckUpdated: (item: UserCheckHistoryItem) => void,
  // Called once when the stream ends on its own — cleanly (the server bounds each
  // stream to CHECK_HISTORY_STREAM_SECONDS) or with an error. Not called when the
  // caller closes the stream itself. Callers must reconnect from here, otherwise
  // updates stop at the server's deadline.
  onClosed?: (err?: unknown) => void
): Promise<() => void> {
  const controller = new AbortController();
  let res: Response;
  try {
    res = await fetch(`${requireBackendBase()}/v1/me/checks/events`, {
      headers: {
        ...authHeaders(accessToken),
        Accept: 'text/event-stream'
      },
      cache: 'no-store',
      signal: controller.signal
    });
  } catch (err) {
    if (err instanceof TypeError) {
      throw new Error(backendUnreachableMessage());
    }
    throw err;
  }

  if (!res.ok || !res.body) {
    const text = await res.text();
    throw new Error(friendlyApiError(res.status, text || `Check history stream failed (${res.status})`));
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let closed = false;

  const pump = async () => {
    let endErr: unknown;
    try {
      while (!closed) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        buf += decoder.decode(value, { stream: true });
        const blocks = buf.split('\n\n');
        buf = blocks.pop() ?? '';
        for (const block of blocks) {
          if (!block.trim() || block.startsWith(':')) {
            continue;
          }
          const lines = block.split('\n');
          const eventType = lines
            .find((line) => line.startsWith('event:'))
            ?.slice('event:'.length)
            .trim();
          const data = lines
            .find((line) => line.startsWith('data:'))
            ?.slice('data:'.length)
            .trim();
          if (eventType === 'check_updated' && data) {
            onCheckUpdated(JSON.parse(data) as UserCheckHistoryItem);
          }
        }
      }
    } catch (err) {
      if (!closed && !(err instanceof DOMException && err.name === 'AbortError')) {
        endErr = err;
      }
    } finally {
      reader.cancel().catch(() => {});
    }
    if (!closed) {
      onClosed?.(endErr);
    }
  };

  void pump();

  return () => {
    closed = true;
    controller.abort();
  };
}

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
    res = await fetch(`${requireBackendBase()}/v1/me/checks?${params}`, {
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

export type BillingPeriod = 'monthly' | 'yearly' | 'testing';

export async function createCheckoutSession(
  accessToken: string,
  period: BillingPeriod = 'monthly'
): Promise<string> {
  let res: Response;
  try {
    res = await fetch(
      `${requireBackendBase()}/v1/billing/checkout-session?period=${period}`,
      {
        method: 'POST',
        headers: authHeaders(accessToken)
      }
    );
  } catch (err) {
    if (err instanceof TypeError) {
      throw new Error(backendUnreachableMessage());
    }
    throw err;
  }
  if (!res.ok) {
    const text = await res.text();
    throw new Error(friendlyApiError(res.status, text || `Checkout session failed (${res.status})`));
  }
  const body = (await res.json()) as { url: string };
  return body.url;
}

export async function createPortalSession(accessToken: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`${requireBackendBase()}/v1/billing/portal-session`, {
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
    throw new Error(friendlyApiError(res.status, text || `Portal session failed (${res.status})`));
  }
  const body = (await res.json()) as { url: string };
  return body.url;
}
