import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckStartPayload } from '../../shared/types';
import { SUPABASE_SESSION_STORAGE_KEY } from '../../shared/storage-keys';

function basePayload(): CheckStartPayload {
  return {
    video_uuid: 'youtube:abc123',
    url: 'https://www.youtube.com/watch?v=abc123',
    platform_name: 'YouTube',
    video_length_seconds: 120,
    current_timestamp_seconds: 3.5
  };
}

describe('postCheckStart scan_id handling (#98)', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('VITE_BACKEND_BASE', 'https://backend.test');

    fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, video_uuid: 'youtube:abc123' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    );
    vi.stubGlobal('fetch', fetchMock);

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

  it('includes scan_id in the request body when the caller supplies one', async () => {
    const { postCheckStart } = await import('../backend-client');

    await postCheckStart({ ...basePayload(), scan_id: 'abc123:1700000000000:real-scan-uuid' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const sentBody = JSON.parse(init.body as string);
    expect(sentBody.scan_id).toBe('abc123:1700000000000:real-scan-uuid');
  });

  it('omits scan_id entirely (never sends a fabricated one) when the caller has none yet', async () => {
    const { postCheckStart } = await import('../backend-client');

    await postCheckStart(basePayload());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const sentBody = JSON.parse(init.body as string);
    expect('scan_id' in sentBody).toBe(false);
  });
});
