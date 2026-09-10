import { afterEach, describe, expect, it, vi } from 'vitest';

const runtimeApi = vi.hoisted(() => ({
  hasChromeRuntimeApi: vi.fn(() => true)
}));

vi.mock('../page-detection', () => ({
  currentPageVideoId: vi.fn(() => null),
  findMainPlayerVideoElement: vi.fn(() => null),
  hasChromeRuntimeApi: runtimeApi.hasChromeRuntimeApi,
  hasChromeStorageApi: vi.fn(() => true),
  isMainVideoPage: vi.fn(() => false)
}));

vi.mock('../platforms', () => ({
  getActiveAdapter: vi.fn(() => null)
}));

vi.mock('../tiktok-api-intercept', () => ({
  initTikTokApiIntercept: vi.fn(),
  TIKTOK_CACHE_UPDATED_EVENT: 'odin-tiktok-cache-updated'
}));

vi.mock('../frame-capture', () => ({
  ensureShortsBufferingForVisibleVideo: vi.fn(async () => {}),
  flushCapturedFrames: vi.fn(async () => {}),
  handleFrameCaptureVisibilityChange: vi.fn(),
  reconcileRegularVideoScan: vi.fn(async () => {}),
  reconcileShortsScanSession: vi.fn(async () => {}),
  scheduleShortsScrollRestart: vi.fn(),
  stopFrameCaptureSession: vi.fn(),
  stopShortsScanSession: vi.fn()
}));

vi.mock('../audio-analysis', () => ({
  discardAudioCapture: vi.fn()
}));

vi.mock('../analysis-status-pill', () => ({
  showAnalysisPillMessage: vi.fn()
}));

vi.mock('../overlay-ui', () => ({
  clearAllBadges: vi.fn(),
  ensureUiElements: vi.fn(),
  handlePointerMove: vi.fn(),
  hydrateEnabledState: vi.fn(async () => {}),
  injectStyles: vi.fn(),
  refreshCheckButtonVisibilityOnScroll: vi.fn(),
  repositionVisibleCheckButtons: vi.fn(),
  scheduleReposition: vi.fn(),
  updateUiVisibility: vi.fn()
}));

vi.mock('../verification-flow', () => ({
  warmServiceWorker: vi.fn()
}));

function stubGlobals(): { intervalCallback: () => void; clearInterval: ReturnType<typeof vi.fn> } {
  let timerId = 0;
  let intervalCallback: (() => void) | null = null;
  const clearInterval = vi.fn();
  vi.stubGlobal('window', {
    location: { href: 'https://example.com' },
    innerWidth: 1280,
    innerHeight: 720,
    scrollY: 0,
    setInterval: vi.fn((callback: () => void) => {
      intervalCallback = callback;
      return ++timerId;
    }),
    clearInterval,
    setTimeout: vi.fn(() => ++timerId),
    clearTimeout: vi.fn(),
    requestAnimationFrame: vi.fn(() => ++timerId),
    cancelAnimationFrame: vi.fn(),
    addEventListener: vi.fn()
  });
  vi.stubGlobal('document', {
    documentElement: {},
    addEventListener: vi.fn()
  });
  vi.stubGlobal('MutationObserver', class {
    observe = vi.fn();
  });
  vi.stubGlobal('browser', {
    runtime: {
      id: 'odin-test',
      onMessage: { addListener: vi.fn() }
    },
    storage: {
      sync: { get: vi.fn().mockResolvedValue({}) },
      onChanged: { addListener: vi.fn() }
    }
  });

  return {
    get intervalCallback(): () => void {
      if (!intervalCallback) {
        throw new Error('reconcile interval was not registered');
      }
      return intervalCallback;
    },
    clearInterval
  };
}

describe('bootstrap context-loss shutdown (#146)', () => {
  afterEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
    runtimeApi.hasChromeRuntimeApi.mockReset().mockReturnValue(true);
  });

  it('clears the reconcile interval and stops capture when runtime disappears', async () => {
    const globals = stubGlobals();
    runtimeApi.hasChromeRuntimeApi.mockReturnValueOnce(true).mockReturnValueOnce(false);

    const { bootstrap } = await import('../bootstrap');
    const { discardAudioCapture } = await import('../audio-analysis');
    const { showAnalysisPillMessage } = await import('../analysis-status-pill');
    const { clearAllBadges } = await import('../overlay-ui');
    const { stopFrameCaptureSession } = await import('../frame-capture');

    await bootstrap();
    globals.intervalCallback();
    globals.intervalCallback();

    expect(globals.clearInterval).toHaveBeenCalledWith(1);
    expect(stopFrameCaptureSession).toHaveBeenCalledTimes(1);
    expect(discardAudioCapture).toHaveBeenCalledTimes(1);
    expect(clearAllBadges).toHaveBeenCalledTimes(1);
    expect(showAnalysisPillMessage).toHaveBeenCalledTimes(1);
    expect(showAnalysisPillMessage).toHaveBeenCalledWith(
      'ODIN was updated. Reload this page to keep checking.'
    );
  });
});
