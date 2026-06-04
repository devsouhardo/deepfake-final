import type {
  AudioAnalysisRequestMessage,
  CapturedFrame,
  CheckFirstRecord,
  CheckStartServiceResponse,
  CheckedRange,
  FrameMarker,
  Platform,
  RuntimeMessage,
  VerifyMediaMessage,
  VerifyResult,
  VideoFramesBatchMessage,
  VideoMetadataMessage,
  VideoMetadataPayload
} from '../shared/types';
import {
  addProcessingBatch,
  clearAllSeekbarMarkers,
  mergeSeekbarMarkers,
  mergeSeekbarRanges,
  removeProcessingBatch,
  setSeekbarHintElement,
  updateSeekbarOverlay
} from './seekbar-markers';
import {
  disposeAnalysisPill,
  formatAgentBatchPillFact,
  pushAnalysisPillFact,
  resetAnalysisPillSession,
  syncAnalysisStatusPill
} from './analysis-status-pill';
import { buildVideoUuid, getActiveAdapter, getAdapter } from './platforms';

type MediaElement = HTMLImageElement | HTMLVideoElement;
type VerificationStatus = 'checking' | 'done' | 'error';

type VerificationIdentityState = {
  status: VerificationStatus;
  result: VerifyResult;
  startedAt: number;
  updatedAt: number;
  requestId: number;
  lastMediaRef: MediaElement | null;
};

type VideoFramesBatchRuntimeResponse = {
  ok?: boolean;
  received?: number;
  aggregate?: VerifyResult;
  error?: string;
  frameMarkers?: FrameMarker[];
  agent?: {
    batch_index: number;
    batch_verdict: string;
    confidence?: number;
  };
};

const OVERLAY_ID = 'veri-real-overlay-root';
const CLASS_BADGE = 'veri-real-badge';
const CLASS_CHECK_BUTTON = 'veri-real-check-button';
const CLASS_STATUS_DOT = 'veri-real-status-dot';
const CLASS_STATUS_TOOLTIP = 'veri-real-status-tooltip';
const CLASS_CHECK_BUTTON_CHECKING_ACTIVE = 'is-checking-active';
const VERIFY_MIN_INTERVAL_MS = 3000;
const MAX_CONCURRENT_VERIFICATIONS = 3;
const MAX_FRAME_DATA_URL_CHARS = 2_000_000;
const BACKGROUND_RESPONSE_TIMEOUT_MS = 130_000;
const VERIFICATION_TTL_MS = 10 * 60 * 1000;
const MAX_VERIFICATION_IDENTITIES = 50;
const FRAME_BATCH_SIZE = 20;
const USE_BACKEND_ORCHESTRATOR = (import.meta.env.VITE_BACKEND_BASE ?? '').trim().length > 0;
const ONBOARDING_URL =
  import.meta.env.VITE_ONBOARDING_URL ?? 'http://localhost:3000/onboarding';
const FRAME_CAPTURE_FPS = 4;
const FRAME_CAPTURE_INTERVAL_MS = 1000 / FRAME_CAPTURE_FPS;
const FRAME_CAPTURE_WIDTH = 270;
const FRAME_CAPTURE_HEIGHT = 480;
const FRAME_CAPTURE_JPEG_QUALITY = 0.82;
const SHORTS_SCROLL_SCAN_DEBOUNCE_MS = 450;
const SHORTS_RESTART_THRESHOLD_SECONDS = 2;

let extensionEnabled = true;
let nextId = 1;
let inFlightVerifications = 0;
let hoveredMedia: MediaElement | null = null;
let lastPointerTarget: Element | null = null;
let cardMedia: MediaElement | null = null;
let extensionContextInvalid = false;
let contextRecoveryAttempts = 0;
const MAX_CONTEXT_RECOVERY_ATTEMPTS = 3;

const checkButtonsByMedia = new Map<MediaElement, HTMLButtonElement>();
let statusDotEl: HTMLButtonElement | null = null;
let statusTooltipEl: HTMLDivElement | null = null;
let activeMedia: MediaElement | null = null;
let activeResult: VerifyResult | null = null;
let isCheckingActive = false;
let activeMediaContentIdentity: string | null = null;
let nextVerificationRequestId = 1;
let lastScrollY = window.scrollY;
const verificationByIdentity = new Map<string, VerificationIdentityState>();
const verificationState = new WeakMap<
  MediaElement,
  {
    lastSignature: string;
    lastCheckedAt: number;
    inFlight: boolean;
  }
>();

type FrameCaptureSession = {
  scanId: string;
  sessionKey: string;
  contentIdentity: string;
  platform: Platform;
  media: HTMLVideoElement;
  metadata: VideoMetadataPayload;
  startedAtMs: number;
  sequence: number;
  batchIndex: number;
  capturedFrames: CapturedFrame[];
  pendingFrames: CapturedFrame[];
  captureTimerId: number | null;
  flushTimerId: number | null;
  inFlight: boolean;
  sendAuthorized: boolean;
  captureComplete: boolean;
  stopped: boolean;
};

type ShortsScanSession = {
  active: boolean;
  startedByUser: boolean;
  platform: Platform | null;
  currentVideoId: string | null;
  currentScanId: string | null;
  scrollTimerId: number | null;
  restarting: boolean;
  sendAuthorized: boolean;
};

type AudioCaptureSession = {
  scanId: string;
  videoId: string;
  platform: Platform;
  mediaRecorder: MediaRecorder;
  chunks: Blob[];
  mimeType: string;
  startedAt: number;
  stopped: boolean;
  analysisStarted: boolean;
};

let activeFrameCaptureSession: FrameCaptureSession | null = null;
let activeAudioCaptureSession: AudioCaptureSession | null = null;
const shortsScanSession: ShortsScanSession = {
  active: false,
  startedByUser: false,
  platform: null,
  currentVideoId: null,
  currentScanId: null,
  scrollTimerId: null,
  restarting: false,
  sendAuthorized: false
};
let regularVideoScanState: {
  currentVideoId: string | null;
  scanTriggered: boolean;
} = { currentVideoId: null, scanTriggered: false };
const completedFrameCaptureKeys = new Map<
  string,
  {
    completedAt: string;
    metadata: VideoMetadataPayload;
  }
>();

function normalizeDurationSeconds(durationSeconds: number): number | null {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return null;
  }

  return Number(durationSeconds.toFixed(1));
}

function getVideoTotalSeconds(durationSeconds: number): number {
  return Math.max(1, Math.round(durationSeconds));
}

function scheduleNextCapture(session: FrameCaptureSession, delayMs = FRAME_CAPTURE_INTERVAL_MS): void {
  if (activeFrameCaptureSession !== session || session.stopped || session.captureComplete) {
    return;
  }

  if (session.captureTimerId !== null) {
    window.clearTimeout(session.captureTimerId);
  }

  session.captureTimerId = window.setTimeout(() => {
    session.captureTimerId = null;
    void captureFrameTick(session, performance.now());
  }, delayMs);
}

function getFrameCaptureCompletionKey(metadata: VideoMetadataPayload): string | null {
  const normalizedDuration = normalizeDurationSeconds(metadata.duration_seconds);
  if (normalizedDuration === null) {
    return null;
  }

  return `${metadata.platform}:${metadata.video_id}:${normalizedDuration}`;
}

function isFrameCaptureAlreadyCompleted(metadata: VideoMetadataPayload): boolean {
  const completionKey = getFrameCaptureCompletionKey(metadata);
  return completionKey ? completedFrameCaptureKeys.has(completionKey) : false;
}

function markFrameCaptureCompleted(metadata: VideoMetadataPayload): void {
  const completionKey = getFrameCaptureCompletionKey(metadata);
  if (!completionKey || completedFrameCaptureKeys.has(completionKey)) {
    return;
  }

  completedFrameCaptureKeys.set(completionKey, {
    completedAt: new Date().toISOString(),
    metadata
  });

  console.log('[VERI-Real] Marked video capture complete:', {
    video_id: metadata.video_id,
    duration_seconds: metadata.duration_seconds,
    completion_key: completionKey
  });
}

function releaseRegularVideoScanTrigger(videoId: string): void {
  if (regularVideoScanState.currentVideoId === videoId) {
    regularVideoScanState.scanTriggered = false;
  }
}

function hasPendingAudioAnalysis(session: FrameCaptureSession): boolean {
  return (
    activeAudioCaptureSession?.scanId === session.scanId &&
    !activeAudioCaptureSession.stopped &&
    !activeAudioCaptureSession.analysisStarted
  );
}

function setAudioProcessingState(session: FrameCaptureSession): void {
  const contentIdentity = session.contentIdentity;
  const current = verificationByIdentity.get(contentIdentity);
  upsertIdentityState(contentIdentity, {
    status: 'checking',
    result: {
      trustLevel: 'yellow',
      label: 'Checking',
      reason: 'Visual scan done. Audio analysis in progress.',
      source: 'audio',
      isDeepfake: undefined
    },
    startedAt: current?.startedAt ?? Date.now(),
    requestId: current?.requestId ?? nextVerificationRequestId++,
    lastMediaRef: session.media
  });
  syncActiveStateFromVisibleMedia(contentIdentity);
  updateAllButtonDisabledStates();
  scheduleReposition();
}

function getRemainingDurationMs(media: HTMLVideoElement): number | null {
  if (!Number.isFinite(media.duration) || media.duration <= 0) {
    return null;
  }

  const remainingSeconds = media.duration - media.currentTime;
  if (!Number.isFinite(remainingSeconds)) {
    return null;
  }

  return Math.max(0, Math.round(remainingSeconds * 1000));
}

function isNearMediaEnd(media: HTMLVideoElement, thresholdSeconds = 1): boolean {
  const remainingMs = getRemainingDurationMs(media);
  if (remainingMs === null) {
    return false;
  }

  return remainingMs <= thresholdSeconds * 1000;
}

function hasChromeStorageApi(): boolean {
  return (
    typeof chrome !== 'undefined' &&
    typeof chrome.storage !== 'undefined' &&
    typeof chrome.storage.sync !== 'undefined' &&
    typeof chrome.storage.onChanged !== 'undefined'
  );
}

function hasChromeRuntimeApi(): boolean {
  return (
    typeof chrome !== 'undefined' &&
    typeof chrome.runtime !== 'undefined' &&
    typeof chrome.runtime.id === 'string'
  );
}

bootstrap().catch((err) => {
  console.warn('[VERI-Real] bootstrap failed:', err);
});

async function bootstrap(): Promise<void> {
  console.log('[VERI-Real] Extension initializing on:', window.location.href);

  if (!hasChromeStorageApi() || !hasChromeRuntimeApi()) {
    console.warn('[VERI-Real] Chrome extension APIs are unavailable in this context.');
    return;
  }

  injectStyles();
  ensureUiElements();
  await hydrateEnabledState();
  console.log('[VERI-Real] Extension enabled state:', extensionEnabled);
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
      if (shortsScanSession.active) {
        scheduleShortsScrollRestart();
      } else if (
        !isMainVideoPage() &&
        activeFrameCaptureSession &&
        !activeFrameCaptureSession.stopped &&
        activeFrameCaptureSession.platform === 'youtube' &&
        currentScrollY > lastScrollY
      ) {
        // YouTube only: scrolling away from a non-watch page ends the scan.
        // Twitter/TikTok feed scrolling is normal — do not stop there.
        void flushCapturedFrames(activeFrameCaptureSession, { final: true }).finally(() => {
          stopFrameCaptureSession('scroll-down');
        });
      }
      lastScrollY = currentScrollY;

      // Don't completely reset hoveredMedia; instead update it based on current mouse position
      // This ensures the check button stays accessible when scrolling to new content
      updateUiVisibility();
      scheduleReposition();
    },
    true
  );
  window.addEventListener('resize', () => {
    hoveredMedia = null;
    lastPointerTarget = null;
    updateUiVisibility();
    scheduleReposition();
  });
  window.addEventListener('mousemove', handlePointerMove, { passive: true });
  window.addEventListener('mouseleave', () => {
    hoveredMedia = null;
    lastPointerTarget = null;
    updateUiVisibility();
    scheduleReposition();
  });

  window.addEventListener('yt-navigate-finish', () => {
    if (extensionEnabled) {
      regularVideoScanState.currentVideoId = null;
      regularVideoScanState.scanTriggered = false;
      void reconcileRegularVideoScan();
    }
  });

  setInterval(() => {
    if (extensionEnabled) {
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
      extensionEnabled = Boolean(changes.veriRealEnabled.newValue);
    }

    if (extensionEnabled) {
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

async function hydrateEnabledState(): Promise<void> {
  if (!hasChromeStorageApi()) {
    extensionEnabled = true;
    return;
  }

  const state = await chrome.storage.sync.get('veriRealEnabled');
  extensionEnabled = state.veriRealEnabled !== false;
}

function updateUiVisibility(): void {
  if (!extensionEnabled) {
    hideAllCheckButtons();
    hideStatusDot();
    syncAnalysisStatusPill({ enabled: false, checking: false, media: null });
    return;
  }

  void ensureShortsBufferingForVisibleVideo();

  // Check if hoveredMedia is still valid (connected and on screen)
  if (hoveredMedia && (!hoveredMedia.isConnected || !isCandidate(hoveredMedia) || !isOnScreen(hoveredMedia))) {
    hoveredMedia = null;
    lastPointerTarget = null;
  }

  pruneVerificationState();
  syncActiveStateFromVisibleMedia();

  syncCheckButtons();

  for (const [media, button] of checkButtonsByMedia.entries()) {
    if (!media.isConnected || !button.isConnected || !extractContentData(media)) {
      continue;
    }

    if (isOnScreen(media)) {
      showCheckButton(media);
    } else {
      button.style.display = 'none';
    }
  }

  syncAnalysisStatusPill({
    enabled: extensionEnabled,
    checking: isCheckingActive,
    media: activeMedia && isMediaVisible(activeMedia) ? activeMedia : null
  });
}

function isMediaVisible(media: MediaElement): boolean {
  return media.isConnected && isCandidate(media) && isOnScreen(media);
}

function isCandidate(media: MediaElement): boolean {
  const rect = media.getBoundingClientRect();
  return rect.width >= 48 && rect.height >= 48;
}

function isOnScreen(media: MediaElement): boolean {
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

// function getMediaUrl(media: MediaElement): string | null {
//   if (media instanceof HTMLImageElement) {
//     return media.currentSrc || media.src || null;
//   }

//   return media.currentSrc || media.src || media.poster || null;
// }
function getMediaUrl(media: MediaElement): string | null {
  // .currentSrc is the 'truth' for what is actually rendered/playing
  const activeUrl = media.currentSrc || media.src;

  if (media instanceof HTMLVideoElement) {
    // If no active source, try the first child <source> tag or the poster
    if (!activeUrl) {
      const sourceTag = media.querySelector('source');
      return sourceTag?.src || media.poster || null;
    }
  }

  return activeUrl || null;
}

function getMediaContentIdentity(media: MediaElement): string {
  const mediaUrl = normalizeUrl(getMediaUrl(media) ?? '');
  const extracted = extractContentData(media)?.url ?? '';
  const pageUrl = normalizeUrl(window.location.href);
  return `${media.tagName.toLowerCase()}|${mediaUrl}|${extracted}|${pageUrl}`;
}

function isFeedScrollPage(): boolean {
  return getActiveAdapter()?.isFeedScrollPage() ?? false;
}

function isMainVideoPage(): boolean {
  return getActiveAdapter()?.isMainVideoPage() ?? false;
}

function findMainPlayerVideoElement(): HTMLVideoElement | null {
  return getActiveAdapter()?.findMainVideoElement() ?? null;
}

function isFeedScrollVideo(media: MediaElement): media is HTMLVideoElement {
  if (!(media instanceof HTMLVideoElement)) return false;
  const adapter = getActiveAdapter();
  if (!adapter || !adapter.isFeedScrollPage()) return false;
  const extracted = extractContentData(media);
  return extracted?.platform === adapter.key;
}

function currentPageVideoId(): string | null {
  return getActiveAdapter()?.videoIdFromUrl(window.location.href) ?? null;
}

function hasAnyCheckingVerification(): boolean {
  for (const state of verificationByIdentity.values()) {
    if (state.status === 'checking') {
      return true;
    }
  }
  return false;
}

function getCheckingIdentity(): string | null {
  if (shortsScanSession.active && shortsScanSession.sendAuthorized) {
    return activeFrameCaptureSession?.contentIdentity ?? null;
  }

  for (const [identity, state] of verificationByIdentity.entries()) {
    if (state.status === 'checking') {
      return identity;
    }
  }

  return null;
}

function pickVisibleMediaForIdentity(identity: string): MediaElement | null {
  if (hoveredMedia && isMediaVisible(hoveredMedia) && getMediaContentIdentity(hoveredMedia) === identity) {
    return hoveredMedia;
  }

  if (activeMedia && isMediaVisible(activeMedia) && getMediaContentIdentity(activeMedia) === identity) {
    return activeMedia;
  }

  const mediaNodes = collectVerifiableMedia();
  for (const media of mediaNodes) {
    if (!isMediaVisible(media)) {
      continue;
    }
    if (getMediaContentIdentity(media) === identity) {
      return media;
    }
  }

  return null;
}

function syncActiveStateFromVisibleMedia(preferredIdentity?: string): void {
  const hoveredIdentity =
    hoveredMedia && isMediaVisible(hoveredMedia) ? getMediaContentIdentity(hoveredMedia) : null;
  let targetIdentity = preferredIdentity ?? activeMediaContentIdentity;

  if (!targetIdentity || !verificationByIdentity.has(targetIdentity)) {
    targetIdentity = hoveredIdentity && verificationByIdentity.has(hoveredIdentity) ? hoveredIdentity : null;
  }

  if (!targetIdentity) {
    activeMedia = null;
    activeResult = null;
    activeMediaContentIdentity = null;
    isCheckingActive = false;
    hideStatusDot();
    return;
  }

  const identityState = verificationByIdentity.get(targetIdentity);
  if (!identityState) {
    activeMedia = null;
    activeResult = null;
    activeMediaContentIdentity = null;
    isCheckingActive = false;
    hideStatusDot();
    return;
  }

  activeMediaContentIdentity = targetIdentity;
  activeResult = identityState.result;
  isCheckingActive = identityState.status === 'checking';
  const targetMedia = pickVisibleMediaForIdentity(targetIdentity);
  activeMedia = targetMedia;

  if (targetMedia && isMediaVisible(targetMedia)) {
    showStatusDot(targetMedia);
  } else {
    hideStatusDot();
  }
}

function upsertIdentityState(
  identity: string,
  update: Omit<VerificationIdentityState, 'updatedAt'>
): VerificationIdentityState {
  const nextState: VerificationIdentityState = {
    ...update,
    updatedAt: Date.now()
  };
  verificationByIdentity.set(identity, nextState);
  pruneVerificationState();
  return nextState;
}

/** Show checking UI immediately (button spinner, disabled other videos) before async work. */
function beginCheckingForMedia(
  media: MediaElement,
  contentIdentity: string,
  reason = 'Preparing verification…'
): number {
  const requestId = nextVerificationRequestId++;
  const pending = normalizeCardResult({
    trustLevel: 'yellow',
    label: 'Checking',
    reason,
    source: 'extension'
  });
  upsertIdentityState(contentIdentity, {
    status: 'checking',
    result: pending,
    startedAt: Date.now(),
    requestId,
    lastMediaRef: media
  });
  resetAnalysisPillSession();
  pushAnalysisPillFact('Queued for verification…');
  syncActiveStateFromVisibleMedia(contentIdentity);
  renderBadge(media, pending, false, contentIdentity);
  updateAllButtonDisabledStates();
  syncAnalysisStatusPill({
    enabled: extensionEnabled,
    checking: true,
    media: isMediaVisible(media) ? media : null
  });
  scheduleReposition();
  return requestId;
}

function pruneVerificationState(): void {
  const now = Date.now();
  for (const [identity, state] of verificationByIdentity.entries()) {
    if (now - state.updatedAt > VERIFICATION_TTL_MS) {
      verificationByIdentity.delete(identity);
      if (activeMediaContentIdentity === identity) {
        activeMedia = null;
        activeResult = null;
        activeMediaContentIdentity = null;
        isCheckingActive = false;
      }
    }
  }

  while (verificationByIdentity.size > MAX_VERIFICATION_IDENTITIES) {
    let oldestIdentity: string | null = null;
    let oldestUpdatedAt = Number.POSITIVE_INFINITY;
    for (const [identity, state] of verificationByIdentity.entries()) {
      if (state.updatedAt < oldestUpdatedAt) {
        oldestUpdatedAt = state.updatedAt;
        oldestIdentity = identity;
      }
    }
    if (!oldestIdentity) {
      break;
    }
    verificationByIdentity.delete(oldestIdentity);
  }
}

function resetActiveVerificationState(): void {
  activeMedia = null;
  activeResult = null;
  isCheckingActive = false;
  activeMediaContentIdentity = null;
  hideStatusDot();
}

async function verifyMedia(
  media: MediaElement,
  mediaUrl: string,
  frameDataUrl: string | null,
  signature: string,
  extracted: { url: string; platform: Platform } | null,
  contentIdentity: string,
  requestId: number
): Promise<void> {
  const mediaId = String(nextId++);

  const message: VerifyMediaMessage = {
    type: 'VERIFY_MEDIA',
    payload: {
      mediaId,
      mediaUrl,
      effectiveUrl:
        media instanceof HTMLVideoElement && isSupportedAiVideoPage(window.location.href)
          ? window.location.href
          : undefined,
      contentUrl: extracted?.url,
      platform: extracted?.platform,
      frameDataUrl: frameDataUrl ?? undefined,
      signature,
      mediaType: media instanceof HTMLImageElement ? 'img' : 'video',
      pageUrl: window.location.href
    }
  };

  const result = await sendVerifyMessage(message);

  const current = verificationByIdentity.get(contentIdentity);
  if (!current || current.requestId !== requestId || current.status !== 'checking') {
    return;
  }

  const normalized = normalizeCardResult(result);
  upsertIdentityState(contentIdentity, {
    status: normalized.isDeepfake === undefined ? 'checking' : 'done',
    result: normalized,
    startedAt: current.startedAt,
    requestId,
    lastMediaRef: media
  });
  syncActiveStateFromVisibleMedia(contentIdentity);
}

type CheckFirstLookupResponse = {
  ok?: boolean;
  found?: boolean;
  record?: CheckFirstRecord;
  verifyResult?: VerifyResult;
  error?: string;
  video_uuid?: string;
};

type CheckStartOutcome = 'gated' | 'skipped' | CheckFirstLookupResponse | null;

function openOnboardingUrl(): void {
  try {
    const url = new URL(ONBOARDING_URL);
    url.searchParams.set('source', 'extension');
    window.open(url.toString(), '_blank', 'noopener,noreferrer');
  } catch (err) {
    console.warn('[VERI-Real] Failed to open onboarding URL:', err);
  }
}

function isGateErrorResponse(
  response: unknown
): response is { ok: false; gate: true; code: string; message?: string } {
  return (
    !!response &&
    typeof response === 'object' &&
    (response as { gate?: boolean }).gate === true
  );
}

function responseVideoUuidMatches(
  expectedUuid: string,
  response: { video_uuid?: string; record?: CheckFirstRecord }
): boolean {
  const received = response.video_uuid ?? response.record?.video_uuid;
  if (!received) {
    return true;
  }
  return received === expectedUuid;
}

async function requestCheckStart(
  media: HTMLVideoElement,
  metadata: VideoMetadataPayload,
  platform: Platform
): Promise<CheckStartOutcome> {
  if (!hasChromeRuntimeApi()) {
    return null;
  }

  const videoUuid = buildVideoUuid(platform, metadata.video_id);
  try {
    const response = (await chrome.runtime.sendMessage({
      type: 'CHECK_START',
      payload: {
        video_uuid: videoUuid,
        url: metadata.url,
        channel_id: metadata.channel_name ?? undefined,
        platform_name: getAdapter(platform).displayName,
        video_length_seconds: getVideoTotalSeconds(metadata.duration_seconds),
        current_timestamp_seconds: Number(media.currentTime.toFixed(3))
      }
    })) as CheckStartServiceResponse & CheckFirstLookupResponse;

    if (isGateErrorResponse(response)) {
      openOnboardingUrl();
      pushAnalysisPillFact('Complete setup in the browser tab to continue checking.');
      return 'gated';
    }

    if (!response || response.ok === false) {
      if ((response as { skipped?: boolean } | null)?.skipped) {
        return 'skipped';
      }
      return null;
    }

    if (!responseVideoUuidMatches(videoUuid, response)) {
      console.warn('[VERI-Real] Ignoring check/start response for mismatched video_uuid', {
        expected: videoUuid,
        received: response.video_uuid ?? response.record?.video_uuid
      });
      return null;
    }

    return {
      ok: true,
      found: response.found,
      record: response.record,
      verifyResult: response.verifyResult,
      video_uuid: videoUuid
    };
  } catch (err) {
    console.warn('[VERI-Real] check/start skipped:', err);
    return null;
  }
}


async function lookupCheckFirstFromBackend(
  metadata: VideoMetadataPayload,
  platform: Platform = 'youtube'
): Promise<CheckFirstLookupResponse | null> {
  if (!hasChromeRuntimeApi()) {
    return null;
  }
  const videoUuid = buildVideoUuid(platform, metadata.video_id);
  try {
    const response = (await chrome.runtime.sendMessage({
      type: 'CHECK_FIRST_LOOKUP',
      payload: { video_uuid: videoUuid, url: metadata.url }
    })) as CheckFirstLookupResponse;

    if (response?.record && !responseVideoUuidMatches(videoUuid, response)) {
      console.warn('[VERI-Real] Ignoring check_first lookup for mismatched video_uuid', {
        expected: videoUuid,
        received: response.record.video_uuid
      });
      return null;
    }

    return response;
  } catch (err) {
    console.warn('[VERI-Real] check_first lookup skipped:', err);
    return null;
  }
}

function applyCheckFirstCachedState(
  media: HTMLVideoElement,
  metadata: VideoMetadataPayload,
  contentIdentity: string,
  lookup: CheckFirstLookupResponse
): void {
  const verifyResult = lookup.verifyResult;
  if (!verifyResult) {
    return;
  }

  const normalized = normalizeCardResult(verifyResult);
  upsertIdentityState(contentIdentity, {
    status: 'done',
    result: normalized,
    startedAt: Date.now(),
    requestId: nextVerificationRequestId,
    lastMediaRef: media
  });
  syncActiveStateFromVisibleMedia(contentIdentity);

  const durationHint = metadata.duration_seconds;
  const record = lookup.record;
  if (record?.checked_ranges?.length) {
    mergeSeekbarRanges(
      metadata.video_id,
      record.checked_ranges.map((r) => ({ kind: 'authentic' as const, start_seconds: r.start_seconds, end_seconds: r.end_seconds })),
      durationHint
    );
    updateSeekbarOverlay(metadata.video_id, extensionEnabled);
  }
  if (
    record?.final_status === 'Deepfake' &&
    record.deepfake_found_at_second != null &&
    Number.isFinite(record.deepfake_found_at_second)
  ) {
    mergeSeekbarMarkers(
      metadata.video_id,
      [{ timestamp_seconds: record.deepfake_found_at_second, kind: 'deepfake' }],
      durationHint
    );
    updateSeekbarOverlay(metadata.video_id, extensionEnabled);
  }
}

async function maybeVerifyMedia(media: MediaElement, force = false): Promise<void> {
  if (extensionContextInvalid && contextRecoveryAttempts >= MAX_CONTEXT_RECOVERY_ATTEMPTS) {
    console.warn('[VERI-Real] Extension context invalid, recovery attempts exhausted');
    return;
  }

  if (inFlightVerifications >= MAX_CONCURRENT_VERIFICATIONS) {
    console.warn('[VERI-Real] Max concurrent verifications reached');
    return;
  }

  const contentIdentity = getMediaContentIdentity(media);
  let activeCheckRequestId: number | null = null;
  if (force) {
    activeCheckRequestId = beginCheckingForMedia(media, contentIdentity);
  }

  const mediaUrl = getMediaUrl(media) ?? '';
  const frameDataUrl = await captureFrameDataUrl(media);
  const extracted = extractContentData(media);

  if (isFeedScrollVideo(media)) {
    await startShortsScanForMedia(media, {
      userInitiated: true,
      authorizeSending: true,
      reason: 'button-click'
    });
    return;
  }

  const adapter = getActiveAdapter();
  if (media instanceof HTMLVideoElement && adapter && extracted?.platform === adapter.key) {
    const metadata = adapter.extractMetadata(media);
    if (metadata) {
      if (
        activeFrameCaptureSession?.metadata.video_id === metadata.video_id &&
        !activeFrameCaptureSession.stopped &&
        !activeFrameCaptureSession.sendAuthorized
      ) {
        await authorizeRegularVideoFrameSending(activeFrameCaptureSession, media, metadata);
        return;
      }

      void sendVideoMetadataMessage(metadata);

      if (USE_BACKEND_ORCHESTRATOR) {
        const startOutcome = await requestCheckStart(media, metadata, adapter.key);
        if (startOutcome === 'gated') {
          upsertIdentityState(contentIdentity, {
            status: 'error',
            result: {
              trustLevel: 'gray',
              label: 'Setup required',
              reason: 'Sign in and complete onboarding to check videos.',
              source: 'account-gate'
            },
            startedAt: Date.now(),
            requestId: nextVerificationRequestId,
            lastMediaRef: media
          });
          syncActiveStateFromVisibleMedia(contentIdentity);
          return;
        }

        if (startOutcome && startOutcome !== 'skipped') {
          if (startOutcome.found && startOutcome.verifyResult) {
            applyCheckFirstCachedState(media, metadata, contentIdentity, startOutcome);
            if (startOutcome.verifyResult.skipFrameCapture) {
              markFrameCaptureCompleted(metadata);
              pushAnalysisPillFact('Loaded prior verification from database.');
              return;
            }
          }
        }
      } else {
        const checkFirstLookup = await lookupCheckFirstFromBackend(metadata, adapter.key);
        if (checkFirstLookup?.found && checkFirstLookup.verifyResult) {
          applyCheckFirstCachedState(media, metadata, contentIdentity, checkFirstLookup);
          if (checkFirstLookup.verifyResult.skipFrameCapture) {
            markFrameCaptureCompleted(metadata);
            pushAnalysisPillFact('Loaded prior verification from database.');
            return;
          }
        }
      }

      if (!isFrameCaptureAlreadyCompleted(metadata)) {
        if (
          media instanceof HTMLVideoElement &&
          (metadata.platform === 'twitter' || metadata.platform === 'tiktok') &&
          Number.isFinite(media.currentTime) &&
          media.currentTime > 0.5
        ) {
          await restartShortsVideoFromBeginning(media);
        }
        startFrameCaptureSession(media, metadata);
      }
    }
  } else if (
    activeFrameCaptureSession &&
    media instanceof HTMLVideoElement &&
    activeFrameCaptureSession.media !== media
  ) {
    stopFrameCaptureSession('media-switched');
  }

  if (!mediaUrl && !frameDataUrl && !extracted?.url) {
    console.warn('[VERI-Real] No source found to verify for this element.');
    if (activeCheckRequestId !== null) {
      upsertIdentityState(contentIdentity, {
        status: 'error',
        result: {
          trustLevel: 'gray',
          label: 'Error',
          reason: 'No media source found to verify.',
          source: 'extension-fallback'
        },
        startedAt: Date.now(),
        requestId: activeCheckRequestId,
        lastMediaRef: media
      });
      syncActiveStateFromVisibleMedia(contentIdentity);
      updateAllButtonDisabledStates();
      scheduleReposition();
    }
    return;
  }


  const signature = await signatureFor(media, mediaUrl, frameDataUrl);
  console.log('[VERI-Real] Starting verification for:', { mediaUrl, hasFrame: !!frameDataUrl, signature });
  const now = Date.now();
  const state =
    verificationState.get(media) ?? {
      lastSignature: '',
      lastCheckedAt: 0,
      inFlight: false
    };

  if (state.inFlight) {
    console.log('[VERI-Real] Verification already in flight');
    return;
  }

  const unchanged = state.lastSignature === signature;
  const tooSoon = now - state.lastCheckedAt < VERIFY_MIN_INTERVAL_MS;
  if (!force && unchanged && tooSoon) {
    return;
  }

  const existingCheckingIdentity = Array.from(verificationByIdentity.entries()).find(
    ([, value]) => value.status === 'checking'
  )?.[0];
  if (existingCheckingIdentity && existingCheckingIdentity !== contentIdentity && !shortsScanSession.active) {
    return;
  }

  const requestId = activeCheckRequestId ?? nextVerificationRequestId++;
  if (activeCheckRequestId === null) {
    const pending = normalizeCardResult({
      trustLevel: 'yellow',
      label: 'Checking',
      reason: 'Submitting media signature to AI and blockchain layers...',
      source: 'extension'
    });
    upsertIdentityState(contentIdentity, {
      status: 'checking',
      result: pending,
      startedAt: now,
      requestId,
      lastMediaRef: media
    });
    resetAnalysisPillSession();
    pushAnalysisPillFact('Queued for verification…');
    syncActiveStateFromVisibleMedia(contentIdentity);
    renderBadge(media, pending, false, contentIdentity);
    updateAllButtonDisabledStates();
    scheduleReposition();
  }

  state.inFlight = true;
  verificationState.set(media, state);
  inFlightVerifications++;

  try {
    await verifyMedia(media, mediaUrl, frameDataUrl, signature, extracted, contentIdentity, requestId);
    state.lastSignature = signature;
    state.lastCheckedAt = Date.now();
    // Reset recovery attempts on success
    if (extensionContextInvalid) {
      contextRecoveryAttempts = 0;
      extensionContextInvalid = false;
      console.log('[VERI-Real] Extension context recovered successfully');
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (isExtensionReloadError(msg)) {
      contextRecoveryAttempts++;
      console.warn(`[VERI-Real] Extension context invalid (attempt ${contextRecoveryAttempts}/${MAX_CONTEXT_RECOVERY_ATTEMPTS})`);

      const checkingState = verificationByIdentity.get(contentIdentity);
      if (checkingState && checkingState.requestId === requestId) {
        const reconnectingResult: VerifyResult =
          contextRecoveryAttempts >= MAX_CONTEXT_RECOVERY_ATTEMPTS
            ? {
                trustLevel: 'yellow',
                label: 'Extension Reloaded',
                reason: 'Reload this page to re-attach live verification.',
                source: 'extension-reload'
              }
            : {
                trustLevel: 'yellow',
                label: 'Reconnecting',
                reason: 'Re-establishing extension connection...',
                source: 'extension-recovery'
              };

        upsertIdentityState(contentIdentity, {
          status: 'error',
          result: reconnectingResult,
          startedAt: checkingState.startedAt,
          requestId,
          lastMediaRef: media
        });
        syncActiveStateFromVisibleMedia(contentIdentity);
      }
      
      if (contextRecoveryAttempts >= MAX_CONTEXT_RECOVERY_ATTEMPTS) {
        extensionContextInvalid = true;
      }
      return;
    }

    const checkingState = verificationByIdentity.get(contentIdentity);
    if (checkingState && checkingState.requestId === requestId) {
      upsertIdentityState(contentIdentity, {
        status: 'error',
        result: {
          trustLevel: 'gray',
          label: 'Error',
          reason: 'Verification temporarily unavailable. Please try again.',
          source: 'extension-fallback'
        },
        startedAt: checkingState.startedAt,
        requestId,
        lastMediaRef: media
      });
      syncActiveStateFromVisibleMedia(contentIdentity);
    }
    state.lastCheckedAt = Date.now();
  } finally {
    inFlightVerifications = Math.max(0, inFlightVerifications - 1);
    state.inFlight = false;
    verificationState.set(media, state);
    updateAllButtonDisabledStates();
    scheduleReposition();
  }
}

async function signatureFor(
  media: MediaElement,
  mediaUrl: string,
  frameDataUrl: string | null
): Promise<string> {
  const normalized = mediaUrl ? normalizeUrl(mediaUrl) : 'no-url';
  const size = `${Math.round(media.clientWidth)}x${Math.round(media.clientHeight)}`;
  const videoBucket =
    media instanceof HTMLVideoElement ? `|t${Math.floor(media.currentTime / 15)}` : '';
  const frameBucket = frameDataUrl ? `|f${frameDataUrl.slice(0, 96)}` : '';
  const fingerprint = `${media.tagName.toLowerCase()}|${normalized}|${size}${videoBucket}${frameBucket}`;
  const buffer = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(fingerprint)
  );
  const bytes = new Uint8Array(buffer);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `0x${hex}`;
}

async function captureFrameDataUrl(media: MediaElement): Promise<string | null> {
  try {
    // Check if we even have permission to read this media
    // If the canvas is "tainted", toDataURL() will throw a SecurityError
    if (media instanceof HTMLImageElement) {
      if (!media.complete) return null;
      return drawToDataUrl(media, media.naturalWidth, media.naturalHeight);
    }
    return drawToDataUrl(media, media.videoWidth, media.videoHeight);
  } catch (err) {
    console.warn('[VERI-Real] SecurityError: Cannot read pixels (CORS).', err);
    return null; // This returns null, which your code handles, but verifyMedia still runs!
  }
}

function drawToDataUrl(source: CanvasImageSource, width: number, height: number): string | null {
//   const canvas = document.createElement('canvas');
//   const maxSide = 512;
//   const scale = Math.min(1, maxSide / Math.max(width, height));
//   canvas.width = Math.max(1, Math.round(width * scale));
//   canvas.height = Math.max(1, Math.round(height * scale));

//   const ctx = canvas.getContext('2d', { willReadFrequently: false });
//   if (!ctx) {
//     return null;
//   }
  const canvas = document.createElement('canvas');
  const maxSide = 512;
  const scale = Math.min(1, maxSide / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));

  const ctx = canvas.getContext('2d', { willReadFrequently: true }); // Changed to true for performance
  if (!ctx) return null;

  ctx.imageSmoothingEnabled = true; // Ensures AI gets a clear (though smaller) image
  ctx.imageSmoothingQuality = 'high';

  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
  if (dataUrl.length > MAX_FRAME_DATA_URL_CHARS) {
    return null;
  }
  return dataUrl;
}

async function sendVerifyMessage(message: VerifyMediaMessage): Promise<VerifyResult> {
  // Check if extension context is still valid
  if (!hasChromeRuntimeApi()) {
    throw new Error('Extension context invalidated.');
  }

  console.log('[VERI-Real] Sending verify message:', message);

  // Create a timeout so the badge doesn't stay "Checking" forever
  const timeout = new Promise<never>((_, reject) =>
    setTimeout(
      () => reject(new Error('Timeout: Background script did not respond')),
      BACKGROUND_RESPONSE_TIMEOUT_MS
    )
  );

  try {
    const response = await Promise.race([
      chrome.runtime.sendMessage(message),
      timeout
    ]);
    console.log('[VERI-Real] Got response from service worker:', response);
    return response as VerifyResult;
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    
    // Check if this is a context invalidation error
    if (isExtensionReloadError(errorMsg)) {
      console.error('[VERI-Real] Extension context invalidated:', err);
      throw new Error('Extension context invalidated.');
    }
    
    console.error('[VERI-Real] Message Error:', err);
    throw err; 
  }
}

function isTransientChannelError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes('message channel closed') ||
    m.includes('receiving end does not exist') ||
    m.includes('could not establish connection')
  );
}

function isExtensionReloadError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes('extension context invalidated') ||
    m.includes('could not establish connection') ||
    m.includes('receiving end does not exist') ||
    m.includes('message channel closed')
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForVideoSeek(media: HTMLVideoElement, timeoutMs = 1500): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const settle = () => {
      if (settled) {
        return;
      }
      settled = true;
      media.removeEventListener('seeked', settle);
      window.clearTimeout(timeoutId);
      resolve();
    };
    const timeoutId = window.setTimeout(settle, timeoutMs);
    media.addEventListener('seeked', settle, { once: true });
  });
}

async function restartShortsVideoFromBeginning(media: HTMLVideoElement): Promise<void> {
  const wasPaused = media.paused;
  try {
    media.currentTime = 0;
    await waitForVideoSeek(media);
    if (!wasPaused) {
      await media.play().catch(() => {});
    }
  } catch (err) {
    console.warn('[VERI-Real] Failed to restart Short before scanning:', err);
  }
}

async function prepareShortsVideoForScan(media: HTMLVideoElement): Promise<boolean> {
  if (!Number.isFinite(media.currentTime)) {
    return true;
  }

  if (media.currentTime > SHORTS_RESTART_THRESHOLD_SECONDS) {
    const shouldSkipElapsedPart = window.confirm(
      `This Short is already at ${media.currentTime.toFixed(1)}s. Click OK to skip the earlier part and scan from here, or Cancel to restart from the beginning.`
    );
    if (shouldSkipElapsedPart) {
      return true;
    }
  } else if (media.currentTime <= 0.1) {
    return true;
  }

  await restartShortsVideoFromBeginning(media);
  return true;
}

async function authorizeShortsFrameSending(
  session: FrameCaptureSession,
  media: HTMLVideoElement
): Promise<boolean> {
  if (USE_BACKEND_ORCHESTRATOR) {
    const startOutcome = await requestCheckStart(media, session.metadata, session.platform);
    if (startOutcome === 'gated') {
      const contentIdentity = session.contentIdentity;
      upsertIdentityState(contentIdentity, {
        status: 'error',
        result: {
          trustLevel: 'gray',
          label: 'Setup required',
          reason: 'Sign in and complete onboarding to check videos.',
          source: 'account-gate'
        },
        startedAt: Date.now(),
        requestId: nextVerificationRequestId,
        lastMediaRef: media
      });
      syncActiveStateFromVisibleMedia(contentIdentity);
      stopFrameCaptureSession('account-gate');
      return false;
    }

    if (startOutcome && startOutcome !== 'skipped' && startOutcome.found && startOutcome.verifyResult) {
      applyCheckFirstCachedState(media, session.metadata, session.contentIdentity, startOutcome);
      if (startOutcome.verifyResult.skipFrameCapture) {
        markFrameCaptureCompleted(session.metadata);
        pushAnalysisPillFact('Loaded prior verification from database.');
        stopFrameCaptureSession('check-first-cache');
        return false;
      }
    }
  }

  session.sendAuthorized = true;
  shortsScanSession.active = true;
  shortsScanSession.startedByUser = true;
  shortsScanSession.platform = session.platform;
  shortsScanSession.currentVideoId = session.metadata.video_id;
  shortsScanSession.currentScanId = session.scanId;
  shortsScanSession.sendAuthorized = true;

  const contentIdentity = session.contentIdentity;
  const current = verificationByIdentity.get(contentIdentity);
  const requestId = current?.requestId ?? nextVerificationRequestId++;
  const pending = normalizeCardResult({
    trustLevel: 'yellow',
    label: 'Checking',
    reason: 'Sending buffered Short frames to the agent for analysis.',
    source: 'extension',
    isDeepfake: undefined
  });

  hoveredMedia = media;
  upsertIdentityState(contentIdentity, {
    status: 'checking',
    result: pending,
    startedAt: current?.startedAt ?? Date.now(),
    requestId,
    lastMediaRef: media
  });
  syncActiveStateFromVisibleMedia(contentIdentity);
  updateAllButtonDisabledStates();
  scheduleReposition();

  void sendVideoMetadataMessage(session.metadata);
  await flushCapturedFrames(session, { final: session.captureComplete });
  return true;
}

async function authorizeRegularVideoFrameSending(
  session: FrameCaptureSession,
  media: HTMLVideoElement,
  metadata: VideoMetadataPayload
): Promise<boolean> {
  if (USE_BACKEND_ORCHESTRATOR) {
    const startOutcome = await requestCheckStart(media, metadata, session.platform);
    if (startOutcome === 'gated') {
      const contentIdentity = session.contentIdentity;
      upsertIdentityState(contentIdentity, {
        status: 'error',
        result: {
          trustLevel: 'gray',
          label: 'Setup required',
          reason: 'Sign in and complete onboarding to check videos.',
          source: 'account-gate'
        },
        startedAt: Date.now(),
        requestId: nextVerificationRequestId,
        lastMediaRef: media
      });
      syncActiveStateFromVisibleMedia(contentIdentity);
      stopFrameCaptureSession('account-gate');
      return false;
    }
    if (startOutcome && startOutcome !== 'skipped' && startOutcome.found && startOutcome.verifyResult) {
      applyCheckFirstCachedState(media, metadata, session.contentIdentity, startOutcome);
      if (startOutcome.verifyResult.skipFrameCapture) {
        markFrameCaptureCompleted(metadata);
        pushAnalysisPillFact('Loaded prior verification from database.');
        stopFrameCaptureSession('check-first-cache');
        return false;
      }
    }
  } else {
    const checkFirstLookup = await lookupCheckFirstFromBackend(metadata, session.platform);
    if (checkFirstLookup?.found && checkFirstLookup.verifyResult) {
      applyCheckFirstCachedState(media, metadata, session.contentIdentity, checkFirstLookup);
      if (checkFirstLookup.verifyResult.skipFrameCapture) {
        markFrameCaptureCompleted(metadata);
        pushAnalysisPillFact('Loaded prior verification from database.');
        stopFrameCaptureSession('check-first-cache');
        return false;
      }
    }
  }

  session.sendAuthorized = true;

  const contentIdentity = session.contentIdentity;
  const current = verificationByIdentity.get(contentIdentity);
  const requestId = current?.requestId ?? nextVerificationRequestId++;
  const pending = normalizeCardResult({
    trustLevel: 'yellow',
    label: 'Checking',
    reason: 'Sending buffered frames to the agent for analysis.',
    source: 'extension',
    isDeepfake: undefined
  });

  hoveredMedia = media;
  upsertIdentityState(contentIdentity, {
    status: 'checking',
    result: pending,
    startedAt: current?.startedAt ?? Date.now(),
    requestId,
    lastMediaRef: media
  });
  syncActiveStateFromVisibleMedia(contentIdentity);
  updateAllButtonDisabledStates();
  scheduleReposition();

  void sendVideoMetadataMessage(metadata);
  await flushCapturedFrames(session, { final: session.captureComplete });
  return true;
}

async function startShortsScanForMedia(
  media: HTMLVideoElement,
  options: { userInitiated: boolean; authorizeSending: boolean; reason: string }
): Promise<boolean> {
  if (!isFeedScrollVideo(media)) {
    return false;
  }

  const adapter = getActiveAdapter();
  if (!adapter) {
    return false;
  }

  const metadata = adapter.extractMetadata(media);
  if (!metadata) {
    return false;
  }

  if (!options.userInitiated && isFrameCaptureAlreadyCompleted(metadata)) {
    return false;
  }

  if (options.userInitiated) {
    shortsScanSession.active = true;
    shortsScanSession.startedByUser = true;
    shortsScanSession.platform = adapter.key;
  } else if (!shortsScanSession.active) {
    shortsScanSession.active = true;
    shortsScanSession.startedByUser = false;
    shortsScanSession.platform = adapter.key;
  }

  if (
    activeFrameCaptureSession?.metadata.video_id === metadata.video_id &&
    !activeFrameCaptureSession.stopped
  ) {
    if (options.authorizeSending && !activeFrameCaptureSession.sendAuthorized) {
      const authorized = await authorizeShortsFrameSending(activeFrameCaptureSession, media);
      if (!authorized) {
        return false;
      }
    }
    return true;
  }

  if (
    activeFrameCaptureSession &&
    activeFrameCaptureSession.metadata.video_id !== metadata.video_id
  ) {
    await flushAndStopActiveFrameCapture(`${options.reason}-restart`);
  }

  const canScan = options.userInitiated ? await prepareShortsVideoForScan(media) : true;
  if (!canScan) {
    shortsScanSession.currentVideoId = metadata.video_id;
    shortsScanSession.currentScanId = null;
    console.log('[VERI-Real] User skipped Short restart for scan:', {
      video_id: metadata.video_id,
      reason: options.reason
    });
    return false;
  }

  if (
    !options.userInitiated &&
    Number.isFinite(media.currentTime) &&
    media.currentTime > 0.1
  ) {
    await restartShortsVideoFromBeginning(media);
  }

  const contentIdentity = getMediaContentIdentity(media);
  hoveredMedia = media;

  const session = startFrameCaptureSession(media, metadata, {
    sendAuthorized: options.authorizeSending
  });
  if (!session) {
    return false;
  }

  shortsScanSession.platform = adapter.key;
  shortsScanSession.currentVideoId = metadata.video_id;
  shortsScanSession.currentScanId = session.scanId;
  shortsScanSession.sendAuthorized = options.authorizeSending;

  if (options.authorizeSending) {
    const authorized = await authorizeShortsFrameSending(session, media);
    if (!authorized) {
      return false;
    }
  } else {
    updateAllButtonDisabledStates();
    scheduleReposition();
  }

  console.log('[VERI-Real] Feed-scroll scan started:', {
    video_id: metadata.video_id,
    scan_id: session.scanId,
    reason: options.reason,
    user_initiated: options.userInitiated,
    send_authorized: options.authorizeSending,
    buffered_frames: session.pendingFrames.length
  });

  return true;
}

function findVisibleFeedVideo(): HTMLVideoElement | null {
  return getActiveAdapter()?.findVisibleFeedVideo() ?? null;
}

async function sendRuntimeMessage(message: RuntimeMessage): Promise<unknown> {
  if (!hasChromeRuntimeApi()) {
    return { ok: false, error: 'Chrome runtime API is unavailable.' };
  }

  try {
    return await chrome.runtime.sendMessage(message);
  } catch (err) {
    console.warn('[VERI-Real] Failed to send runtime message:', err);
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

async function sendVideoMetadataMessage(payload: VideoMetadataPayload): Promise<void> {
  const message: VideoMetadataMessage = {
    type: 'VIDEO_METADATA',
    payload
  };

  console.log('[VERI-Real] YouTube metadata:', payload);
  await sendRuntimeMessage(message);
}

async function captureVideoFrameBlob(media: HTMLVideoElement): Promise<Blob | null> {
  try {
    const width = media.videoWidth;
    const height = media.videoHeight;
    if (!width || !height) {
      return null;
    }

    const canvas = document.createElement('canvas');
    canvas.width = FRAME_CAPTURE_WIDTH;
    canvas.height = FRAME_CAPTURE_HEIGHT;

    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      return null;
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const scale = Math.min(canvas.width / width, canvas.height / height);
    const drawWidth = Math.round(width * scale);
    const drawHeight = Math.round(height * scale);
    const left = Math.round((canvas.width - drawWidth) / 2);
    const top = Math.round((canvas.height - drawHeight) / 2);
    ctx.drawImage(media, left, top, drawWidth, drawHeight);

    return await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(
        (blob) => resolve(blob),
        'image/jpeg',
        FRAME_CAPTURE_JPEG_QUALITY
      );
    });
  } catch (err) {
    console.warn('[VERI-Real] Failed to capture frame blob:', err);
    return null;
  }
}

function captureVideoFrameDataUrl(media: HTMLVideoElement): { dataUrl: string; mimeType: string; sizeBytes: number } | null {
  try {
    const width = media.videoWidth;
    const height = media.videoHeight;
    if (!width || !height) {
      return null;
    }

    const canvas = document.createElement('canvas');
    canvas.width = FRAME_CAPTURE_WIDTH;
    canvas.height = FRAME_CAPTURE_HEIGHT;

    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      return null;
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const scale = Math.min(canvas.width / width, canvas.height / height);
    const drawWidth = Math.round(width * scale);
    const drawHeight = Math.round(height * scale);
    const left = Math.round((canvas.width - drawWidth) / 2);
    const top = Math.round((canvas.height - drawHeight) / 2);
    ctx.drawImage(media, left, top, drawWidth, drawHeight);

    const mimeType = 'image/jpeg';
    const dataUrl = canvas.toDataURL(mimeType, FRAME_CAPTURE_JPEG_QUALITY);
    const base64 = dataUrl.split(',')[1] ?? '';
    const sizeBytes = Math.floor(base64.length * 0.75);
    return { dataUrl, mimeType, sizeBytes };
  } catch (err) {
    console.warn('[VERI-Real] Failed to capture frame data URL:', err);
    return null;
  }
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
        return;
      }
      reject(new Error('Frame blob could not be converted to a data URL.'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Frame blob read failed.'));
    reader.readAsDataURL(blob);
  });
}

function clearFrameCaptureTimers(session: FrameCaptureSession): void {
  if (session.captureTimerId !== null) {
    window.clearTimeout(session.captureTimerId);
    session.captureTimerId = null;
  }
  if (session.flushTimerId !== null) {
    window.clearInterval(session.flushTimerId);
    session.flushTimerId = null;
  }
}

function clearShortsScrollTimer(): void {
  if (shortsScanSession.scrollTimerId !== null) {
    window.clearTimeout(shortsScanSession.scrollTimerId);
    shortsScanSession.scrollTimerId = null;
  }
}

function stopShortsScanSession(reason: string): void {
  clearShortsScrollTimer();
  shortsScanSession.active = false;
  shortsScanSession.startedByUser = false;
  shortsScanSession.currentVideoId = null;
  shortsScanSession.currentScanId = null;
  shortsScanSession.restarting = false;
  shortsScanSession.sendAuthorized = false;
  stopFrameCaptureSession(reason);
}

async function flushAndStopActiveFrameCapture(reason: string): Promise<void> {
  const session = activeFrameCaptureSession;
  if (!session || session.stopped) {
    return;
  }

  await flushCapturedFrames(session, { final: true });
  if (activeFrameCaptureSession === session) {
    stopFrameCaptureSession(reason);
  }
}

function scheduleShortsScrollRestart(): void {
  if (!shortsScanSession.active || shortsScanSession.restarting) {
    return;
  }

  clearShortsScrollTimer();
  shortsScanSession.scrollTimerId = window.setTimeout(() => {
    shortsScanSession.scrollTimerId = null;
    void restartShortsScanForVisibleVideo();
  }, SHORTS_SCROLL_SCAN_DEBOUNCE_MS);
}

function reconcileShortsScanSession(): void {
  if (!shortsScanSession.active) {
    return;
  }

  if (!isFeedScrollPage()) {
    stopShortsScanSession('left-feed-scroll');
    return;
  }

  if (!findVisibleFeedVideo()) {
    stopShortsScanSession('no-visible-feed-video');
  }
}

async function ensureShortsBufferingForVisibleVideo(): Promise<void> {
  if (!extensionEnabled || !isFeedScrollPage() || shortsScanSession.restarting) {
    return;
  }

  const media = findVisibleFeedVideo();
  if (!media || media.readyState < 1) {
    return;
  }

  const adapter = getActiveAdapter();
  if (!adapter) {
    return;
  }
  const metadata = adapter.extractMetadata(media);
  if (!metadata) {
    return;
  }

  if (isFrameCaptureAlreadyCompleted(metadata)) {
    return;
  }

  if (
    activeFrameCaptureSession?.metadata.video_id === metadata.video_id &&
    !activeFrameCaptureSession.stopped
  ) {
    return;
  }

  shortsScanSession.restarting = true;
  try {
    if (activeFrameCaptureSession) {
      if (activeFrameCaptureSession.sendAuthorized) {
        await flushAndStopActiveFrameCapture('shorts-buffer-switch');
      } else {
        stopFrameCaptureSession('shorts-buffer-switch');
      }
    }
    await startShortsScanForMedia(media, {
      userInitiated: false,
      authorizeSending: false,
      reason: 'shorts-visible-buffer'
    });
  } finally {
    shortsScanSession.restarting = false;
  }
}

async function restartShortsScanForVisibleVideo(): Promise<void> {
  if (!shortsScanSession.active || shortsScanSession.restarting) {
    return;
  }

  if (!isFeedScrollPage()) {
    stopShortsScanSession('left-feed-scroll');
    return;
  }

  const media = findVisibleFeedVideo();
  if (!media) {
    stopShortsScanSession('no-visible-feed-video');
    return;
  }

  const adapter = getActiveAdapter();
  if (!adapter) {
    stopShortsScanSession('no-active-adapter');
    return;
  }
  const metadata = adapter.extractMetadata(media);
  if (!metadata) {
    stopShortsScanSession('missing-feed-metadata');
    return;
  }

  if (isFrameCaptureAlreadyCompleted(metadata)) {
    return;
  }

  if (
    shortsScanSession.currentVideoId === metadata.video_id &&
    activeFrameCaptureSession?.metadata.video_id === metadata.video_id &&
    !activeFrameCaptureSession.stopped
  ) {
    return;
  }

  shortsScanSession.restarting = true;
  try {
    if (activeFrameCaptureSession?.sendAuthorized) {
      await flushAndStopActiveFrameCapture('shorts-scroll-restart');
    } else {
      stopFrameCaptureSession('shorts-scroll-restart');
    }
    await startShortsScanForMedia(media, {
      userInitiated: false,
      authorizeSending: shortsScanSession.sendAuthorized,
      reason: 'shorts-scroll'
    });
  } finally {
    shortsScanSession.restarting = false;
  }
}

async function reconcileRegularVideoScan(): Promise<void> {
  const adapter = getActiveAdapter();
  const platform = adapter?.key ?? 'unknown';

  if (!isMainVideoPage()) {
    regularVideoScanState.currentVideoId = null;
    regularVideoScanState.scanTriggered = false;
    return;
  }

  if (!adapter) return;

  const media = adapter.findMainVideoElement();
  if (!media) {
    console.log(`[VERI-Real][${platform}] reconcileRegularVideoScan: no main video element found`);
    return;
  }

  const metadata = adapter.extractMetadata(media);
  if (!metadata) {
    console.log(`[VERI-Real][${platform}] reconcileRegularVideoScan: extractMetadata returned null`);
    return;
  }

  if (metadata.video_id !== regularVideoScanState.currentVideoId) {
    regularVideoScanState.currentVideoId = metadata.video_id;
    regularVideoScanState.scanTriggered = false;
  }

  if (regularVideoScanState.scanTriggered) {
    console.log(`[VERI-Real][${platform}] reconcileRegularVideoScan: scan already triggered for ${metadata.video_id}`);
    return;
  }

  if (isFrameCaptureAlreadyCompleted(metadata)) {
    console.log(`[VERI-Real][${platform}] reconcileRegularVideoScan: capture already completed for ${metadata.video_id}`);
    return;
  }

  if (
    activeFrameCaptureSession?.metadata.video_id === metadata.video_id &&
    !activeFrameCaptureSession.stopped
  ) {
    regularVideoScanState.scanTriggered = true;
    return;
  }

  console.log(`[VERI-Real][${platform}] reconcileRegularVideoScan: starting scan`, { video_id: metadata.video_id, url: metadata.url });
  regularVideoScanState.scanTriggered = true;
  startFrameCaptureSession(media, metadata, { sendAuthorized: false });
}

function createFrameCaptureScanId(metadata: VideoMetadataPayload): string {
  const randomPart =
    typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2);
  return `${metadata.video_id}:${Date.now()}:${randomPart}`;
}

function sendFrameBatch(session: FrameCaptureSession, message: VideoFramesBatchMessage): void {
  const batchIndex = message.payload.batch_index;
  void sendRuntimeMessage(message)
    .then((response) => {
      applyFrameBatchRuntimeResponse(session, response, batchIndex);
    })
    .catch((err) => {
      applyFrameBatchRuntimeResponse(session, {
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      }, batchIndex);
    });
}

function seekbarDurationHintFromSession(session: FrameCaptureSession): number {
  return Math.max(
    session.metadata.duration_seconds > 0 ? session.metadata.duration_seconds : 0,
    Number.isFinite(session.media.duration) && session.media.duration > 0 ? session.media.duration : 0
  );
}

function frameBatchTimestampSpan(frames: CapturedFrame[]): { startSec: number; endSec: number } {
  let startSec = frames[0].timestamp_seconds;
  let endSec = frames[0].timestamp_seconds;
  for (let i = 1; i < frames.length; i++) {
    const t = frames[i].timestamp_seconds;
    startSec = Math.min(startSec, t);
    endSec = Math.max(endSec, t);
  }
  return { startSec, endSec };
}

async function flushCapturedFrames(session: FrameCaptureSession, options?: { final?: boolean }): Promise<void> {
  if (activeFrameCaptureSession !== session || session.stopped) {
    return;
  }

  if (session.pendingFrames.length === 0) {
    return;
  }

  if (!session.sendAuthorized) {
    return;
  }

  while (session.pendingFrames.length >= FRAME_BATCH_SIZE) {
    const takeCount = FRAME_BATCH_SIZE;
    const frames = session.pendingFrames.splice(0, takeCount);
    const sentBatchIndex = session.batchIndex;
    const durationHint = seekbarDurationHintFromSession(session);
    const { startSec, endSec } = frameBatchTimestampSpan(frames);
    const message: VideoFramesBatchMessage = {
      type: 'VIDEO_FRAMES_BATCH',
      payload: {
        scan_id: session.scanId,
        url: session.metadata.url,
        video_id: session.metadata.video_id,
        platform: session.platform,
        video_total_seconds: getVideoTotalSeconds(session.metadata.duration_seconds),
        batch_index: sentBatchIndex,
        batch_start_frame: frames[0].sequence_id,
        batch_end_frame: frames[frames.length - 1].sequence_id,
        is_final_batch: options?.final === true && session.pendingFrames.length === 0,
        frame_count: frames.length,
        page_url: window.location.href,
        sent_at: new Date().toISOString(),
        platform_name: getAdapter(session.platform).displayName,
        channel_name: session.metadata.channel_name,
        frames
      }
    };

    console.log('[VERI-Real] Sending frame batch:', {
      video_id: session.metadata.video_id,
      batch_index: sentBatchIndex,
      frame_count: frames.length,
      sequence_range: [frames[0]?.sequence_id, frames[frames.length - 1]?.sequence_id],
      frame_sizes: frames.map((frame) => frame.size_bytes),
      is_final_batch: message.payload.is_final_batch
    });

    session.batchIndex += 1;
    updateSeekbarOverlay(session.metadata.video_id, extensionEnabled);
    addProcessingBatch(session.metadata.video_id, session.scanId, sentBatchIndex, startSec, endSec, durationHint);
    pushAnalysisPillFact(`Sending batch ${sentBatchIndex} (${frames.length} frames)…`);
    queueMicrotask(() => sendFrameBatch(session, message));
  }

  if (!options?.final || session.pendingFrames.length === 0) {
    return;
  }

  const frames = session.pendingFrames.splice(0, session.pendingFrames.length);
  const sentBatchIndex = session.batchIndex;
  const durationHint = seekbarDurationHintFromSession(session);
  const { startSec, endSec } = frameBatchTimestampSpan(frames);
  const message: VideoFramesBatchMessage = {
    type: 'VIDEO_FRAMES_BATCH',
    payload: {
      scan_id: session.scanId,
      url: session.metadata.url,
      video_id: session.metadata.video_id,
      platform: session.platform,
      video_total_seconds: getVideoTotalSeconds(session.metadata.duration_seconds),
      batch_index: sentBatchIndex,
      batch_start_frame: frames[0].sequence_id,
      batch_end_frame: frames[frames.length - 1].sequence_id,
      is_final_batch: true,
      frame_count: frames.length,
      page_url: window.location.href,
      sent_at: new Date().toISOString(),
      platform_name: getAdapter(session.platform).displayName,
      channel_name: session.metadata.channel_name,
      frames
    }
  };

  console.log('[VERI-Real] Sending frame batch:', {
    video_id: session.metadata.video_id,
    batch_index: sentBatchIndex,
    frame_count: frames.length,
    sequence_range: [frames[0]?.sequence_id, frames[frames.length - 1]?.sequence_id],
    frame_sizes: frames.map((frame) => frame.size_bytes),
    is_final_batch: true
  });

  session.batchIndex += 1;
  updateSeekbarOverlay(session.metadata.video_id, extensionEnabled);
  addProcessingBatch(session.metadata.video_id, session.scanId, sentBatchIndex, startSec, endSec, durationHint);
  pushAnalysisPillFact(`Sending batch ${sentBatchIndex} (${frames.length} frames)…`);
  queueMicrotask(() => sendFrameBatch(session, message));
}

function buildBatchReplyPillFact(
  agent: VideoFramesBatchRuntimeResponse['agent'],
  normalized: VerifyResult
): string {
  const parts: string[] = [];
  if (
    agent &&
    typeof agent.batch_index === 'number' &&
    typeof agent.batch_verdict === 'string'
  ) {
    parts.push(formatAgentBatchPillFact(agent));
  }
  const reason = normalized.reason?.trim();
  if (reason) {
    parts.push(reason);
  }
  return parts.length > 0 ? parts.join(' · ') : 'Batch update received.';
}

function applyFrameBatchRuntimeResponse(
  session: FrameCaptureSession,
  response: unknown,
  batchIndex: number
): void {
  try {
    if (!response || typeof response !== 'object') {
      return;
    }

    const expectedVideoUuid = buildVideoUuid(session.platform, session.metadata.video_id);
    const pageVideoId = currentPageVideoId();
    if (pageVideoId && pageVideoId !== session.metadata.video_id) {
      console.warn('[VERI-Real] Ignoring frame batch response for stale page video', {
        expected: session.metadata.video_id,
        page: pageVideoId
      });
      return;
    }

    const batchResponse = response as VideoFramesBatchRuntimeResponse & {
      video_uuid?: string;
    };
    if (
      batchResponse.video_uuid &&
      batchResponse.video_uuid !== expectedVideoUuid
    ) {
      console.warn('[VERI-Real] Ignoring frame batch response for mismatched video_uuid', {
        expected: expectedVideoUuid,
        received: batchResponse.video_uuid
      });
      return;
    }

    if (
      activeFrameCaptureSession &&
      activeFrameCaptureSession.contentIdentity === session.contentIdentity &&
      activeFrameCaptureSession.scanId !== session.scanId
    ) {
      return;
    }
    const isCurrentCaptureSession = activeFrameCaptureSession?.scanId === session.scanId;

    console.log('[VERI-Real] Agent reply received:', {
      video_id: session.metadata.video_id,
      scan_id: session.scanId,
      ok: batchResponse.ok !== false,
      frames_received: batchResponse.received,
      batch_index: batchResponse.agent?.batch_index,
      batch_verdict: batchResponse.agent?.batch_verdict,
      confidence: batchResponse.agent?.confidence,
      aggregate_trust: batchResponse.aggregate?.trustLevel,
      aggregate_label: batchResponse.aggregate?.label,
      error: batchResponse.ok === false ? batchResponse.error : undefined
    });

    if (batchResponse.frameMarkers && batchResponse.frameMarkers.length > 0) {
      const durationHint = Math.max(
        session.metadata.duration_seconds > 0 ? session.metadata.duration_seconds : 0,
        Number.isFinite(session.media.duration) && session.media.duration > 0 ? session.media.duration : 0
      );
      mergeSeekbarMarkers(session.metadata.video_id, batchResponse.frameMarkers, durationHint);
      updateSeekbarOverlay(session.metadata.video_id, extensionEnabled);
    }

    const contentIdentity = session.contentIdentity;
    const current = verificationByIdentity.get(contentIdentity);

    if (batchResponse.aggregate) {
      const normalized = normalizeCardResult(batchResponse.aggregate);
      pushAnalysisPillFact(buildBatchReplyPillFact(batchResponse.agent, normalized));
      if (normalized.isDeepfake === false) {
        if (hasPendingAudioAnalysis(session)) {
          setAudioProcessingState(session);
          sendAudioForAnalysis(session);
        } else {
          upsertIdentityState(contentIdentity, {
            status: 'done',
            result: normalized,
            startedAt: current?.startedAt ?? Date.now(),
            requestId: current?.requestId ?? nextVerificationRequestId++,
            lastMediaRef: session.media
          });
          if (isCurrentCaptureSession) {
            syncActiveStateFromVisibleMedia(contentIdentity);
            updateAllButtonDisabledStates();
            scheduleReposition();
          }
        }
      } else {
        upsertIdentityState(contentIdentity, {
          status: normalized.isDeepfake === undefined ? 'checking' : 'done',
          result: normalized,
          startedAt: current?.startedAt ?? Date.now(),
          requestId: current?.requestId ?? nextVerificationRequestId++,
          lastMediaRef: session.media
        });
        if (isCurrentCaptureSession) {
          syncActiveStateFromVisibleMedia(contentIdentity);
          updateAllButtonDisabledStates();
          scheduleReposition();
        }
      }
      if (normalized.isDeepfake === true && activeFrameCaptureSession?.scanId === session.scanId) {
        stopFrameCaptureSession('deepfake-detected');
      }
      return;
    }

    if (batchResponse.ok === false) {
      pushAnalysisPillFact(batchResponse.error ?? 'Agent frame analysis failed.');
      upsertIdentityState(contentIdentity, {
        status: 'error',
        result: {
          trustLevel: 'gray',
          label: 'Error',
          reason: batchResponse.error ?? 'Agent frame analysis failed.',
          source: 'agent',
          isDeepfake: undefined
        },
        startedAt: current?.startedAt ?? Date.now(),
        requestId: current?.requestId ?? nextVerificationRequestId++,
        lastMediaRef: session.media
      });
      if (isCurrentCaptureSession) {
        syncActiveStateFromVisibleMedia(contentIdentity);
        updateAllButtonDisabledStates();
        scheduleReposition();
      }
    }
  } finally {
    removeProcessingBatch(session.metadata.video_id, session.scanId, batchIndex);
  }
}

function stopFrameCaptureSession(reason: string, { keepAudio = false }: { keepAudio?: boolean } = {}): void {
  const session = activeFrameCaptureSession;
  if (!session) {
    return;
  }

  if (!keepAudio) {
    discardAudioCapture();
  }
  session.stopped = true;
  clearFrameCaptureTimers(session);
  if (!session.sendAuthorized) {
    releaseRegularVideoScanTrigger(session.metadata.video_id);
  }
  console.log('[VERI-Real] Stopped frame capture session:', {
    reason,
    video_id: session.metadata.video_id,
    captured_total: session.capturedFrames.length
  });
  activeFrameCaptureSession = null;
}

async function finalizeFrameCaptureSession(session: FrameCaptureSession, reason: string): Promise<void> {
  await flushCapturedFrames(session, { final: true });
  markFrameCaptureCompleted(session.metadata);
  stopFrameCaptureSession(reason, { keepAudio: true });
}

async function captureFrameTick(session: FrameCaptureSession, tickStart = performance.now()): Promise<void> {
  if (activeFrameCaptureSession !== session || session.stopped || session.inFlight) {
    return;
  }

  session.inFlight = true;
  const nextTickDelay = (): number => Math.max(0, FRAME_CAPTURE_INTERVAL_MS - (performance.now() - tickStart));

  try {
    const media = session.media;
    if (!media.isConnected) {
      stopFrameCaptureSession('media-disconnected');
      return;
    }

    const currentVideoId = currentPageVideoId();
    if (currentVideoId && currentVideoId !== session.metadata.video_id) {
      if (!session.sendAuthorized) {
        stopFrameCaptureSession('buffer-video-changed');
        return;
      }
      await finalizeFrameCaptureSession(session, 'video-changed');
      return;
    }

    if (media.ended) {
      if (!session.sendAuthorized) {
        session.captureComplete = true;
        clearFrameCaptureTimers(session);
        console.log('[VERI-Real] Buffered capture complete; waiting for send authorization:', {
          video_id: session.metadata.video_id,
          captured_total: session.capturedFrames.length,
          pending_total: session.pendingFrames.length
        });
        return;
      }
      await finalizeFrameCaptureSession(session, 'video-ended');
      return;
    }

    if (media.paused) {
      // Flush only full batches — do NOT mark as final; video may resume.
      await flushCapturedFrames(session);
      return;
    }

    if (media.readyState < 2) {
      return;
    }

    if (isNearMediaEnd(media)) {
      if (session.captureTimerId !== null) {
        window.clearTimeout(session.captureTimerId);
        session.captureTimerId = null;
      }

      const remainingMs = getRemainingDurationMs(media);
      const timeBeforeSleep = media.currentTime;
      if (remainingMs !== null && remainingMs > 0) {
        await sleep(remainingMs);
      }

      if (activeFrameCaptureSession !== session || session.stopped) {
        return;
      }

      if (!media.isConnected) {
        stopFrameCaptureSession('media-disconnected');
        return;
      }

      // Skip final-frame capture if the video looped during the sleep (currentTime reset to ~0).
      const didLoop = media.currentTime < timeBeforeSleep - 1;
      if (!didLoop) {
        const finalCaptured = captureVideoFrameDataUrl(media);
        if (finalCaptured) {
          const finalFrame: CapturedFrame = {
            sequence_id: ++session.sequence,
            timestamp_seconds: Number(media.currentTime.toFixed(3)),
            captured_at: new Date().toISOString(),
            mime_type: finalCaptured.mimeType,
            size_bytes: finalCaptured.sizeBytes,
            data_url: finalCaptured.dataUrl
          };

          session.capturedFrames.push(finalFrame);
          session.pendingFrames.push(finalFrame);

          console.log('[VERI-Real] Captured final frame near video end:', {
            video_id: session.metadata.video_id,
            sequence_id: finalFrame.sequence_id,
            timestamp: finalFrame.timestamp_seconds,
            size_bytes: finalFrame.size_bytes
          });

          await flushCapturedFrames(session);
        }
      }

      if (!session.sendAuthorized) {
        session.captureComplete = true;
        clearFrameCaptureTimers(session);
        console.log('[VERI-Real] Buffered capture complete near video end; waiting for send authorization:', {
          video_id: session.metadata.video_id,
          captured_total: session.capturedFrames.length,
          pending_total: session.pendingFrames.length
        });
        return;
      }

      await finalizeFrameCaptureSession(session, 'video-ended');
      return;
    }

    const captured = captureVideoFrameDataUrl(media);
    if (!captured) {
      return;
    }

    const frame: CapturedFrame = {
      sequence_id: ++session.sequence,
      timestamp_seconds: Number(media.currentTime.toFixed(3)),
      captured_at: new Date().toISOString(),
      mime_type: captured.mimeType,
      size_bytes: captured.sizeBytes,
      data_url: captured.dataUrl
    };

    session.capturedFrames.push(frame);
    session.pendingFrames.push(frame);

    if (!session.stopped && activeFrameCaptureSession === session) {
      scheduleNextCapture(session, nextTickDelay());
    }

    await flushCapturedFrames(session);

    if (session.sendAuthorized && session.sequence > 0 && session.sequence % 10 === 0) {
      pushAnalysisPillFact(`Sampling video… frame ${session.sequence}`);
    }

    console.log('[VERI-Real] Captured frame:', {
      video_id: session.metadata.video_id,
      sequence_id: frame.sequence_id,
      timestamp: frame.timestamp_seconds,
      size_bytes: frame.size_bytes
    });
  } finally {
    session.inFlight = false;

    if (!session.stopped && activeFrameCaptureSession === session && session.captureTimerId === null) {
      scheduleNextCapture(session, nextTickDelay());
    }
  }
}

function startAudioCapture(
  scanId: string,
  videoId: string,
  platform: Platform,
  media: HTMLVideoElement
): void {
  discardAudioCapture();
  try {
    const captureStream = (media as HTMLVideoElement & { captureStream?: () => MediaStream }).captureStream;
    if (typeof captureStream !== 'function') {
      return;
    }
    const stream = captureStream.call(media);
    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) {
      return;
    }
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : 'audio/webm';
    const audioStream = new MediaStream(audioTracks);
    const recorder = new MediaRecorder(audioStream, { mimeType });
    const session: AudioCaptureSession = {
      scanId,
      videoId,
      platform,
      mediaRecorder: recorder,
      chunks: [],
      mimeType,
      startedAt: Date.now(),
      stopped: false,
      analysisStarted: false
    };
    recorder.addEventListener('dataavailable', (e) => {
      if (e.data.size > 0) {
        session.chunks.push(e.data);
      }
    });
    recorder.start();
    activeAudioCaptureSession = session;
    console.log('[VERI-Real] Starting audio capture:', { scanId, videoId, platform, mimeType });
  } catch (err) {
    console.log('[VERI-Real] Audio capture unavailable (DRM or unsupported):', err instanceof Error ? err.message : String(err));
  }
}

function discardAudioCapture(): void {
  const session = activeAudioCaptureSession;
  activeAudioCaptureSession = null;
  if (!session || session.stopped) {
    return;
  }
  session.stopped = true;
  try {
    if (session.mediaRecorder.state !== 'inactive') {
      session.mediaRecorder.stop();
    }
  } catch {
    // ignore
  }
  session.chunks = [];
}

function sendAudioForAnalysis(frameSession: FrameCaptureSession): void {
  const audioSession = activeAudioCaptureSession;
  if (!audioSession || audioSession.stopped || audioSession.scanId !== frameSession.scanId) {
    return;
  }
  audioSession.analysisStarted = true;
  audioSession.stopped = true;
  activeAudioCaptureSession = null;

  const recorder = audioSession.mediaRecorder;
  const durationSeconds = (Date.now() - audioSession.startedAt) / 1000;

  void (async () => {
    try {
      let blob: Blob;
      if (recorder.state !== 'inactive') {
        blob = await new Promise<Blob>((resolve) => {
          const onStop = () => {
            recorder.removeEventListener('stop', onStop);
            resolve(new Blob(audioSession.chunks, { type: audioSession.mimeType }));
          };
          recorder.addEventListener('stop', onStop);
          recorder.stop();
        });
      } else {
        blob = new Blob(audioSession.chunks, { type: audioSession.mimeType });
      }

      if (blob.size === 0) {
        pushAnalysisPillFact('Audio check skipped.');
        const contentIdentity = frameSession.contentIdentity;
        const current = verificationByIdentity.get(contentIdentity);
        upsertIdentityState(contentIdentity, {
          status: 'done',
          result: {
            trustLevel: 'green',
            label: 'Authentic',
            reason: 'Visual and audio checks completed without deepfake evidence.',
            source: 'audio',
            isDeepfake: false
          },
          startedAt: current?.startedAt ?? Date.now(),
          requestId: current?.requestId ?? nextVerificationRequestId++,
          lastMediaRef: frameSession.media
        });
        syncActiveStateFromVisibleMedia(contentIdentity);
        return;
      }

      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = '';
      for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      const base64 = btoa(binary);

      pushAnalysisPillFact('Sending audio for analysis…');
      console.log('[VERI-Real] Sending audio for analysis:', {
        video_id: audioSession.videoId,
        scan_id: audioSession.scanId,
        duration_seconds: durationSeconds,
        size_bytes: blob.size
      });

      let response: { ok?: boolean; verdict?: string; confidence?: number | null; error?: string } | null = null;
      try {
        const audioUuid = buildVideoUuid(audioSession.platform, audioSession.videoId);
        response = await chrome.runtime.sendMessage({
          type: 'AUDIO_ANALYSIS_REQUEST',
          payload: {
            scan_id: audioSession.scanId,
            video_id: audioSession.videoId,
            platform: audioSession.platform,
            video_uuid: audioUuid,
            audio_base64: base64,
            mime_type: audioSession.mimeType,
            duration_seconds: durationSeconds,
            uid: audioUuid
          }
        } satisfies AudioAnalysisRequestMessage);
      } catch (err) {
        console.warn('[VERI-Real] Audio analysis request failed:', err instanceof Error ? err.message : String(err));
        pushAnalysisPillFact('Audio analysis failed.');
        const contentIdentity = frameSession.contentIdentity;
        const current = verificationByIdentity.get(contentIdentity);
        upsertIdentityState(contentIdentity, {
          status: 'error',
          result: {
            trustLevel: 'gray',
            label: 'Error',
            reason: 'Audio analysis failed after visual scan completed.',
            source: 'audio',
            isDeepfake: undefined
          },
          startedAt: current?.startedAt ?? Date.now(),
          requestId: current?.requestId ?? nextVerificationRequestId++,
          lastMediaRef: frameSession.media
        });
        syncActiveStateFromVisibleMedia(contentIdentity);
        return;
      }

      console.log('[VERI-Real] Audio analysis result:', {
        video_id: audioSession.videoId,
        scan_id: audioSession.scanId,
        ok: response?.ok === true,
        verdict: response?.verdict,
        confidence: response?.confidence,
        error: response?.ok === false ? response.error : undefined
      });

      if (!response?.ok) {
        pushAnalysisPillFact(response?.error ?? 'Audio analysis failed.');
        const contentIdentity = frameSession.contentIdentity;
        const current = verificationByIdentity.get(contentIdentity);
        upsertIdentityState(contentIdentity, {
          status: 'error',
          result: {
            trustLevel: 'gray',
            label: 'Error',
            reason: response?.error ?? 'Audio analysis failed after visual scan completed.',
            source: 'audio',
            isDeepfake: undefined
          },
          startedAt: current?.startedAt ?? Date.now(),
          requestId: current?.requestId ?? nextVerificationRequestId++,
          lastMediaRef: frameSession.media
        });
        syncActiveStateFromVisibleMedia(contentIdentity);
        return;
      }

      if (response.verdict !== 'deepfake') {
        const contentIdentity = frameSession.contentIdentity;
        const current = verificationByIdentity.get(contentIdentity);
        upsertIdentityState(contentIdentity, {
          status: 'done',
          result: {
            trustLevel: 'green',
            label: 'Authentic',
            reason: 'Visual and audio checks completed without deepfake evidence.',
            confidence: typeof response.confidence === 'number' ? response.confidence : undefined,
            source: 'audio',
            isDeepfake: false
          },
          startedAt: current?.startedAt ?? Date.now(),
          requestId: current?.requestId ?? nextVerificationRequestId++,
          lastMediaRef: frameSession.media
        });
        pushAnalysisPillFact('Audio analysis complete. No deepfake found.');
        syncActiveStateFromVisibleMedia(contentIdentity);
        return;
      }

      const contentIdentity = frameSession.contentIdentity;
      const current = verificationByIdentity.get(contentIdentity);
      const deepfakeResult: VerifyResult = {
        trustLevel: 'red',
        label: 'Audio Deepfake Found',
        reason: 'Audio analysis detected deepfake manipulation in this video.',
        confidence: typeof response.confidence === 'number' ? response.confidence : undefined,
        source: 'audio',
        isDeepfake: true
      };
      upsertIdentityState(contentIdentity, {
        status: 'done',
        result: deepfakeResult,
        startedAt: current?.startedAt ?? Date.now(),
        requestId: current?.requestId ?? nextVerificationRequestId++,
        lastMediaRef: frameSession.media
      });
      mergeSeekbarMarkers(
        audioSession.videoId,
        [{ timestamp_seconds: 0, kind: 'deepfake' }],
        frameSession.metadata.duration_seconds
      );
      updateSeekbarOverlay(audioSession.videoId, extensionEnabled);
      pushAnalysisPillFact('Audio deepfake detected.');
      syncActiveStateFromVisibleMedia(contentIdentity);
    } catch (err) {
      console.warn('[VERI-Real] Audio analysis failed:', err instanceof Error ? err.message : String(err));
    }
  })();
}

function startFrameCaptureSession(
  media: HTMLVideoElement,
  metadata: VideoMetadataPayload,
  options?: { sendAuthorized?: boolean }
): FrameCaptureSession | null {
  if (isFrameCaptureAlreadyCompleted(metadata)) {
    console.debug('[VERI-Real] Not starting capture for completed video:', {
      video_id: metadata.video_id,
      duration_seconds: metadata.duration_seconds
    });
    return null;
  }

  const contentIdentity = getMediaContentIdentity(media);
  const sessionKey = `${metadata.video_id}|${contentIdentity}`;
  if (activeFrameCaptureSession?.sessionKey === sessionKey && !activeFrameCaptureSession.stopped) {
    return activeFrameCaptureSession;
  }

  stopFrameCaptureSession('start-new-session');

  const session: FrameCaptureSession = {
    scanId: createFrameCaptureScanId(metadata),
    sessionKey,
    contentIdentity,
    platform: metadata.platform,
    media,
    metadata,
    startedAtMs: performance.now(),
    sequence: 0,
    batchIndex: 1,
    capturedFrames: [],
    pendingFrames: [],
    captureTimerId: null,
    flushTimerId: null,
    inFlight: false,
    sendAuthorized: options?.sendAuthorized ?? true,
    captureComplete: false,
    stopped: false
  };

  activeFrameCaptureSession = session;
  setSeekbarHintElement(media);
  startAudioCapture(session.scanId, metadata.video_id, metadata.platform, media);
  void captureFrameTick(session, performance.now());

  console.log('[VERI-Real] Started frame capture session:', {
    scan_id: session.scanId,
    video_id: metadata.video_id,
    url: metadata.url,
    frame_size: `${FRAME_CAPTURE_WIDTH}x${FRAME_CAPTURE_HEIGHT}`,
    fps: FRAME_CAPTURE_FPS,
    batch_size: FRAME_BATCH_SIZE
  });

  return session;
}

function normalizeUrl(raw: string): string {
  try {
    const u = new URL(raw, window.location.href);
    u.hash = '';
    return u.toString();
  } catch {
    return raw;
  }
}

function isSupportedAiVideoPage(raw: string): boolean {
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    return (
      host === 'x.com' ||
      host === 'www.x.com' ||
      host === 'twitter.com' ||
      host === 'www.twitter.com' ||
      host === 'youtube.com' ||
      host === 'www.youtube.com' ||
      host === 'm.youtube.com' ||
      host === 'youtu.be' ||
      host === 'tiktok.com' ||
      host === 'www.tiktok.com' ||
      host === 'm.tiktok.com'
    );
  } catch {
    return false;
  }
}

function extractContentData(
  media: MediaElement
): { url: string; platform: Platform } | null {
  const adapter = getActiveAdapter();
  if (!adapter) {
    return null;
  }
  const url = adapter.extractContentUrl(media, lastPointerTarget);
  if (!url) {
    return null;
  }
  return { url, platform: adapter.key };
}

function handlePointerMove(event: MouseEvent): void {
  lastPointerTarget = event.target instanceof Element ? event.target : null;
}

function getCheckButtonContainer(media: MediaElement): HTMLElement {
  const adapter = getActiveAdapter();
  const fromAdapter = adapter?.getCheckButtonContainer(media);
  if (fromAdapter) {
    return fromAdapter;
  }
  return media.parentElement ?? media;
}

function isHoverPreviewMedia(media: HTMLVideoElement): boolean {
  return getActiveAdapter()?.isHoverPreview(media) ?? false;
}

function isSelectedPlayingVideo(media: HTMLVideoElement): boolean {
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

function applyCheckButtonPlacement(media: MediaElement, button: HTMLButtonElement): void {
  if (!media.isConnected) return;

  const rect = media.getBoundingClientRect();
  const btnSize = 42;
  const margin = 8;

  const left = Math.min(rect.right - btnSize - margin, window.innerWidth - btnSize - margin);
  const top = Math.max(rect.top + margin, margin);

  button.style.left = `${left}px`;
  button.style.top = `${top}px`;
  button.style.right = '';
  button.style.bottom = '';
  button.style.transform = '';
}


function ensureCheckButton(media: MediaElement): HTMLButtonElement {
  const existing = checkButtonsByMedia.get(media);
  if (existing) {
    return existing;
  }

  const iconUrl = hasChromeRuntimeApi()
    ? chrome.runtime.getURL('icons/icon6.png')
    : 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';

  const btn = document.createElement('button');
  btn.className = CLASS_CHECK_BUTTON;
  btn.type = 'button';
  btn.innerHTML = `<img src="${iconUrl}" alt="VERI-Real check" />`;
  btn.title = 'Check Deepfake';
  btn.style.display = 'none';
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    e.preventDefault();
    const checkingIdentity = getCheckingIdentity();
    const mediaIdentity = getMediaContentIdentity(media);
    if (
      !extensionEnabled ||
      !media.isConnected ||
      (checkingIdentity !== null && checkingIdentity !== mediaIdentity)
    ) {
      return;
    }

    hoveredMedia = media;
    syncActiveStateFromVisibleMedia(mediaIdentity);
    void maybeVerifyMedia(media, true).finally(() => {
      updateAllButtonDisabledStates();
      updateUiVisibility();
      scheduleReposition();
    });
  });

  btn.addEventListener('mouseenter', () => {
    const contentIdentity = getMediaContentIdentity(media);
    const identityState = verificationByIdentity.get(contentIdentity);
    
    if (!identityState || !statusTooltipEl) {
      return;
    }

    const result = identityState.result;
    const normalized = normalizeCardResult(result);
    const deepfakeText = normalized.isDeepfake === true ? 'True' : normalized.isDeepfake === false ? 'False' : 'Unknown';
    const confidenceText = formatConfidence(normalized.confidence);
    
    statusTooltipEl.innerHTML = [
      `<div class="veri-real-tooltip-title">Deepfake: ${escapeHtml(deepfakeText)}</div>`,
      `<div class="veri-real-tooltip-sub">${escapeHtml(confidenceText)}</div>`
    ].join('');
    statusTooltipEl.dataset.trustLevel = normalized.trustLevel;
    statusTooltipEl.style.display = 'block';
    positionStatusTooltip(media, statusTooltipEl);
  });

  btn.addEventListener('mouseleave', () => {
    if (statusTooltipEl) {
      statusTooltipEl.style.display = 'none';
    }
  });

  overlayRoot().appendChild(btn);
  checkButtonsByMedia.set(media, btn);
  return btn;
}

function updateAllButtonDisabledStates(): void {
  const checkingIdentity = getCheckingIdentity();

  for (const [media, button] of checkButtonsByMedia.entries()) {
    if (!media.isConnected || !button.isConnected) {
      checkButtonsByMedia.delete(media);
      continue;
    }

    const mediaIdentity = getMediaContentIdentity(media);
    const shouldDisable = Boolean(checkingIdentity && mediaIdentity !== checkingIdentity);
    button.disabled = shouldDisable;
    button.classList.toggle('is-disabled', shouldDisable);
    button.classList.toggle(
      CLASS_CHECK_BUTTON_CHECKING_ACTIVE,
      Boolean(checkingIdentity && mediaIdentity === checkingIdentity)
    );
  }
}

function collectVerifiableMedia(): MediaElement[] {
  const all = document.querySelectorAll('video');
  const mediaByContainer = new Map<HTMLElement, MediaElement>();

  for (const node of all) {
    if (!(node instanceof HTMLVideoElement)) {
      continue;
    }

    if (!isCandidate(node)) continue;
    if (!isSelectedPlayingVideo(node)) continue;
    const contentData = extractContentData(node);
    if (!contentData) {
      const adapter = getActiveAdapter();
      if (adapter && (adapter.key === 'twitter' || adapter.key === 'tiktok')) {
        console.log(`[VERI-Real][${adapter.key}] collectVerifiableMedia: video excluded — extractContentData null`, {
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

function syncCheckButtons(): void {
  const verifiable = collectVerifiableMedia();
  const verifiableSet = new Set(verifiable);
  for (const media of verifiable) {
    ensureCheckButton(media);
  }

  for (const [media, button] of checkButtonsByMedia.entries()) {
    if (
      !media.isConnected ||
      !button.isConnected ||
      !extractContentData(media) ||
      !verifiableSet.has(media)
    ) {
      button.remove();
      checkButtonsByMedia.delete(media);
    }
  }

  updateAllButtonDisabledStates();
}
function overlayRoot(): HTMLDivElement {
  let root = document.getElementById(OVERLAY_ID) as HTMLDivElement | null;
  if (!root) {
    root = document.createElement('div');
    root.id = OVERLAY_ID;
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

function ensureUiElements(): void {
  const root = overlayRoot();

  if (!statusDotEl) {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = `${CLASS_BADGE} ${CLASS_STATUS_DOT}`;
    dot.style.display = 'none';
    dot.innerHTML = `<span class="veri-real-status-dot-core"></span>`;
    dot.addEventListener('mouseenter', () => {
      if (!statusTooltipEl || !activeResult || !activeMedia) {
        return;
      }
      const normalized = normalizeCardResult(activeResult);
      const statusText = normalized.isDeepfake === true ? 'Deepfake' : normalized.isDeepfake === false ? 'Natural' : normalized.label;
      const confidenceText = formatConfidence(normalized.confidence);
      statusTooltipEl.innerHTML = [
        `<div class="veri-real-tooltip-title">${escapeHtml(statusText)}</div>`,
        `<div class="veri-real-tooltip-sub">${escapeHtml(confidenceText)}</div>`
      ].join('');
      statusTooltipEl.style.display = 'block';
      positionStatusTooltip(activeMedia, statusTooltipEl);
    });
    dot.addEventListener('mouseleave', () => {
      if (statusTooltipEl) {
        statusTooltipEl.style.display = 'none';
      }
    });
    root.appendChild(dot);
    statusDotEl = dot;
  }

  if (!statusTooltipEl) {
    const tooltip = document.createElement('div');
    tooltip.className = CLASS_STATUS_TOOLTIP;
    tooltip.style.display = 'none';
    root.appendChild(tooltip);
    statusTooltipEl = tooltip;
  }
}

function showCheckButton(media: MediaElement): void {
  const button = ensureCheckButton(media);
  if (!button || !media.isConnected || !isOnScreen(media)) {
    return;
  }

  applyCheckButtonPlacement(media, button);
  button.style.display = 'flex';
}

function hideAllCheckButtons(): void {
  for (const [media, button] of checkButtonsByMedia.entries()) {
    if (!media.isConnected || !button.isConnected) {
      checkButtonsByMedia.delete(media);
      continue;
    }
    button.style.display = 'none';
  }
}

function hideStatusDot(): void {
  if (statusDotEl) {
    statusDotEl.style.display = 'none';
  }
  if (statusTooltipEl) {
    statusTooltipEl.style.display = 'none';
  }
}

function renderBadge(
  media: MediaElement,
  result: VerifyResult,
  showCard = false,
  expectedContentIdentity?: string
): void {
  ensureUiElements();
  if (!statusDotEl) {
    return;
  }

  const currentContentIdentity = getMediaContentIdentity(media);
  if (expectedContentIdentity && currentContentIdentity !== expectedContentIdentity) {
    return;
  }

  const normalized = normalizeCardResult(result);
  const isChecking = normalized.isDeepfake === undefined;
  statusDotEl.dataset.trustLevel = normalized.trustLevel;
  statusDotEl.title = isChecking ? 'Checking in progress' : 'Hover for result details';

  // Apply trust level to the check button so its circle changes color
  const button = checkButtonsByMedia.get(media);
  if (button) {
    button.dataset.trustLevel = normalized.trustLevel;
    
    if (isChecking) {
      button.classList.add('is-checking-active');
      button.classList.remove('is-result-ready');
    } else {
      button.classList.remove('is-checking-active');
      button.classList.add('is-result-ready');
    }
  }

  // Keep status dot hidden - we show color only via button circle
  statusDotEl.style.display = 'none';
}

function normalizeCardResult(result: VerifyResult): VerifyResult {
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

function mediaIntersectsViewport(media: MediaElement): boolean {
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

function positionStatusDot(media: MediaElement, dot: HTMLButtonElement): void {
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
  dot.style.left = `${left}px`;
  dot.style.top = `${top}px`;
}

function positionStatusTooltip(media: MediaElement, tooltip: HTMLDivElement): void {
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

  tooltip.style.left = `${left}px`;
  tooltip.style.top = `${top}px`;
}

function clearAllBadges(): void {
  stopShortsScanSession('clear-ui');
  clearAllSeekbarMarkers();
  disposeAnalysisPill();

  const root = document.getElementById(OVERLAY_ID);
  if (root) {
    root.remove();
  }
  for (const button of checkButtonsByMedia.values()) {
    button.remove();
  }
  checkButtonsByMedia.clear();
  statusDotEl = null;
  statusTooltipEl = null;
  verificationByIdentity.clear();
  activeMedia = null;
  activeResult = null;
  isCheckingActive = false;
  activeMediaContentIdentity = null;
}

let rafId: number | null = null;
function scheduleReposition(): void {
  if (rafId !== null) {
    return;
  }

  rafId = window.requestAnimationFrame(() => {
    rafId = null;

    pruneVerificationState();
    syncActiveStateFromVisibleMedia();

    syncAnalysisStatusPill({
      enabled: extensionEnabled,
      checking: isCheckingActive,
      media: activeMedia && isMediaVisible(activeMedia) ? activeMedia : null
    });

    if (activeMedia && activeResult && statusDotEl && extensionEnabled && isMediaVisible(activeMedia)) {
      renderBadge(activeMedia, activeResult, true, activeMediaContentIdentity ?? undefined);
      if (statusTooltipEl?.style.display === 'block') {
        positionStatusTooltip(activeMedia, statusTooltipEl);
      }
    } else if (statusDotEl) {
      statusDotEl.style.display = 'none';
      if (statusTooltipEl) {
        statusTooltipEl.style.display = 'none';
      }
    }

    if (extensionEnabled) {
      updateUiVisibility();
    }

    const pageVideoId =
      currentPageVideoId() ??
      activeFrameCaptureSession?.metadata.video_id ??
      shortsScanSession.currentVideoId ??
      null;
    updateSeekbarOverlay(pageVideoId, extensionEnabled);
  });
}

function injectStyles(): void {
  if (document.getElementById('veri-real-style')) {
    return;
  }

  const style = document.createElement('style');
  style.id = 'veri-real-style';
  style.textContent = `
    .veri-real-check-button {
      position: fixed;
      display: none;
      pointer-events: auto;
      border: 0;
      border-radius: 50%;
      width: 42px;
      height: 42px;
      padding: 0;
      background: transparent;
      cursor: pointer;
      box-shadow: 0 8px 18px rgba(0, 0, 0, 0.18);
      align-items: center;
      justify-content: center;
      overflow: visible;
      z-index: 2147483647;
    }

    .veri-real-check-button.is-disabled {
      opacity: 0.45;
      cursor: not-allowed;
      filter: grayscale(0.5);
    }

    .veri-real-check-button img {
      width: 44px;
      height: 44px;
      object-fit: contain;
      pointer-events: none;
    }

    .veri-real-check-button.is-checking-active {
      cursor: progress;
    }

    .veri-real-check-button.is-checking-active::after {
      content: '';
      position: absolute;
      inset: -2px;
      border-radius: 50%;
      border: 2px solid transparent;
      background: conic-gradient(from 0deg, #a8762b 0deg, #ea8d28 180deg, #ceae7b 360deg);
      -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 2px), #000 calc(100% - 2px));
      mask: radial-gradient(farthest-side, transparent calc(100% - 2px), #000 calc(100% - 2px));
      animation: veri-real-spin 0.9s linear infinite;
      pointer-events: none;
    }

    .veri-real-check-button.is-result-ready::after {
      content: '';
      position: absolute;
      inset: -2px;
      border-radius: 50%;
      border: 2px solid;
      background: transparent;
      pointer-events: none;
      animation: none;
    }

    .veri-real-check-button.is-result-ready[data-trust-level="green"]::after {
      border-color: #16a34a;
    }

    .veri-real-check-button.is-result-ready[data-trust-level="red"]::after {
      border-color: #dc2626;
    }

    .veri-real-check-button.is-result-ready[data-trust-level="yellow"]::after {
      border-color: #f59e0b;
    }

    .veri-real-check-button.is-result-ready[data-trust-level="gray"]::after {
      border-color: #64748b;
    }

    .veri-real-status-dot {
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

    .veri-real-status-dot-core {
      width: 100%;
      height: 100%;
      border-radius: 50%;
      background: transparent;
    }

    .veri-real-status-dot[data-trust-level="green"] {
      border-color: #16a34a;
    }

    .veri-real-status-dot[data-trust-level="red"] {
      border-color: #dc2626;
    }

    .veri-real-status-dot[data-trust-level="yellow"] {
      border-color: #f59e0b;
    }

    .veri-real-status-dot[data-trust-level="gray"] {
      border-color: #64748b;
    }

    .veri-real-status-tooltip {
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

    .veri-real-tooltip-title {
      font-size: 12px;
      font-weight: 700;
      margin-bottom: 2px;
    }

    .veri-real-status-tooltip[data-trust-level="green"] .veri-real-tooltip-title {
      color: #16a34a;
    }

    .veri-real-status-tooltip[data-trust-level="red"] .veri-real-tooltip-title {
      color: #dc2626;
    }

    .veri-real-status-tooltip[data-trust-level="yellow"] .veri-real-tooltip-title {
      color: #f59e0b;
    }

    .veri-real-status-tooltip[data-trust-level="gray"] .veri-real-tooltip-title {
      color: #64748b;
    }

    .veri-real-tooltip-sub {
      font-size: 11px;
      opacity: 0.92;
    }

    @keyframes veri-real-spin {
      from {
        transform: rotate(0deg);
      }
      to {
        transform: rotate(360deg);
      }
    }
  `;
  document.documentElement.appendChild(style);
}

function showStatusDot(media: MediaElement): void {
  ensureUiElements();
  if (!statusDotEl || !activeResult) {
    return;
  }

  renderBadge(media, activeResult, true, activeMediaContentIdentity ?? undefined);
}

function formatConfidence(confidence: number | undefined): string {
  if (typeof confidence !== 'number' || Number.isNaN(confidence)) {
    return 'Confidence: N/A';
  }

  const normalized = confidence > 1 ? confidence : confidence * 100;
  const bounded = Math.max(0, Math.min(100, normalized));
  return `Confidence: ${bounded.toFixed(1)}%`;
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
