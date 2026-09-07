import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeMessage } from '../../shared/types';

const SENTINEL_ACCESS_TOKEN = 'sentinel-access-token-do-not-use';
const SENTINEL_REFRESH_TOKEN = 'sentinel-refresh-token-do-not-use';
const SENTINEL_FRAME_DATA_URL = 'data:image/jpeg;base64,sentinel-frame-bytes-do-not-use';

type Listener = (
  message: RuntimeMessage,
  sender: Record<string, unknown>,
  sendResponse: (response: unknown) => void
) => boolean | undefined;

function serializedLogArgsContain(logSpy: ReturnType<typeof vi.spyOn>, needle: string): boolean {
  return logSpy.mock.calls.some((call) =>
    call.some((arg) => JSON.stringify(arg)?.includes(needle))
  );
}

describe('registerMessageHandlers logging', () => {
  let listener: Listener;
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network disabled in test')));
    vi.stubGlobal('browser', {
      runtime: {
        onMessage: {
          addListener: (fn: Listener) => {
            listener = fn;
          }
        },
        sendMessage: vi.fn().mockResolvedValue(undefined)
      },
      storage: {
        local: {
          set: vi.fn().mockResolvedValue(undefined),
          get: vi.fn().mockResolvedValue({}),
          remove: vi.fn().mockResolvedValue(undefined)
        }
      },
      action: {
        setBadgeText: vi.fn().mockResolvedValue(undefined),
        setBadgeBackgroundColor: vi.fn().mockResolvedValue(undefined)
      }
    });

    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const { registerMessageHandlers } = await import('../message-handlers');
    registerMessageHandlers();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('never logs the access_token/refresh_token from a SUPABASE_SESSION message', async () => {
    const message: RuntimeMessage = {
      type: 'SUPABASE_SESSION',
      session: {
        access_token: SENTINEL_ACCESS_TOKEN,
        refresh_token: SENTINEL_REFRESH_TOKEN,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: { id: 'user-1' }
      }
    };

    await new Promise<void>((resolve) => {
      listener(message, {}, () => resolve());
    });

    expect(serializedLogArgsContain(logSpy, SENTINEL_ACCESS_TOKEN)).toBe(false);
    expect(serializedLogArgsContain(logSpy, SENTINEL_REFRESH_TOKEN)).toBe(false);
  });

  it('never logs frame data URLs from a VIDEO_FRAMES_BATCH message', async () => {
    const message: RuntimeMessage = {
      type: 'VIDEO_FRAMES_BATCH',
      payload: {
        scan_id: 'scan-1',
        url: 'https://example.com/video',
        video_id: 'video-1',
        platform: 'youtube',
        video_total_seconds: 10,
        batch_index: 0,
        batch_start_frame: 0,
        batch_end_frame: 1,
        is_final_batch: true,
        frame_count: 1,
        page_url: 'https://example.com/video',
        sent_at: new Date().toISOString(),
        frames: [
          {
            sequence_id: 0,
            timestamp_seconds: 0,
            captured_at: new Date().toISOString(),
            mime_type: 'image/jpeg',
            size_bytes: SENTINEL_FRAME_DATA_URL.length,
            data_url: SENTINEL_FRAME_DATA_URL
          }
        ]
      }
    };

    await new Promise<void>((resolve) => {
      listener(message, {}, () => resolve());
    });

    expect(serializedLogArgsContain(logSpy, SENTINEL_FRAME_DATA_URL)).toBe(false);
  });
});
