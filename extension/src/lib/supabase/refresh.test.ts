import { afterEach, describe, expect, it, vi } from 'vitest';
import { refreshSupabaseSession } from './refresh';

function mockJson(status: number, body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: status < 400, json: async () => body }) as unknown as Response)
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('refreshSupabaseSession', () => {
  it('maps a rotated session and trusts the response expires_at', async () => {
    mockJson(200, {
      access_token: 'new-access',
      refresh_token: 'rotated',
      expires_in: 100,
      expires_at: 4102444800,
      token_type: 'bearer',
      user: { id: 'u1', email: 'a@b.c', phone: null }
    });
    const out = await refreshSupabaseSession('https://p.supabase.co/', 'anon', 'old');
    expect(out).toEqual({
      access_token: 'new-access',
      refresh_token: 'rotated',
      expires_in: 100,
      expires_at: 4102444800,
      token_type: 'bearer',
      user: { id: 'u1', email: 'a@b.c', phone: undefined }
    });
  });

  it('keeps the old refresh token and derives expires_at when both are omitted', async () => {
    mockJson(200, { access_token: 'new-access' });
    const before = Math.floor(Date.now() / 1000);
    const out = await refreshSupabaseSession('https://p.supabase.co', 'anon', 'old');
    expect(out?.refresh_token).toBe('old');
    expect(out?.expires_in).toBe(3600);
    expect(out?.expires_at).toBeGreaterThanOrEqual(before + 3600);
  });

  it('returns null on a failed refresh or a response with no access token', async () => {
    mockJson(400, { error: 'invalid_grant' });
    expect(await refreshSupabaseSession('https://p.supabase.co', 'anon', 'old')).toBeNull();
    mockJson(200, {});
    expect(await refreshSupabaseSession('https://p.supabase.co', 'anon', 'old')).toBeNull();
  });
});
