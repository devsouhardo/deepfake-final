import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VideoMetadataPayload } from '../../shared/types';

class FakeVideoElement {
  tagName = 'VIDEO';
  currentTime = 0;
  duration = 10;
  videoWidth = 640;
  videoHeight = 360;
  paused = true;
  src = 'blob:fake-video';
  currentSrc = 'blob:fake-video';
}

function stubContentScriptGlobals(): void {
  vi.stubGlobal('HTMLVideoElement', FakeVideoElement);
  vi.stubGlobal('window', {
    location: {
      href: 'https://www.youtube.com/watch?v=abc123',
      hostname: 'www.youtube.com',
      pathname: '/watch',
      search: '?v=abc123'
    }
  });
  vi.stubGlobal('document', {
    createElement: () => ({ getContext: () => null }),
    hidden: false,
    addEventListener: () => {},
    visibilityState: 'visible'
  });
  vi.stubGlobal('browser', {
    runtime: { sendMessage: vi.fn().mockResolvedValue({ ok: true }) }
  });
}

function makeMetadata(videoId: string): VideoMetadataPayload {
  return {
    url: 'https://www.youtube.com/watch?v=abc123',
    video_id: videoId,
    platform: 'youtube',
    duration_seconds: 10,
    publish_date: null,
    channel_name: null,
    content_title: null,
    captured_at: new Date().toISOString(),
    view_count: null
  };
}

describe('startFrameCaptureSession scan id (#98)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('uses the caller-supplied scanId instead of minting a new one', async () => {
    stubContentScriptGlobals();
    const { startFrameCaptureSession } = await import('../frame-capture');

    const suppliedScanId = 'abc123:1700000000000:pre-minted-for-check-start';
    const session = startFrameCaptureSession(new FakeVideoElement() as unknown as HTMLVideoElement, makeMetadata('abc123'), {
      scanId: suppliedScanId,
      sendAuthorized: false
    });

    expect(session?.scanId).toBe(suppliedScanId);
  });

  it('falls back to generating its own scanId when none is supplied (legacy/no-session callers)', async () => {
    stubContentScriptGlobals();
    const { startFrameCaptureSession, createFrameCaptureScanId } = await import('../frame-capture');

    const metadata = makeMetadata('abc123');
    const session = startFrameCaptureSession(new FakeVideoElement() as unknown as HTMLVideoElement, metadata, {
      sendAuthorized: false
    });

    expect(session?.scanId).toBeTruthy();
    // Same shape as the unchanged generator: `${video_id}:${timestamp}:${random}` — format is untouched by #98.
    const expectedPrefix = `${createFrameCaptureScanId(metadata).split(':')[0]}:`;
    expect(session?.scanId.startsWith(expectedPrefix)).toBe(true);
  });
});
