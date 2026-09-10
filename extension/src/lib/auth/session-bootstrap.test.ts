import { afterEach, describe, expect, it, vi } from 'vitest';
import { SUPABASE_SESSION_STORAGE_KEY } from '../../shared/storage-keys';

const { createClientMock } = vi.hoisted(() => ({ createClientMock: vi.fn() }));

vi.mock('../supabase/client', () => ({ createClient: createClientMock }));

describe('panel session bootstrap', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('applies the worker session snapshot to the panel client', async () => {
    const setSession = vi.fn().mockResolvedValue({
      data: { session: { access_token: 'panel-access-token' } },
      error: null
    });
    createClientMock.mockReturnValue({ auth: { setSession, signOut: vi.fn() } });
    const snapshot = {
      access_token: 'worker-access-token',
      refresh_token: 'worker-refresh-token',
      expires_at: 1_900_000_000,
      expires_in: 3600,
      token_type: 'bearer',
      user: { id: 'user-1' }
    };
    const get = vi.fn().mockResolvedValue({ [SUPABASE_SESSION_STORAGE_KEY]: snapshot });
    vi.stubGlobal('browser', { storage: { local: { get } } });
    const { bootstrapAuthSession } = await import('../../hooks/use-auth-session');

    await bootstrapAuthSession();

    expect(get).toHaveBeenCalledWith(SUPABASE_SESSION_STORAGE_KEY);
    expect(setSession).toHaveBeenCalledWith(snapshot);
  });
});
