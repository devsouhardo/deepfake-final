import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckStartPayload } from '../../shared/types';
import { SUPABASE_SESSION_STORAGE_KEY } from '../../shared/storage-keys';

const payload: CheckStartPayload = {
  video_uuid: 'youtube:abc123',
  url: 'https://www.youtube.com/watch?v=abc123',
  platform_name: 'YouTube',
  video_length_seconds: 120,
  current_timestamp_seconds: 3.5
};

describe('postCheckStart gate errors', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('VITE_BACKEND_BASE', 'https://backend.test');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            detail: {
              code: 'trial_expired',
              message: 'Your free trial has ended.'
            }
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );
    vi.stubGlobal('browser', {
      storage: {
        local: {
          get: vi.fn().mockResolvedValue({
            [SUPABASE_SESSION_STORAGE_KEY]: {
              access_token: 'sentinel-access-token-do-not-use',
              expires_at: Math.floor(Date.now() / 1000) + 3600
            }
          }),
          set: vi.fn().mockResolvedValue(undefined),
          remove: vi.fn().mockResolvedValue(undefined)
        }
      }
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('parses FastAPI nested detail code and message fields', async () => {
    const { postCheckStart } = await import('../backend-client');

    await expect(postCheckStart(payload)).resolves.toEqual({
      ok: false,
      gate: true,
      code: 'trial_expired',
      message: 'Your free trial has ended.'
    });
  });
});
