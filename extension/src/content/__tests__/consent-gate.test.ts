import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../bootstrap', () => ({
  shutdownAfterContextLoss: vi.fn()
}));

vi.mock('../analysis-status-pill', () => ({
  odinPillGate: vi.fn(),
  odinPillQueued: vi.fn(),
  odinPillRemembered: vi.fn(),
  pushAnalysisPillFact: vi.fn(),
  resetAnalysisPillSession: vi.fn(),
  syncAnalysisStatusPill: vi.fn()
}));

vi.mock('../seekbar-markers', () => ({
  mergeSeekbarMarkers: vi.fn(),
  mergeSeekbarRanges: vi.fn(),
  removeDeepfakeSeekbarMarkers: vi.fn(),
  updateSeekbarOverlay: vi.fn()
}));

vi.mock('../frame-capture', () => ({
  authorizeRegularVideoFrameSending: vi.fn(),
  createFrameCaptureScanId: vi.fn(),
  getVideoTotalSeconds: vi.fn(),
  isFrameCaptureAlreadyCompleted: vi.fn(),
  markFrameCaptureCompleted: vi.fn(),
  restartShortsVideoFromBeginning: vi.fn(),
  sendVideoMetadataMessage: vi.fn(),
  startAuthorizedAudioCapture: vi.fn(),
  startFrameCaptureSession: vi.fn(),
  startShortsScanForMedia: vi.fn(),
  stopFrameCaptureSession: vi.fn()
}));

vi.mock('../page-detection', () => ({
  collectVerifiableMedia: vi.fn(() => []),
  extractContentData: vi.fn(),
  getMediaContentIdentity: vi.fn(),
  getMediaUrl: vi.fn(),
  hasChromeRuntimeApi: vi.fn(() => true),
  hasChromeStorageApi: vi.fn(() => true),
  isFeedScrollVideo: vi.fn(),
  isMediaVisible: vi.fn(),
  normalizeUrl: vi.fn((url: string) => url)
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

vi.mock('../platforms', () => ({
  buildVideoUuid: vi.fn(() => 'youtube:test-video'),
  getActiveAdapter: vi.fn(),
  getAdapter: vi.fn()
}));

describe('consent gate', () => {
  afterEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  it('returns before prefetchCheckFirst sends a runtime message without consent', async () => {
    const sendMessage = vi.fn();
    vi.stubGlobal('browser', {
      runtime: { sendMessage },
      storage: { local: { get: vi.fn() } }
    });

    const { contentStore } = await import('../content-state');
    contentStore.odinConsentAcceptedAt = null;
    const { prefetchCheckFirst } = await import('../verification-flow');

    await prefetchCheckFirst(
      {
        url: 'https://www.youtube.com/watch?v=test-video',
        video_id: 'test-video',
        platform: 'youtube',
        duration_seconds: 60,
        publish_date: null,
        channel_name: null,
        content_title: 'Test video',
        captured_at: new Date().toISOString(),
        view_count: null
      },
      'youtube'
    );

    expect(sendMessage).not.toHaveBeenCalled();
  });
});
