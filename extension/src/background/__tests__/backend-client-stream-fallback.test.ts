import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VideoFramesBatchPayload } from '../../shared/types';
import { SUPABASE_SESSION_STORAGE_KEY } from '../../shared/storage-keys';

function basePayload(): VideoFramesBatchPayload {
  return {
    scan_id: 'scan-1',
    url: 'https://www.youtube.com/watch?v=video-1',
    video_id: 'video-1',
    platform: 'youtube',
    video_total_seconds: 120,
    batch_index: 0,
    batch_start_frame: 1,
    batch_end_frame: 1,
    is_final_batch: true,
    frame_count: 1,
    page_url: 'https://www.youtube.com/watch?v=video-1',
    sent_at: new Date().toISOString(),
    frames: [
      {
        sequence_id: 1,
        timestamp_seconds: 0,
        captured_at: new Date().toISOString(),
        mime_type: 'image/jpeg',
        size_bytes: 4,
        data_url: 'data:image/jpeg;base64,AAAA'
      }
    ]
  };
}

describe('streamBackendJob fallback', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('VITE_BACKEND_BASE', 'https://backend.test');

    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('browser', {
      storage: {
        local: {
          get: vi.fn().mockResolvedValue({
            [SUPABASE_SESSION_STORAGE_KEY]: {
              access_token: 'test-access-token',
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

  it('polls the existing job when the stream times out after a non-terminal status', async () => {
    const agentResponse = {
      request_id: 'request-1',
      uid: 'youtube:video-1',
      batch_index: 0,
      batch_verdict: 'authentic',
      confidence: 99,
      suspicious_frame_numbers: [],
      status: 'ok'
    };
    const streamBody = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        controller.enqueue(
          encoder.encode(
            `event: status\ndata: ${JSON.stringify({ status: 'running' })}\n\n` +
              `event: error\ndata: ${JSON.stringify({ error: 'stream timed out' })}\n\n`
          )
        );
        controller.close();
      }
    });

    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ job_id: 'job-1' }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(streamBody, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' }
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            job_id: 'job-1',
            status: 'completed',
            agent_response: agentResponse
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

    const { postFrameBatchThroughBackend } = await import('../backend-client');
    const result = await postFrameBatchThroughBackend(basePayload());

    expect(result.agent).toMatchObject(agentResponse);
    expect(result.historyItem).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1][0]).toBe('https://backend.test/v1/jobs/job-1/stream');
    expect(fetchMock.mock.calls[2][0]).toBe('https://backend.test/v1/jobs/job-1');
  });
});
