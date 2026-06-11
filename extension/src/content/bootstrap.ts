import { contentStore } from './content-state';
import {
  hydrateEnabledState,
  updateUiVisibility,
  handlePointerMove,
  scheduleReposition,
  clearAllBadges,
  injectStyles,
  ensureUiElements
} from './overlay-ui';
import { hasChromeStorageApi, hasChromeRuntimeApi, isMainVideoPage } from './page-detection';
import {
  flushCapturedFrames,
  stopFrameCaptureSession,
  stopShortsScanSession,
  scheduleShortsScrollRestart,
  reconcileShortsScanSession,
  ensureShortsBufferingForVisibleVideo,
  reconcileRegularVideoScan
} from './frame-capture';
import { warmServiceWorker } from './verification-flow';

export async function bootstrap(): Promise<void> {
  console.log('[VERI-Real] Extension initializing on:', window.location.href);

  if (!hasChromeStorageApi() || !hasChromeRuntimeApi()) {
    console.warn('[VERI-Real] Chrome extension APIs are unavailable in this context.');
    return;
  }

  injectStyles();
  ensureUiElements();
  warmServiceWorker();
  await hydrateEnabledState();
  console.log('[VERI-Real] Extension enabled state:', contentStore.extensionEnabled);
  updateUiVisibility();

  const observer = new MutationObserver(() => {
    updateUiVisibility();
    scheduleReposition();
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

      updateUiVisibility();
      scheduleReposition();
    },
    true
  );
  window.addEventListener('resize', () => {
    contentStore.hoveredMedia = null;
    contentStore.lastPointerTarget = null;
    updateUiVisibility();
    scheduleReposition();
  });
  window.addEventListener('mousemove', handlePointerMove, { passive: true });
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

  setInterval(() => {
    if (contentStore.extensionEnabled) {
      reconcileShortsScanSession();
      void ensureShortsBufferingForVisibleVideo();
      void reconcileRegularVideoScan();
      updateUiVisibility();
      scheduleReposition();
    }
  }, 2500);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') {
      return;
    }

    if (changes.veriRealEnabled) {
      contentStore.extensionEnabled = Boolean(changes.veriRealEnabled.newValue);
    }

    if (contentStore.extensionEnabled) {
      updateUiVisibility();
    } else {
      stopShortsScanSession('extension-disabled');
      clearAllBadges();
    }
  });

  window.addEventListener('beforeunload', () => {
    stopShortsScanSession('page-unload');
  });
}
