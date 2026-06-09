import type { SupabaseSessionPayload } from '../../shared/types';

type RefreshResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  token_type?: string;
  user?: {
    id?: string;
    email?: string;
    phone?: string;
  };
};

export async function refreshSupabaseSession(
  supabaseUrl: string,
  anonKey: string,
  refreshToken: string
): Promise<SupabaseSessionPayload | null> {
  const res = await fetch(`${supabaseUrl.replace(/\/$/, '')}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: anonKey,
      Authorization: `Bearer ${anonKey}`
    },
    body: JSON.stringify({ refresh_token: refreshToken })
  });

  if (!res.ok) {
    return null;
  }

  const data = (await res.json()) as RefreshResponse;
  if (!data.access_token) {
    return null;
  }

  const expiresIn = data.expires_in ?? 3600;
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token ?? refreshToken,
    expires_at: Math.floor(Date.now() / 1000) + expiresIn,
    expires_in: expiresIn,
    token_type: data.token_type,
    user: data.user
      ? {
          id: data.user.id,
          email: data.user.email,
          phone: data.user.phone
        }
      : undefined
  };
}
