import { contentStore } from './content-state';
import { debugLog } from '../shared/debug';
import type { ActiveTabStatusResponse, RuntimeMessage } from '../shared/types';
import {
  hydrateEnabledState,
  updateUiVisibility,
  handlePointerMove,
  scheduleReposition,
  refreshCheckButtonVisibilityOnScroll,
  repositionVisibleCheckButtons,
  clearAllBadges,
  injectStyles,
  ensureUiElements
} from './overlay-ui';
import {
  currentPageVideoId,
  findMainPlayerVideoElement,
  hasChromeStorageApi,
  hasChromeRuntimeApi,
  isMainVideoPage
} from './page-detection';
import { getActiveAdapter } from './platforms';
import { initTikTokApiIntercept, TIKTOK_CACHE_UPDATED_EVENT } from './tiktok-api-intercept';
import {
  flushCapturedFrames,
  stopFrameCaptureSession,
  stopShortsScanSession,
  scheduleShortsScrollRestart,
  reconcileShortsScanSession,
  ensureShortsBufferingForVisibleVideo,
  reconcileRegularVideoScan,
  handleFrameCaptureVisibilityChange
} from './frame-capture';
import { discardAudioCapture } from './audio-analysis';
import { showAnalysisPillMessage } from './analysis-status-pill';
import { warmServiceWorker } from './verification-flow';

const CONTEXT_LOSS_MESSAGE = 'ODIN was updated. Reload this page to keep checking.';
let reconcileIntervalId: number | null = null;
let contextLossShutdown = false;

export function shutdownAfterContextLoss(): void {
  if (contextLossShutdown) {
    return;
  }
  contextLossShutdown = true;
  contentStore.extensionContextInvalid = true;

  if (reconcileIntervalId !== null) {
    window.clearInterval(reconcileIntervalId);
    reconcileIntervalId = null;
  }

  stopFrameCaptureSession('extension-context-invalidated');
  discardAudioCapture();
  clearAllBadges();
  ensureUiElements();
  showAnalysisPillMessage(CONTEXT_LOSS_MESSAGE);
}

function activeTabStatus(): ActiveTabStatusResponse {
  const adapter = getActiveAdapter();

  if (!contentStore.extensionEnabled) {
    return {
      state: 'paused',
      label: 'Protection is paused',
      reason: 'Turn it on to check supported videos on this page.'
    };
  }

  if (!adapter) {
    return {
      state: 'unsupported',
      label: 'No supported video site here',
      reason: 'Open YouTube, TikTok, or X to check videos.'
    };
  }

  const platformName = adapter.displayName;
  const videoId =
    currentPageVideoId() ??
    contentStore.regularVideoScanState.currentVideoId ??
    contentStore.shortsScanSession.currentVideoId;

  if (contentStore.isCheckingActive || contentStore.activeFrameCaptureSession) {
    return {
      state: 'checking',
      platform: adapter.key,
      platformName,
      videoId,
      label: `Checking this ${platformName} video`,
      reason: 'ODIN is reviewing video frames.'
    };
  }

  if (contentStore.activeResult) {
    return {
      state: contentStore.activeResult.trustLevel === 'gray' ? 'ready' : 'result',
      platform: adapter.key,
      platformName,
      videoId,
      label: contentStore.activeResult.label,
      reason: contentStore.activeResult.reason,
      trustLevel: contentStore.activeResult.trustLevel
    };
  }

  const hasMainVideo =
    Boolean(findMainPlayerVideoElement()) ||
    Boolean(videoId) ||
    adapter.isFeedScrollPage();

  if (!hasMainVideo) {
    return {
      state: 'no_video',
      platform: adapter.key,
      platformName,
      label: `${platformName} is supported`,
      reason: 'Open or play a video to start a check.'
    };
  }

  return {
    state: 'ready',
    platform: adapter.key,
    platformName,
    videoId,
    label: `${platformName} video detected`,
    reason: 'ODIN will show a badge when a result is ready.'
  };
}

export async function bootstrap(): Promise<void> {
  debugLog('[ODIN] Extension initializing on:', window.location.href);

  const hasStorageApi = hasChromeStorageApi();
  const hasRuntimeApi = hasChromeRuntimeApi();
  if (!hasStorageApi || !hasRuntimeApi) {
    if (!hasRuntimeApi) {
      shutdownAfterContextLoss();
    }
    console.warn('[ODIN] Chrome extension APIs are unavailable in this context.');
    return;
  }

  injectStyles();
  ensureUiElements();
  if (getActiveAdapter()?.key === 'tiktok') {
    initTikTokApiIntercept();
    window.addEventListener(TIKTOK_CACHE_UPDATED_EVENT, () => {
      if (!contentStore.extensionEnabled) return;
      updateUiVisibility();
      repositionVisibleCheckButtons();
      scheduleReposition();
      void reconcileShortsScanSession();
    });
  }
  warmServiceWorker();
  await hydrateEnabledState();
  const consentState = await browser.storage.sync.get('odinConsentAcceptedAt');
  contentStore.odinConsentAcceptedAt =
    typeof consentState.odinConsentAcceptedAt === 'string' ? consentState.odinConsentAcceptedAt : null;
  debugLog('[ODIN] Extension enabled state:', contentStore.extensionEnabled);
  updateUiVisibility();

  let domReactionRafId: number | null = null;
  const scheduleDomReaction = (): void => {
    if (domReactionRafId !== null) {
      return;
    }
    domReactionRafId = window.requestAnimationFrame(() => {
      domReactionRafId = null;
      updateUiVisibility();
      repositionVisibleCheckButtons();
      scheduleReposition();
    });
  };

  const observer = new MutationObserver(() => {
    scheduleDomReaction();
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['src', 'currentSrc', 'poster']
  });

  window.addEventListener(
    'scroll',
    () => {
      const currentScrollY = window.scrollY;
      if (contentStore.shortsScanSession.active) {
        scheduleShortsScrollRestart();
      } else if (
        !isMainVideoPage() &&
        contentStore.activeFrameCaptureSession &&
        !contentStore.activeFrameCaptureSession.stopped &&
        contentStore.activeFrameCaptureSession.platform === 'youtube' &&
        currentScrollY > contentStore.lastScrollY
      ) {
        void flushCapturedFrames(contentStore.activeFrameCaptureSession, { final: true }).finally(() => {
          stopFrameCaptureSession('scroll-down');
        });
      }
      contentStore.lastScrollY = currentScrollY;
      refreshCheckButtonVisibilityOnScroll();
      scheduleReposition();
    },
    true
  );
  window.addEventListener('resize', () => {
    contentStore.hoveredMedia = null;
    contentStore.lastPointerTarget = null;
    updateUiVisibility();
    repositionVisibleCheckButtons();
    scheduleReposition();
  });
  window.addEventListener('mousemove', handlePointerMove, { passive: true });
  document.addEventListener('visibilitychange', handleFrameCaptureVisibilityChange);
  window.addEventListener('mouseleave', () => {
    contentStore.hoveredMedia = null;
    contentStore.lastPointerTarget = null;
    updateUiVisibility();
    scheduleReposition();
  });

  window.addEventListener('yt-navigate-finish', () => {
    if (contentStore.extensionEnabled) {
      contentStore.regularVideoScanState.currentVideoId = null;
      contentStore.regularVideoScanState.scanTriggered = false;
      void reconcileRegularVideoScan();
    }
  });

  reconcileIntervalId = window.setInterval(() => {
    if (!hasChromeRuntimeApi()) {
      shutdownAfterContextLoss();
      return;
    }
    if (contentStore.extensionEnabled) {
      reconcileShortsScanSession();
      void ensureShortsBufferingForVisibleVideo().catch(() => {});
      void reconcileRegularVideoScan().catch(() => {});
      updateUiVisibility();
      scheduleReposition();
    }
  }, 2500);

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') {
      return;
    }

    if (changes.odinEnabled) {
      contentStore.extensionEnabled = Boolean(changes.odinEnabled.newValue);
    }

    if (changes.odinConsentAcceptedAt) {
      contentStore.odinConsentAcceptedAt =
        typeof changes.odinConsentAcceptedAt.newValue === 'string'
          ? changes.odinConsentAcceptedAt.newValue
          : null;
    }

    if (contentStore.extensionEnabled) {
      updateUiVisibility();
    } else {
      stopShortsScanSession('extension-disabled');
      clearAllBadges();
    }
  });

  browser.runtime.onMessage.addListener((message: RuntimeMessage, _sender, sendResponse) => {
    if (message.type !== 'GET_ACTIVE_TAB_STATUS') {
      return false;
    }
    sendResponse(activeTabStatus());
    return false;
  });

  window.addEventListener('beforeunload', () => {
    stopShortsScanSession('page-unload');
  });
}
