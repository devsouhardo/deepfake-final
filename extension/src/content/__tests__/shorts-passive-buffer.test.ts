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
      captured_at: new Date().toISOString()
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

function stubGlobals(): void {
  vi.stubGlobal('HTMLVideoElement', PassiveBufferVideo);
  vi.stubGlobal('window', {
    location: { href: 'https://www.youtube.com/shorts/short-id' },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    confirm: vi.fn()
  });
  vi.stubGlobal('document', {
    hidden: false,
    visibilityState: 'visible',
    createElement: vi.fn(() => ({ getContext: vi.fn(() => null) }))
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
});
