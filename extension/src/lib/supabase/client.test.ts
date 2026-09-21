import { afterEach, describe, expect, it, vi } from 'vitest';

const { createSupabaseClientMock } = vi.hoisted(() => ({ createSupabaseClientMock: vi.fn() }));

vi.mock('@supabase/supabase-js', () => ({ createClient: createSupabaseClientMock }));
vi.mock('../../shared/config', () => ({
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_URL: 'https://supabase.test'
}));

describe('Supabase panel client', () => {
  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it('disables panel refresh and persistence', async () => {
    createSupabaseClientMock.mockReturnValue({});
    const { createClient } = await import('./client');

    createClient();

    expect(createSupabaseClientMock).toHaveBeenCalledWith('https://supabase.test', 'anon-key', {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false
      }
    });
  });
});
