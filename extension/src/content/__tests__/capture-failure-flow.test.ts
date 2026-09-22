import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../shared/config', () => ({
  USE_BACKEND_ORCHESTRATOR: true
}));

vi.mock('../analysis-status-pill', () => ({
  formatAgentBatchPillFact: vi.fn(() => 'batch'),
  odinPillBatchFailed: vi.fn(() => 'batch failed'),
  odinPillBatchFallback: vi.fn(() => 'batch'),
  odinPillDeepfakeStop: vi.fn(() => 'deepfake'),
  odinPillGate: vi.fn(() => 'gate'),
  odinPillQueued: vi.fn(() => 'queued'),
  odinPillRemembered: vi.fn(() => 'remembered'),
  odinPillSamplingFrame: vi.fn(() => 'sampling'),
  odinPillSendingBatch: vi.fn(() => 'sending'),
  pushAnalysisPillFact: vi.fn(),
  resetAnalysisPillSession: vi.fn(),
  syncAnalysisStatusPill: vi.fn()
}));

vi.mock('../seekbar-markers', () => ({
  addProcessingBatch: vi.fn(),
  mergeSeekbarMarkers: vi.fn(),
  mergeSeekbarRanges: vi.fn(),
  removeDeepfakeSeekbarMarkers: vi.fn(),
  removeProcessingBatch: vi.fn(),
  setSeekbarHintElement: vi.fn(),
  updateSeekbarOverlay: vi.fn()
}));

vi.mock('../overlay-ui', () => ({
  collectVerifiableMedia: vi.fn(() => []),
  hideStatusDot: vi.fn(),
  normalizeCardResult: vi.fn((result) => result),
  renderBadge: vi.fn(),
  scheduleReposition: vi.fn(),
  showStatusDot: vi.fn(),
  updateAllButtonDisabledStates: vi.fn()
}));

vi.mock('../page-detection', () => ({
  currentPageVideoId: vi.fn(() => null),
  extractContentData: vi.fn(() => ({ url: 'https://www.youtube.com/watch?v=video-1', platform: 'youtube' })),
  getMediaContentIdentity: vi.fn(() => 'video|video-1'),
  getMediaUrl: vi.fn(() => 'blob:video-1'),
  hasChromeRuntimeApi: vi.fn(() => true),
  hasChromeStorageApi: vi.fn(() => false),
  isFeedScrollPage: vi.fn(() => false),
  isFeedScrollVideo: vi.fn(() => false),
  isMainVideoPage: vi.fn(() => true),
  isMediaVisible: vi.fn(() => true),
  normalizeUrl: vi.fn((url) => url)
}));

vi.mock('../platforms', () => ({
  buildVideoUuid: vi.fn(() => 'youtube:video-1'),
  getActiveAdapter: vi.fn(() => ({
    key: 'youtube',
    extractMetadata: vi.fn(() => ({
      url: 'https://www.youtube.com/watch?v=video-1',
      video_id: 'video-1',
      platform: 'youtube',
      duration_seconds: 100,
      publish_date: null,
      channel_name: null,
      content_title: null,
      captured_at: new Date().toISOString(),
      view_count: null
    }))
  })),
  getAdapter: vi.fn(() => ({ displayName: 'YouTube' }))
}));

vi.mock('../audio-analysis', () => ({
  discardAudioCapture: vi.fn(),
  hasPendingAudioAnalysis: vi.fn(() => false),
  sendAudioForAnalysis: vi.fn(),
  setAudioProcessingState: vi.fn(),
  startAudioCapture: vi.fn()
}));

class FlowVideo {
  tagName = 'VIDEO';
  duration = 100;
  videoWidth = 640;
  videoHeight = 360;
  currentTime = 1;
  paused = false;
  ended = false;
  readyState = 2;
  isConnected = true;
  clientWidth = 640;
  clientHeight = 360;
  src = 'blob:video-1';
  currentSrc = 'blob:video-1';
}

function stubGlobals(captureThrows = false): void {
  let timerId = 0;
  const canvasContext = {
    imageSmoothingEnabled: true,
    imageSmoothingQuality: 'high',
    drawImage: vi.fn(),
    fillRect: vi.fn(),
    fillStyle: '#000000'
  };
  vi.stubGlobal('HTMLVideoElement', FlowVideo);
  vi.stubGlobal('HTMLImageElement', class {});
  vi.stubGlobal('window', {
    location: { href: 'https://www.youtube.com/watch?v=video-1' },
    innerWidth: 1280,
    innerHeight: 720,
    setTimeout: vi.fn(() => ++timerId),
    clearTimeout: vi.fn(),
    setInterval: vi.fn(() => ++timerId),
    clearInterval: vi.fn(),
    requestAnimationFrame: vi.fn(() => ++timerId),
    cancelAnimationFrame: vi.fn(),
    matchMedia: vi.fn(() => ({ matches: false }))
  });
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    createElement: vi.fn(() => ({
      getContext: vi.fn(() => canvasContext),
      toDataURL: vi.fn(() => {
        if (captureThrows) {
          throw new Error('SecurityError');
        }
        return 'data:image/jpeg;base64,ZmFrZQ==';
      })
    })),
    getElementById: vi.fn(() => null)
  });
}

describe('capture and verification failure flow (#147)', () => {
  afterEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  it('runs click → check/start → capture → batch response to a terminal identity state', async () => {
    stubGlobals();
    let resolveBatch: ((response: unknown) => void) | null = null;
    const runtimeCalls: Array<{ type: string; payload?: { batch_index?: number } }> = [];
    vi.stubGlobal('browser', {
      runtime: {
        id: 'odin-test',
        sendMessage: vi.fn((message: { type: string; payload?: { batch_index?: number } }) => {
          runtimeCalls.push(message);
          if (message.type === 'VIDEO_FRAMES_BATCH') {
            return new Promise((resolve) => {
              resolveBatch = resolve;
            });
          }
          if (message.type === 'CHECK_FIRST_LOOKUP') {
            return Promise.resolve({ ok: true, found: false, video_uuid: 'youtube:video-1' });
          }
          if (message.type === 'CHECK_START') {
            return Promise.resolve({ ok: true, found: false, video_uuid: 'youtube:video-1' });
          }
          return Promise.resolve({ ok: true });
        })
      }
    });

    const { contentStore } = await import('../content-state');
    contentStore.odinConsentAcceptedAt = new Date().toISOString();
    const { maybeVerifyMedia } = await import('../verification-flow');
    const { captureFrameTick, stopFrameCaptureSession } = await import('../frame-capture');
    const media = new FlowVideo();

    await maybeVerifyMedia(media as unknown as HTMLVideoElement, true);
    const session = contentStore.activeFrameCaptureSession;
    expect(session).not.toBeNull();
    if (!session) return;

    await vi.waitFor(() => expect(session.sequence).toBeGreaterThan(0));
    while (session.sequence < contentStore.FRAME_BATCH_SIZE) {
      await captureFrameTick(session);
    }
    await vi.waitFor(() => expect(resolveBatch).not.toBeNull());
    expect(runtimeCalls.map(({ type }) => type)).toContain('CHECK_START');
    expect(runtimeCalls.map(({ type }) => type)).toContain('VIDEO_FRAMES_BATCH');

    session.captureComplete = true;
    const batchResolver = resolveBatch as ((response: unknown) => void) | null;
    batchResolver?.({
      ok: true,
      aggregate: {
        trustLevel: 'green',
        label: 'Authentic',
        reason: 'Visual scan completed without deepfake evidence.',
        source: 'agent',
        isDeepfake: false
      },
      agent: { batch_index: 1, batch_verdict: 'authentic' }
    });
    await vi.waitFor(() => expect(contentStore.verificationByIdentity.get('video|video-1')?.status).toBe('done'));
    expect(contentStore.verificationByIdentity.get('video|video-1')?.result.isDeepfake).toBe(false);

    stopFrameCaptureSession('test-cleanup');
  });

  it('turns repeated tainted-video capture failures into one terminal error', async () => {
    stubGlobals(true);
    const { contentStore } = await import('../content-state');
    contentStore.odinConsentAcceptedAt = new Date().toISOString();
    const { captureFrameTick, startFrameCaptureSession } = await import('../frame-capture');
    const media = new FlowVideo();
    const session = startFrameCaptureSession(media as unknown as HTMLVideoElement, {
      url: 'https://www.youtube.com/watch?v=video-1',
      video_id: 'video-1',
      platform: 'youtube',
      duration_seconds: 100,
      publish_date: null,
      channel_name: null,
      content_title: null,
      captured_at: new Date().toISOString(),
      view_count: null
    }, { sendAuthorized: false });
    expect(session).not.toBeNull();
    if (!session) return;

    await Promise.resolve();
    while (session.consecutiveNullCaptures < 8 && !session.stopped) {
      await captureFrameTick(session);
    }

    expect(session.consecutiveNullCaptures).toBe(8);
    expect(session.captureErrorReported).toBe(true);
    expect(session.stopped).toBe(true);
    expect(contentStore.verificationByIdentity.get('video|video-1')?.result.reason).toBe(
      "This video can't be analysed in this player"
    );
  });

  it('does not start capture when a forced check cannot reach check/start', async () => {
    stubGlobals();
    vi.stubGlobal('browser', {
      runtime: {
        id: 'odin-test',
        sendMessage: vi.fn((message: { type: string }) => {
          if (message.type === 'CHECK_FIRST_LOOKUP') {
            return Promise.resolve({ ok: true, found: false, video_uuid: 'youtube:video-1' });
          }
          if (message.type === 'CHECK_START') {
            return Promise.resolve({ ok: false, error: 'HTTP 503 raw server body should not surface' });
          }
          return Promise.resolve({ ok: true });
        })
      }
    });

    const { contentStore } = await import('../content-state');
    const { maybeVerifyMedia } = await import('../verification-flow');
    contentStore.odinConsentAcceptedAt = new Date().toISOString();
    await maybeVerifyMedia(new FlowVideo() as unknown as HTMLVideoElement, true);

    const state = contentStore.verificationByIdentity.get('video|video-1');
    expect(state?.status).toBe('error');
    expect(state?.result.reason).toBe("Couldn't reach ODIN. Check your connection and try again.");
    expect(contentStore.activeFrameCaptureSession).toBeNull();
  });
});
