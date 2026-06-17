import type { VerifyResult } from '../shared/types';
import { syncCheckButtonVideoPlayback } from '../shared/sync-looping-video';
import {
  disposeAnalysisPill,
  syncAnalysisStatusPill
} from './analysis-status-pill';
import { clearAllSeekbarMarkers, setSeekbarHintElement, updateSeekbarOverlay } from './seekbar-markers';
import { getActiveAdapter } from './platforms';
import { contentStore } from './content-state';
import type { MediaElement } from './content-types';
import {
  extractContentData,
  getMediaContentIdentity,
  hasChromeRuntimeApi,
  hasChromeStorageApi,
  isCandidate,
  isFeedScrollPage,
  isOnScreen,
  isMediaVisible,
  isPrimaryFeedVideo,
  resolveSeekbarVideoId
} from './page-detection';
import { ensureShortsBufferingForVisibleVideo, stopShortsScanSession } from './frame-capture';
import {
  getCheckingIdentity,
  maybeVerifyMedia,
  pruneVerificationState,
  syncActiveStateFromVisibleMedia
} from './verification-flow';

export async function hydrateEnabledState(): Promise<void> {
  if (!hasChromeStorageApi()) {
    contentStore.extensionEnabled = true;
    return;
  }

  try {
    const storageState = await chrome.storage.sync.get('odinEnabled');
    contentStore.extensionEnabled = storageState.odinEnabled !== false;
  } catch (err) {
    console.debug('[ODIN] Failed to read enabled state from storage:', err);
    contentStore.extensionEnabled = true;
  }
}


export function updateUiVisibility(): void {
  if (!contentStore.extensionEnabled) {
    hideAllCheckButtons();
    hideStatusDot();
    syncAnalysisStatusPill({ enabled: false, checking: false, media: null });
    return;
  }

  void ensureShortsBufferingForVisibleVideo();

  // Check if contentStore.hoveredMedia is still valid (connected and on screen)
  if (contentStore.hoveredMedia && (!contentStore.hoveredMedia.isConnected || !isCandidate(contentStore.hoveredMedia) || !isOnScreen(contentStore.hoveredMedia))) {
    contentStore.hoveredMedia = null;
  }

  pruneVerificationState();
  syncActiveStateFromVisibleMedia();

  syncCheckButtons();

  for (const [media, button] of contentStore.checkButtonsByMedia.entries()) {
    if (!media.isConnected || !button.isConnected || !extractContentData(media, null)) {
      continue;
    }

    const checkingIdentity = getCheckingIdentity();
    const mediaIdentity = getMediaContentIdentity(media);
    const isCheckingThis = checkingIdentity !== null && mediaIdentity === checkingIdentity;

    if (isOnScreen(media) && (isPrimaryFeedVideo(media) || isCheckingThis)) {
      showCheckButton(media);
    } else {
      button.style.display = 'none';
    }
  }

  syncAnalysisStatusPill({
    enabled: contentStore.extensionEnabled,
    checking: contentStore.isCheckingActive,
    media: contentStore.activeMedia && isMediaVisible(contentStore.activeMedia) ? contentStore.activeMedia : null
  });
}


export function handlePointerMove(event: MouseEvent): void {
  contentStore.lastPointerTarget = event.target instanceof Element ? event.target : null;
}


export function getCheckButtonContainer(media: MediaElement): HTMLElement {
  const adapter = getActiveAdapter();
  const fromAdapter = adapter?.getCheckButtonContainer(media);
  if (fromAdapter) {
    return fromAdapter;
  }
  return media.parentElement ?? media;
}


export function isHoverPreviewMedia(media: HTMLVideoElement): boolean {
  return getActiveAdapter()?.isHoverPreview(media) ?? false;
}


export function isSelectedPlayingVideo(media: HTMLVideoElement): boolean {
  if (media.paused || media.ended || media.readyState < 2) {
    return false;
  }

  if (isHoverPreviewMedia(media)) {
    return false;
  }

  const adapter = getActiveAdapter();
  if (adapter && !adapter.isSelectedPlayer(media)) {
    return false;
  }

  return true;
}


export function applyCheckButtonPlacement(media: MediaElement, button: HTMLButtonElement): void {
  if (!media.isConnected) return;

  const root = overlayRoot();
  if (button.parentElement !== root) {
    root.appendChild(button);
  }

  const rect = media.getBoundingClientRect();
  const btnSize = 52;
  const margin = 8;

  const left = Math.min(rect.right - btnSize - margin, window.innerWidth - btnSize - margin);
  const top = Math.max(rect.top + margin, margin);

  setFixedTranslate(button, left, top);
}


function setFixedTranslate(element: HTMLElement, left: number, top: number): void {
  element.style.position = 'fixed';
  element.style.left = '0';
  element.style.top = '0';
  element.style.right = '';
  element.style.bottom = '';
  element.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
}


export function refreshCheckButtonVisibilityOnScroll(): void {
  if (!contentStore.extensionEnabled) {
    return;
  }

  for (const [media, button] of contentStore.checkButtonsByMedia.entries()) {
    if (!media.isConnected || !button.isConnected) {
      contentStore.checkButtonsByMedia.delete(media);
      continue;
    }

    const checkingIdentity = getCheckingIdentity();
    const mediaIdentity = getMediaContentIdentity(media);
    const isCheckingThis = checkingIdentity !== null && mediaIdentity === checkingIdentity;

    if (isOnScreen(media) && (isPrimaryFeedVideo(media) || isCheckingThis)) {
      if (button.style.display === 'none') {
        showCheckButton(media);
      } else {
        applyCheckButtonPlacement(media, button);
      }
    } else {
      button.style.display = 'none';
    }
  }
}


export function repositionVisibleCheckButtons(): void {
  for (const [media, button] of contentStore.checkButtonsByMedia.entries()) {
    if (!media.isConnected || !button.isConnected) {
      contentStore.checkButtonsByMedia.delete(media);
      continue;
    }

    if (button.style.display === 'none' || !isOnScreen(media)) {
      continue;
    }

    applyCheckButtonPlacement(media, button);
  }
}



export function ensureCheckButton(media: MediaElement): HTMLButtonElement {
  const existing = contentStore.checkButtonsByMedia.get(media);
  if (existing) {
    return existing;
  }

  const videoUrl = hasChromeRuntimeApi()
    ? chrome.runtime.getURL('icons/odin-ghost.webm')
    : '';
  const posterUrl = hasChromeRuntimeApi()
    ? chrome.runtime.getURL('icons/icon6.png')
    : '';

  const btn = document.createElement('button');
  btn.className = contentStore.CLASS_CHECK_BUTTON;
  btn.type = 'button';
  if (videoUrl) {
    const shell = document.createElement('span');
    shell.className = 'odin-check-icon-shell';

    if (posterUrl) {
      const poster = document.createElement('img');
      poster.className = 'odin-check-icon-poster';
      poster.src = posterUrl;
      poster.alt = '';
      poster.setAttribute('aria-hidden', 'true');
      shell.appendChild(poster);
    }

    const video = document.createElement('video');
    video.className = 'odin-check-icon';
    video.src = videoUrl;
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.disablePictureInPicture = true;
    video.setAttribute('aria-hidden', 'true');
    shell.appendChild(video);
    btn.appendChild(shell);
  }
  btn.title = 'Check Deepfake';
  btn.style.display = 'none';
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    e.preventDefault();
    const checkingIdentity = getCheckingIdentity();
    const mediaIdentity = getMediaContentIdentity(media);
    if (
      !contentStore.extensionEnabled ||
      !media.isConnected ||
      (checkingIdentity !== null && checkingIdentity !== mediaIdentity)
    ) {
      return;
    }

    contentStore.hoveredMedia = media;
    syncActiveStateFromVisibleMedia(mediaIdentity);
    void maybeVerifyMedia(media, true).finally(() => {
      updateAllButtonDisabledStates();
      updateUiVisibility();
      scheduleReposition();
    });
  });

  btn.addEventListener('mouseenter', () => {
    const contentIdentity = getMediaContentIdentity(media);
    const identityState = contentStore.verificationByIdentity.get(contentIdentity);
    
    if (!identityState || !contentStore.statusTooltipEl) {
      return;
    }

    const result = identityState.result;
    const normalized = normalizeCardResult(result);
    const deepfakeText = normalized.isDeepfake === true ? 'True' : normalized.isDeepfake === false ? 'False' : 'Unknown';
    const confidenceText = formatConfidence(normalized.confidence);
    
    contentStore.statusTooltipEl.innerHTML = [
      `<div class="odin-tooltip-title">Deepfake: ${escapeHtml(deepfakeText)}</div>`,
      `<div class="odin-tooltip-sub">${escapeHtml(confidenceText)}</div>`
    ].join('');
    contentStore.statusTooltipEl.dataset.trustLevel = normalized.trustLevel;
    contentStore.statusTooltipEl.style.display = 'block';
    positionStatusTooltip(media, contentStore.statusTooltipEl);
  });

  btn.addEventListener('mouseleave', () => {
    if (contentStore.statusTooltipEl) {
      contentStore.statusTooltipEl.style.display = 'none';
    }
  });

  overlayRoot().appendChild(btn);
  contentStore.checkButtonsByMedia.set(media, btn);
  return btn;
}


function syncCheckButtonVideo(
  button: HTMLButtonElement,
  phase: 'idle' | 'analyzing' | 'finishing'
): void {
  syncCheckButtonVideoPlayback(button, phase);
}


export function updateAllButtonDisabledStates(): void {
  const checkingIdentity = getCheckingIdentity();
  const onFeedScroll = isFeedScrollPage();

  for (const [media, button] of contentStore.checkButtonsByMedia.entries()) {
    if (!media.isConnected || !button.isConnected) {
      contentStore.checkButtonsByMedia.delete(media);
      continue;
    }

    const mediaIdentity = getMediaContentIdentity(media);
    const shouldDisable = Boolean(checkingIdentity && mediaIdentity !== checkingIdentity);
    const isCheckingThis = Boolean(checkingIdentity && mediaIdentity === checkingIdentity);

    if (onFeedScroll && !isCheckingThis && !isPrimaryFeedVideo(media)) {
      button.disabled = true;
      button.classList.remove('is-disabled');
      button.classList.remove(contentStore.CLASS_CHECK_BUTTON_CHECKING_ACTIVE);
      button.style.display = 'none';
      continue;
    }

    if (onFeedScroll && shouldDisable) {
      button.disabled = true;
      button.classList.remove('is-disabled');
      button.classList.remove(contentStore.CLASS_CHECK_BUTTON_CHECKING_ACTIVE);
      button.style.display = 'none';
      continue;
    }

    button.disabled = shouldDisable;
    button.classList.toggle('is-disabled', shouldDisable);
    button.classList.toggle(
      contentStore.CLASS_CHECK_BUTTON_CHECKING_ACTIVE,
      Boolean(checkingIdentity && mediaIdentity === checkingIdentity)
    );
    if (checkingIdentity && mediaIdentity === checkingIdentity) {
      syncCheckButtonVideo(button, 'analyzing');
    }
  }
}


export function collectVerifiableMedia(): MediaElement[] {
  const all = document.querySelectorAll('video');
  const mediaByContainer = new Map<HTMLElement, MediaElement>();

  for (const node of all) {
    if (!(node instanceof HTMLVideoElement)) {
      continue;
    }

    if (!isCandidate(node)) continue;
    if (!isSelectedPlayingVideo(node)) continue;
    const contentData = extractContentData(node, null);
    if (!contentData) {
      const adapter = getActiveAdapter();
      if (adapter && (adapter.key === 'twitter' || adapter.key === 'tiktok')) {
        console.log(`[ODIN][${adapter.key}] collectVerifiableMedia: video excluded — extractContentData null`, {
          src: node.currentSrc?.slice(0, 80),
          readyState: node.readyState,
          paused: node.paused,
          rect: (() => { const r = node.getBoundingClientRect(); return `${Math.round(r.width)}x${Math.round(r.height)}`; })()
        });
      }
      continue;
    }

    const container = getCheckButtonContainer(node);
    if (!mediaByContainer.has(container)) {
      mediaByContainer.set(container, node);
    }
  }

  return Array.from(mediaByContainer.values());
}


export function syncCheckButtons(): void {
  const verifiable = collectVerifiableMedia();
  const verifiableSet = new Set(verifiable);
  for (const media of verifiable) {
    ensureCheckButton(media);
  }

  for (const [media, button] of contentStore.checkButtonsByMedia.entries()) {
    if (
      !media.isConnected ||
      !button.isConnected ||
      !extractContentData(media, null) ||
      !verifiableSet.has(media)
    ) {
      button.remove();
      contentStore.checkButtonsByMedia.delete(media);
    }
  }

  updateAllButtonDisabledStates();
}

export function overlayRoot(): HTMLDivElement {
  let root = document.getElementById(contentStore.OVERLAY_ID) as HTMLDivElement | null;
  if (!root) {
    root = document.createElement('div');
    root.id = contentStore.OVERLAY_ID;
    root.style.position = 'fixed';
    root.style.left = '0';
    root.style.top = '0';
    root.style.width = '100%';
    root.style.height = '100%';
    root.style.pointerEvents = 'none';
    root.style.zIndex = '2147483646';
    document.documentElement.appendChild(root);
  }
  return root;
}


export function ensureUiElements(): void {
  const root = overlayRoot();

  if (!contentStore.statusDotEl) {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = `${contentStore.CLASS_BADGE} ${contentStore.CLASS_STATUS_DOT}`;
    dot.style.display = 'none';
    dot.innerHTML = `<span class="odin-status-dot-core"></span>`;
    dot.addEventListener('mouseenter', () => {
      if (!contentStore.statusTooltipEl || !contentStore.activeResult || !contentStore.activeMedia) {
        return;
      }
      const normalized = normalizeCardResult(contentStore.activeResult);
      const statusText = normalized.isDeepfake === true ? 'Deepfake' : normalized.isDeepfake === false ? 'Natural' : normalized.label;
      const confidenceText = formatConfidence(normalized.confidence);
      contentStore.statusTooltipEl.innerHTML = [
        `<div class="odin-tooltip-title">${escapeHtml(statusText)}</div>`,
        `<div class="odin-tooltip-sub">${escapeHtml(confidenceText)}</div>`
      ].join('');
      contentStore.statusTooltipEl.style.display = 'block';
      positionStatusTooltip(contentStore.activeMedia, contentStore.statusTooltipEl);
    });
    dot.addEventListener('mouseleave', () => {
      if (contentStore.statusTooltipEl) {
        contentStore.statusTooltipEl.style.display = 'none';
      }
    });
    root.appendChild(dot);
    contentStore.statusDotEl = dot;
  }

  if (!contentStore.statusTooltipEl) {
    const tooltip = document.createElement('div');
    tooltip.className = contentStore.CLASS_STATUS_TOOLTIP;
    tooltip.style.display = 'none';
    root.appendChild(tooltip);
    contentStore.statusTooltipEl = tooltip;
  }
}


export function showCheckButton(media: MediaElement): void {
  const button = ensureCheckButton(media);
  if (!button || !media.isConnected || !isOnScreen(media)) {
    return;
  }

  applyCheckButtonPlacement(media, button);
  button.style.display = 'flex';
}


export function hideAllCheckButtons(): void {
  for (const [media, button] of contentStore.checkButtonsByMedia.entries()) {
    if (!media.isConnected || !button.isConnected) {
      contentStore.checkButtonsByMedia.delete(media);
      continue;
    }
    button.style.display = 'none';
  }
}


export function hideStatusDot(): void {
  if (contentStore.statusDotEl) {
    contentStore.statusDotEl.style.display = 'none';
  }
  if (contentStore.statusTooltipEl) {
    contentStore.statusTooltipEl.style.display = 'none';
  }
}


export function renderBadge(
  media: MediaElement,
  result: VerifyResult,
  showCard = false,
  expectedContentIdentity?: string
): void {
  ensureUiElements();
  if (!contentStore.statusDotEl) {
    return;
  }

  const currentContentIdentity = getMediaContentIdentity(media);
  if (expectedContentIdentity && currentContentIdentity !== expectedContentIdentity) {
    return;
  }

  const normalized = normalizeCardResult(result);
  const isChecking = normalized.isDeepfake === undefined;
  contentStore.statusDotEl.dataset.trustLevel = normalized.trustLevel;
  contentStore.statusDotEl.title = isChecking ? 'Checking in progress' : 'Hover for result details';

  // Apply trust level to the check button so its circle changes color
  const button = contentStore.checkButtonsByMedia.get(media);
  if (button) {
    button.dataset.trustLevel = normalized.trustLevel;
    
    if (isChecking) {
      button.classList.add('is-checking-active');
      button.classList.remove('is-result-ready');
    } else {
      button.classList.remove('is-checking-active');
      button.classList.add('is-result-ready');
    }
    syncCheckButtonVideo(button, isChecking ? 'analyzing' : 'finishing');
  }

  // Keep status dot hidden - we show color only via button circle
  contentStore.statusDotEl.style.display = 'none';
}


export function normalizeCardResult(result: VerifyResult): VerifyResult {
  if (result.isDeepfake === true) {
    return {
      ...result,
      trustLevel: 'red',
      label: 'Deepfake: True',
      reason: result.reason || 'At least one frame batch was deepfake.'
    };
  }

  if (result.isDeepfake === false) {
    return {
      ...result,
      trustLevel: 'green',
      label: 'Natural',
      reason: result.reason || 'Content appears natural'
    };
  }

  if (result.isDeepfake === undefined && result.trustLevel === 'yellow') {
    return {
      ...result,
      trustLevel: 'yellow',
      label: 'Deepfake: Unknown',
      reason: 'No deepfake batch found yet. Verification is still in progress.'
    };
  }

  return result;
}


export function mediaIntersectsViewport(media: MediaElement): boolean {
  const rect = media.getBoundingClientRect();
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.bottom > 0 &&
    rect.right > 0 &&
    rect.top < window.innerHeight &&
    rect.left < window.innerWidth
  );
}


export function positionStatusDot(media: MediaElement, dot: HTMLButtonElement): void {
  if (!media.isConnected) {
    dot.style.display = 'none';
    return;
  }

  const rect = media.getBoundingClientRect();
  
  // Calculate position, clamping to viewport to keep dot visible
  let left = rect.right - 40;
  let top = rect.top + 8;
  
  // Clamp to viewport bounds
  left = Math.max(Math.min(left, window.innerWidth - 40), 4);
  top = Math.max(Math.min(top, window.innerHeight - 40), 4);

  dot.style.display = 'block';
  setFixedTranslate(dot, left, top);
}


export function positionStatusTooltip(media: MediaElement, tooltip: HTMLDivElement): void {
  if (!media.isConnected) {
    tooltip.style.display = 'none';
    return;
  }

  const rect = media.getBoundingClientRect();
  const tooltipWidth = 170;
  let left = rect.right - tooltipWidth - 8;
  let top = rect.top + 44;
  
  // Clamp to viewport bounds
  left = Math.max(Math.min(left, window.innerWidth - tooltipWidth - 4), 4);
  top = Math.max(Math.min(top, window.innerHeight - 100), 4);

  setFixedTranslate(tooltip, left, top);
}


export function clearAllBadges(): void {
  stopShortsScanSession('clear-ui');
  clearAllSeekbarMarkers();
  disposeAnalysisPill();

  const root = document.getElementById(contentStore.OVERLAY_ID);
  if (root) {
    root.remove();
  }
  for (const button of contentStore.checkButtonsByMedia.values()) {
    button.remove();
  }
  contentStore.checkButtonsByMedia.clear();
  contentStore.statusDotEl = null;
  contentStore.statusTooltipEl = null;
  contentStore.verificationByIdentity.clear();
  contentStore.activeMedia = null;
  contentStore.activeResult = null;
  contentStore.isCheckingActive = false;
  contentStore.activeMediaContentIdentity = null;
}

export function scheduleReposition(): void {
  if (contentStore.rafId !== null) {
    return;
  }

  contentStore.rafId = window.requestAnimationFrame(() => {
    contentStore.rafId = null;

    pruneVerificationState();
    syncActiveStateFromVisibleMedia();

    syncAnalysisStatusPill({
      enabled: contentStore.extensionEnabled,
      checking: contentStore.isCheckingActive,
      media: contentStore.activeMedia && isMediaVisible(contentStore.activeMedia) ? contentStore.activeMedia : null
    });

    if (contentStore.activeMedia && contentStore.activeResult && contentStore.statusDotEl && contentStore.extensionEnabled && isMediaVisible(contentStore.activeMedia)) {
      renderBadge(contentStore.activeMedia, contentStore.activeResult, true, contentStore.activeMediaContentIdentity ?? undefined);
      if (contentStore.statusTooltipEl?.style.display === 'block') {
        positionStatusTooltip(contentStore.activeMedia, contentStore.statusTooltipEl);
      }
    } else if (contentStore.statusDotEl) {
      contentStore.statusDotEl.style.display = 'none';
      if (contentStore.statusTooltipEl) {
        contentStore.statusTooltipEl.style.display = 'none';
      }
    }

    if (contentStore.extensionEnabled) {
      refreshCheckButtonVisibilityOnScroll();
    }

    const adapter = getActiveAdapter();
    if (adapter?.isFeedScrollPage()) {
      setSeekbarHintElement(adapter.findVisibleFeedVideo());
    }

    const pageVideoId =
      resolveSeekbarVideoId() ??
      (isFeedScrollPage()
        ? null
        : contentStore.activeFrameCaptureSession?.metadata.video_id ??
          contentStore.shortsScanSession.currentVideoId ??
          null);
    updateSeekbarOverlay(pageVideoId, contentStore.extensionEnabled);
  });
}


export function injectStyles(): void {
  if (document.getElementById('odin-style')) {
    return;
  }

  const style = document.createElement('style');
  style.id = 'odin-style';
  style.textContent = `
    .odin-check-button {
      position: fixed;
      left: 0;
      top: 0;
      display: none;
      pointer-events: auto;
      border: 0;
      border-radius: 50%;
      width: 52px;
      height: 52px;
      padding: 0;
      background: transparent;
      cursor: pointer;
      filter: drop-shadow(0 8px 18px rgba(0, 0, 0, 0.18));
      align-items: center;
      justify-content: center;
      overflow: visible;
      z-index: 2147483647;
      will-change: transform;
    }

    .odin-check-icon-shell {
      position: relative;
      display: block;
      width: 52px;
      height: 52px;
      border-radius: 50%;
      overflow: hidden;
      background: transparent;
      pointer-events: none;
    }

    .odin-check-icon-shell img,
    .odin-check-icon-shell video {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: contain;
      pointer-events: none;
      background: transparent;
    }

    .odin-check-icon-shell video {
      opacity: 0;
      visibility: hidden;
    }

    .odin-check-button.is-video-active .odin-check-icon-shell video {
      opacity: 1;
      visibility: visible;
    }

    .odin-check-button.is-video-active .odin-check-icon-shell img {
      opacity: 0;
      visibility: hidden;
    }

    .odin-check-button.is-disabled {
      opacity: 0.45;
      cursor: not-allowed;
      filter: grayscale(0.5) drop-shadow(0 8px 18px rgba(0, 0, 0, 0.18));
    }

    .odin-check-button.is-checking-active {
      cursor: progress;
    }

    .odin-check-button.is-result-ready::after {
      content: '';
      position: absolute;
      inset: -2px;
      border-radius: 50%;
      border: 2px solid;
      background: transparent;
      pointer-events: none;
      animation: none;
    }

    .odin-check-button.is-result-ready[data-trust-level="green"]::after {
      border-color: #16a34a;
    }

    .odin-check-button.is-result-ready[data-trust-level="red"]::after {
      border-color: #dc2626;
    }

    .odin-check-button.is-result-ready[data-trust-level="yellow"]::after {
      border-color: #f59e0b;
    }

    .odin-check-button.is-result-ready[data-trust-level="gray"]::after {
      border-color: #64748b;
    }

    .odin-status-dot {
      position: fixed;
      display: none;
      pointer-events: auto;
      width: 30px;
      height: 30px;
      border: 2px solid #cbd5e1;
      border-radius: 50%;
      padding: 3px;
      background: transparent;
      cursor: default;
      box-shadow: 0 8px 18px rgba(0, 0, 0, 0.24);
    }

    .odin-status-dot-core {
      width: 100%;
      height: 100%;
      border-radius: 50%;
      background: transparent;
    }

    .odin-status-dot[data-trust-level="green"] {
      border-color: #16a34a;
    }

    .odin-status-dot[data-trust-level="red"] {
      border-color: #dc2626;
    }

    .odin-status-dot[data-trust-level="yellow"] {
      border-color: #f59e0b;
    }

    .odin-status-dot[data-trust-level="gray"] {
      border-color: #64748b;
    }

    .odin-status-tooltip {
      position: fixed;
      display: none;
      min-width: 128px;
      max-width: 170px;
      border-radius: 10px;
      background: rgba(15, 23, 42, 0.96);
      color: #f8fafc;
      padding: 8px 10px;
      font-family: "Avenir Next", "Segoe UI", sans-serif;
      line-height: 1.2;
      box-shadow: 0 8px 24px rgba(2, 6, 23, 0.35);
      pointer-events: none;
      z-index: 2147483647;
    }

    .odin-tooltip-title {
      font-size: 12px;
      font-weight: 700;
      margin-bottom: 2px;
    }

    .odin-status-tooltip[data-trust-level="green"] .odin-tooltip-title {
      color: #16a34a;
    }

    .odin-status-tooltip[data-trust-level="red"] .odin-tooltip-title {
      color: #dc2626;
    }

    .odin-status-tooltip[data-trust-level="yellow"] .odin-tooltip-title {
      color: #f59e0b;
    }

    .odin-status-tooltip[data-trust-level="gray"] .odin-tooltip-title {
      color: #64748b;
    }

    .odin-tooltip-sub {
      font-size: 11px;
      opacity: 0.92;
    }
  `;
  document.documentElement.appendChild(style);
}


export function showStatusDot(media: MediaElement): void {
  ensureUiElements();
  if (!contentStore.statusDotEl || !contentStore.activeResult) {
    return;
  }

  renderBadge(media, contentStore.activeResult, true, contentStore.activeMediaContentIdentity ?? undefined);
}


export function formatConfidence(confidence: number | undefined): string {
  if (typeof confidence !== 'number' || Number.isNaN(confidence)) {
    return 'Confidence: N/A';
  }

  const normalized = confidence > 1 ? confidence : confidence * 100;
  const bounded = Math.max(0, Math.min(100, normalized));
  return `Confidence: ${bounded.toFixed(1)}%`;
}


export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
