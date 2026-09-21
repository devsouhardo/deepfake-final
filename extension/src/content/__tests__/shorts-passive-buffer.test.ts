import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../page-detection', () => ({
  currentPageVideoId: vi.fn(() => null),
  getMediaContentIdentity: vi.fn(() => 'video|feed|shorts'),
  isFeedScrollPage: vi.fn(() => true),
  isMainVideoPage: vi.fn(() => false),
  isFeedScrollVideo: vi.fn(() => true)
}));

vi.mock('../platforms', () => ({
  buildVideoUuid: vi.fn(() => 'youtube:short-id'),
  getActiveAdapter: vi.fn(() => ({
    key: 'youtube',
    extractMetadata: vi.fn(() => ({
      url: 'https://www.youtube.com/shorts/short-id',
      video_id: 'short-id',
      platform: 'youtube',
      duration_seconds: 10,
      publish_date: null,
      channel_name: null,
      content_title: null,
      captured_at: new Date().toISOString(),
      view_count: null
    }))
  })),
  getAdapter: vi.fn(() => ({ displayName: 'YouTube' }))
}));

vi.mock('../seekbar-markers', () => ({
  addProcessingBatch: vi.fn(),
  mergeSeekbarMarkers: vi.fn(),
  removeDeepfakeSeekbarMarkers: vi.fn(),
  removeProcessingBatch: vi.fn(),
  setSeekbarHintElement: vi.fn(),
  updateSeekbarOverlay: vi.fn()
}));

vi.mock('../overlay-ui', () => ({
  normalizeCardResult: vi.fn((result) => result),
  updateAllButtonDisabledStates: vi.fn(),
  scheduleReposition: vi.fn()
}));

vi.mock('../verification-flow', () => ({
  applyCheckFirstCachedState: vi.fn(),
  authorizeCheckStartWithCache: vi.fn(),
  lookupCheckFirstFromBackend: vi.fn(),
  prefetchCheckFirst: vi.fn(),
  sendRuntimeMessage: vi.fn(),
  sleep: vi.fn(),
  syncActiveStateFromVisibleMedia: vi.fn(),
  syncVerificationUi: vi.fn(),
  upsertIdentityState: vi.fn()
}));

vi.mock('../audio-analysis', () => ({
  discardAudioCapture: vi.fn(),
  hasPendingAudioAnalysis: vi.fn(() => false),
  sendAudioForAnalysis: vi.fn(),
  setAudioProcessingState: vi.fn(),
  startAudioCapture: vi.fn()
}));

vi.mock('../analysis-status-pill', () => ({
  formatAgentBatchPillFact: vi.fn(),
  odinPillBatchFailed: vi.fn(),
  odinPillBatchFallback: vi.fn(),
  odinPillDeepfakeStop: vi.fn(),
  odinPillRemembered: vi.fn(),
  odinPillSamplingFrame: vi.fn(),
  odinPillSendingBatch: vi.fn(),
  pushAnalysisPillFact: vi.fn()
}));

class PassiveBufferVideo {
  tagName = 'VIDEO';
  duration = 10;
  videoWidth = 640;
  videoHeight = 360;
  paused = false;
  ended = false;
  readyState = 2;
  isConnected = false;
  src = 'blob:short';
  currentSrc = 'blob:short';
  private readonly currentTimeValue = 4.25;
  currentTimeAccesses = 0;

  get currentTime(): number {
    this.currentTimeAccesses += 1;
    return this.currentTimeValue;
  }

  set currentTime(_value: number) {
    this.currentTimeAccesses += 1;
    throw new Error('passive buffering must not seek');
  }
}

function stubGlobals(capturable = false): void {
  let timerId = 0;
  const canvasContext = {
    imageSmoothingEnabled: true,
    imageSmoothingQuality: 'high',
    fillStyle: '#000000',
    fillRect: vi.fn(),
    drawImage: vi.fn()
  };
  vi.stubGlobal('HTMLVideoElement', PassiveBufferVideo);
  vi.stubGlobal('window', {
    location: { href: 'https://www.youtube.com/shorts/short-id' },
    setTimeout: vi.fn(() => ++timerId),
    clearTimeout: vi.fn(),
    setInterval: vi.fn(() => ++timerId),
    clearInterval: vi.fn(),
    confirm: vi.fn()
  });
  vi.stubGlobal('document', {
    hidden: false,
    visibilityState: 'visible',
    createElement: vi.fn(() => ({
      getContext: vi.fn(() => (capturable ? canvasContext : null)),
      toDataURL: vi.fn(() => 'data:image/jpeg;base64,ZmFrZQ==')
    }))
  });
  vi.stubGlobal('browser', { runtime: { sendMessage: vi.fn() } });
}

describe('passive Shorts buffering (#145)', () => {
  afterEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  it('does not touch currentTime or mark the Shorts session active', async () => {
    stubGlobals();
    const { contentStore } = await import('../content-state');
    const { startShortsScanForMedia } = await import('../frame-capture');
    const media = new PassiveBufferVideo();

    const started = await startShortsScanForMedia(media as unknown as HTMLVideoElement, {
      userInitiated: false,
      authorizeSending: false,
      reason: 'shorts-visible-buffer'
    });

    expect(started).toBe(true);
    expect(media.currentTimeAccesses).toBe(0);
    expect(contentStore.shortsScanSession.active).toBe(false);
    expect(contentStore.shortsScanSession.startedByUser).toBe(false);
  });

  it('keeps the rewind decision on the user click path', async () => {
    stubGlobals();
    const { startShortsScanForMedia } = await import('../frame-capture');
    const media = new PassiveBufferVideo();

    await startShortsScanForMedia(media as unknown as HTMLVideoElement, {
      userInitiated: true,
      authorizeSending: false,
      reason: 'button-click'
    });

    expect(media.currentTimeAccesses).toBeGreaterThan(0);
  });

  it('bounds the passive pending frame buffer and tracks only a count', async () => {
    stubGlobals(true);
    const { contentStore } = await import('../content-state');
    const { captureFrameTick, startFrameCaptureSession } = await import('../frame-capture');
    const media = new PassiveBufferVideo();
    media.isConnected = true;
    media.paused = false;

    const session = startFrameCaptureSession(media as unknown as HTMLVideoElement, {
      url: 'https://www.youtube.com/shorts/short-id',
      video_id: 'short-id',
      platform: 'youtube',
      duration_seconds: 10,
      publish_date: null,
      channel_name: null,
      content_title: null,
      captured_at: new Date().toISOString(),
      view_count: null
    }, { sendAuthorized: false });
    expect(session).not.toBeNull();
    if (!session) return;

    await Promise.resolve();
    for (let i = 0; i < contentStore.FRAME_BATCH_SIZE * 3; i++) {
      await captureFrameTick(session);
    }

    expect(session.pendingFrames.length).toBeLessThanOrEqual(contentStore.FRAME_BATCH_SIZE);
    expect(session.capturedCount).toBe(session.sequence);
    expect('capturedFrames' in session).toBe(false);
  });

  it('drains buffered batches in FIFO order with at most two uploads in flight', async () => {
    stubGlobals();
    const { contentStore } = await import('../content-state');
    contentStore.odinConsentAcceptedAt = new Date().toISOString();
    const { sendRuntimeMessage } = await import('../verification-flow');
    const { flushCapturedFrames } = await import('../frame-capture');
    const resolvers: Array<(response: unknown) => void> = [];
    const calls: number[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    vi.mocked(sendRuntimeMessage).mockImplementation((message: unknown) => {
      const batchIndex = (message as { payload: { batch_index: number } }).payload.batch_index;
      calls.push(batchIndex);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise((resolve) => {
        resolvers.push((response) => {
          inFlight -= 1;
          resolve(response);
        });
      });
    });

    const session = {
      scanId: 'scan-1',
      sessionKey: 'session-1',
      contentIdentity: 'video|feed|shorts',
      platform: 'youtube' as const,
      media: new PassiveBufferVideo() as unknown as HTMLVideoElement,
      metadata: {
        url: 'https://www.youtube.com/shorts/short-id',
        video_id: 'short-id',
        platform: 'youtube' as const,
        duration_seconds: 200,
        publish_date: null,
        channel_name: null,
        content_title: null,
        captured_at: new Date().toISOString(),
        view_count: null
      },
      startedAtMs: 0,
      sequence: 200,
      batchIndex: 1,
      capturedCount: 200,
      pendingFrames: Array.from({ length: 200 }, (_, index) => ({
        sequence_id: index + 1,
        timestamp_seconds: index / 4,
        captured_at: new Date().toISOString(),
        mime_type: 'image/jpeg',
        size_bytes: 10,
        data_url: 'data:image/jpeg;base64,ZmFrZQ=='
      })),
      batchQueue: [],
      activeBatchUploads: 0,
      batchDrainPromise: null,
      consecutiveNullCaptures: 0,
      captureErrorReported: false,
      consecutiveBatchFailures: 0,
      captureTimerId: null,
      flushTimerId: null,
      inFlight: false,
      sendAuthorized: true,
      captureComplete: true,
      stopped: false,
      truncated: false
    };
    contentStore.activeFrameCaptureSession = session;

    const flushPromise = flushCapturedFrames(session, { final: true });
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(maxInFlight).toBe(2);
    expect(calls).toEqual([1, 2]);

    while (calls.length < 10 || inFlight > 0) {
      await vi.waitFor(() => expect(resolvers.length).toBeGreaterThan(0));
      const resolve = resolvers.shift();
      resolve?.({ ok: true });
    }
    await flushPromise;

    expect(maxInFlight).toBe(2);
    expect(calls).toEqual(Array.from({ length: 10 }, (_, index) => index + 1));
  });
});
