import type {
  CapturedFrame,
  VerifyResult,
  VideoFramesBatchMessage,
  VideoMetadataMessage,
  VideoMetadataPayload
} from '../shared/types';
import { debugLog } from '../shared/debug';
import { buildVideoUuid, getActiveAdapter, getAdapter } from './platforms';
import {
  addProcessingBatch,
  mergeSeekbarMarkers,
  removeDeepfakeSeekbarMarkers,
  removeProcessingBatch,
  setSeekbarHintElement,
  updateSeekbarOverlay
} from './seekbar-markers';
import {
  formatAgentBatchPillFact,
  odinPillBatchFailed,
  odinPillBatchFallback,
  odinPillDeepfakeStop,
  odinPillRemembered,
  odinPillSamplingFrame,
  odinPillSendingBatch,
  pushAnalysisPillFact
} from './analysis-status-pill';
import {
  currentPageVideoId,
  getMediaContentIdentity,
  isFeedScrollPage,
  isMainVideoPage,
  isFeedScrollVideo
} from './page-detection';
import {
  normalizeCardResult,
  updateAllButtonDisabledStates,
  scheduleReposition
} from './overlay-ui';
import {
  applyCheckFirstCachedState,
  authorizeCheckStartWithCache,
  prefetchCheckFirst,
  sendRuntimeMessage,
  sleep,
  syncActiveStateFromVisibleMedia,
  syncVerificationUi,
  upsertIdentityState
} from './verification-flow';
import {
  discardAudioCapture,
  hasPendingAudioAnalysis,
  sendAudioForAnalysis,
  setAudioProcessingState,
  startAudioCapture
} from './audio-analysis';
import { contentStore } from './content-state';
import type { FrameCaptureSession, VideoFramesBatchRuntimeResponse } from './content-types';

function isDocumentHidden(): boolean {
  return document.visibilityState === 'hidden';
}

export function normalizeDurationSeconds(durationSeconds: number): number | null {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return null;
  }

  return Number(durationSeconds.toFixed(1));
}


export function getVideoTotalSeconds(durationSeconds: number): number {
  return Math.max(1, Math.round(durationSeconds));
}


export function scheduleNextCapture(session: FrameCaptureSession, delayMs = contentStore.FRAME_CAPTURE_INTERVAL_MS): void {
  if (
    contentStore.activeFrameCaptureSession !== session ||
    session.stopped ||
    session.captureComplete ||
    isDocumentHidden()
  ) {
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


export function getFrameCaptureCompletionKey(metadata: VideoMetadataPayload): string | null {
  const normalizedDuration = normalizeDurationSeconds(metadata.duration_seconds);
  if (normalizedDuration === null) {
    return null;
  }

  return `${metadata.platform}:${metadata.video_id}:${normalizedDuration}`;
}


export function isFrameCaptureAlreadyCompleted(metadata: VideoMetadataPayload): boolean {
  const completionKey = getFrameCaptureCompletionKey(metadata);
  return completionKey ? contentStore.completedFrameCaptureKeys.has(completionKey) : false;
}


export function markFrameCaptureCompleted(metadata: VideoMetadataPayload): void {
  const completionKey = getFrameCaptureCompletionKey(metadata);
  if (!completionKey || contentStore.completedFrameCaptureKeys.has(completionKey)) {
    return;
  }

  contentStore.completedFrameCaptureKeys.set(completionKey, {
    completedAt: new Date().toISOString(),
    metadata
  });

  debugLog('[ODIN] Marked video capture complete:', {
    video_id: metadata.video_id,
    duration_seconds: metadata.duration_seconds,
    completion_key: completionKey
  });
}


export function releaseRegularVideoScanTrigger(videoId: string): void {
  if (contentStore.regularVideoScanState.currentVideoId === videoId) {
    contentStore.regularVideoScanState.scanTriggered = false;
  }
}


export function getRemainingDurationMs(media: HTMLVideoElement): number | null {
  if (!Number.isFinite(media.duration) || media.duration <= 0) {
    return null;
  }

  const remainingSeconds = media.duration - media.currentTime;
  if (!Number.isFinite(remainingSeconds)) {
    return null;
  }

  return Math.max(0, Math.round(remainingSeconds * 1000));
}


export function isNearMediaEnd(media: HTMLVideoElement, thresholdSeconds = 1): boolean {
  const remainingMs = getRemainingDurationMs(media);
  if (remainingMs === null) {
    return false;
  }

  return remainingMs <= thresholdSeconds * 1000;
}


export function restartShortsVideoFromBeginning(media: HTMLVideoElement): void {
  try {
    media.currentTime = 0;
    // Don't await seek or play — Twitter's streaming play() blocks 3-5s waiting for buffer.
    // The capture tick skips frames until readyState >= 2, so no lost frames.
  } catch (err) {
    console.warn('[ODIN] Failed to restart Short before scanning:', err);
  }
}


export function prepareShortsVideoForScan(media: HTMLVideoElement): boolean {
  if (!Number.isFinite(media.currentTime)) {
    return true;
  }

  if (media.currentTime > contentStore.SHORTS_RESTART_THRESHOLD_SECONDS) {
    const shouldSkipElapsedPart = window.confirm(
      `This Short is already at ${media.currentTime.toFixed(1)}s. Click OK to skip the earlier part and scan from here, or Cancel to restart from the beginning.`
    );
    if (shouldSkipElapsedPart) {
      return true;
    }
  } else if (media.currentTime <= 0.1) {
    return true;
  }

  restartShortsVideoFromBeginning(media);
  return true;
}


export async function authorizeShortsFrameSending(
  session: FrameCaptureSession,
  media: HTMLVideoElement
): Promise<boolean> {
  if (!contentStore.odinConsentAcceptedAt) {
    session.sendAuthorized = false;
    contentStore.shortsScanSession.sendAuthorized = false;
    return false;
  }
  const startOutcome = await authorizeCheckStartWithCache(media, session.metadata, session.platform, session.scanId);
  if (startOutcome === 'gated') {
    const contentIdentity = session.contentIdentity;
    upsertIdentityState(contentIdentity, {
      status: 'error',
      result: {
        trustLevel: 'gray',
        label: 'Setup required',
        reason: 'Complete setup in the ODIN side panel.',
        source: 'account-gate'
      },
      startedAt: Date.now(),
      requestId: contentStore.nextVerificationRequestId,
      lastMediaRef: media
    });
    syncActiveStateFromVisibleMedia(contentIdentity);
    stopFrameCaptureSession('account-gate');
    return false;
  }
  if (startOutcome === null) {
    const contentIdentity = session.contentIdentity;
    const current = contentStore.verificationByIdentity.get(contentIdentity);
    upsertIdentityState(contentIdentity, {
      status: 'error',
      result: {
        trustLevel: 'gray',
        label: 'Error',
        reason: "Couldn't reach ODIN. Check your connection and try again.",
        source: 'extension'
      },
      startedAt: current?.startedAt ?? Date.now(),
      requestId: current?.requestId ?? contentStore.nextVerificationRequestId++,
      lastMediaRef: media
    });
    syncActiveStateFromVisibleMedia(contentIdentity);
    stopFrameCaptureSession('check-start-failed', { session });
    return false;
  }

  if (startOutcome && startOutcome.found && startOutcome.verifyResult) {
    applyCheckFirstCachedState(media, session.metadata, session.contentIdentity, startOutcome);
    if (startOutcome.verifyResult.skipFrameCapture) {
      markFrameCaptureCompleted(session.metadata);
      pushAnalysisPillFact(odinPillRemembered());
      stopFrameCaptureSession('check-first-cache');
      return false;
    }
  }

  session.sendAuthorized = true;
  startAudioCapture(session.scanId, session.metadata.video_id, session.platform, media);
  contentStore.shortsScanSession.active = true;
  contentStore.shortsScanSession.startedByUser = true;
  contentStore.shortsScanSession.platform = session.platform;
  contentStore.shortsScanSession.currentVideoId = session.metadata.video_id;
  contentStore.shortsScanSession.currentScanId = session.scanId;
  contentStore.shortsScanSession.sendAuthorized = true;

  const contentIdentity = session.contentIdentity;
  const current = contentStore.verificationByIdentity.get(contentIdentity);
  const requestId = current?.requestId ?? contentStore.nextVerificationRequestId++;
  const pending = normalizeCardResult({
    trustLevel: 'yellow',
    label: 'Checking',
    reason: 'Sending buffered Short frames to the agent for analysis.',
    source: 'extension',
    isDeepfake: undefined
  });

  contentStore.hoveredMedia = media;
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


export async function authorizeRegularVideoFrameSending(
  session: FrameCaptureSession,
  media: HTMLVideoElement,
  metadata: VideoMetadataPayload
): Promise<boolean> {
  if (!contentStore.odinConsentAcceptedAt) {
    session.sendAuthorized = false;
    return false;
  }
  const startOutcome = await authorizeCheckStartWithCache(media, metadata, session.platform, session.scanId);
  if (startOutcome === 'gated') {
    const contentIdentity = session.contentIdentity;
    upsertIdentityState(contentIdentity, {
      status: 'error',
      result: {
        trustLevel: 'gray',
        label: 'Setup required',
        reason: 'Complete setup in the ODIN side panel.',
        source: 'account-gate'
      },
      startedAt: Date.now(),
      requestId: contentStore.nextVerificationRequestId,
      lastMediaRef: media
    });
    syncActiveStateFromVisibleMedia(contentIdentity);
    stopFrameCaptureSession('account-gate');
    return false;
  }
  if (startOutcome === null) {
    const contentIdentity = session.contentIdentity;
    const current = contentStore.verificationByIdentity.get(contentIdentity);
    upsertIdentityState(contentIdentity, {
      status: 'error',
      result: {
        trustLevel: 'gray',
        label: 'Error',
        reason: "Couldn't reach ODIN. Check your connection and try again.",
        source: 'extension'
      },
      startedAt: current?.startedAt ?? Date.now(),
      requestId: current?.requestId ?? contentStore.nextVerificationRequestId++,
      lastMediaRef: media
    });
    syncActiveStateFromVisibleMedia(contentIdentity);
    stopFrameCaptureSession('check-start-failed', { session });
    return false;
  }
  if (startOutcome && startOutcome.found && startOutcome.verifyResult) {
    applyCheckFirstCachedState(media, metadata, session.contentIdentity, startOutcome);
    if (startOutcome.verifyResult.skipFrameCapture) {
      markFrameCaptureCompleted(metadata);
      pushAnalysisPillFact(odinPillRemembered());
      stopFrameCaptureSession('check-first-cache');
      return false;
    }
  }

  session.sendAuthorized = true;
  startAudioCapture(session.scanId, metadata.video_id, session.platform, media);

  const contentIdentity = session.contentIdentity;
  const current = contentStore.verificationByIdentity.get(contentIdentity);
  const requestId = current?.requestId ?? contentStore.nextVerificationRequestId++;
  const pending = normalizeCardResult({
    trustLevel: 'yellow',
    label: 'Checking',
    reason: 'Sending buffered frames to the agent for analysis.',
    source: 'extension',
    isDeepfake: undefined
  });

  contentStore.hoveredMedia = media;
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


export async function startShortsScanForMedia(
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
    contentStore.shortsScanSession.active = true;
    contentStore.shortsScanSession.startedByUser = true;
    contentStore.shortsScanSession.platform = adapter.key;
  }

  if (
    contentStore.activeFrameCaptureSession?.metadata.video_id === metadata.video_id &&
    !contentStore.activeFrameCaptureSession.stopped
  ) {
    if (options.authorizeSending && !contentStore.activeFrameCaptureSession.sendAuthorized) {
      const authorized = await authorizeShortsFrameSending(contentStore.activeFrameCaptureSession, media);
      if (!authorized) {
        return false;
      }
    }
    return true;
  }

  const canScan = options.userInitiated ? prepareShortsVideoForScan(media) : true;
  if (!canScan) {
    contentStore.shortsScanSession.currentVideoId = metadata.video_id;
    contentStore.shortsScanSession.currentScanId = null;
    debugLog('[ODIN] User skipped Short restart for scan:', {
      video_id: metadata.video_id,
      reason: options.reason
    });
    return false;
  }

  if (
    contentStore.activeFrameCaptureSession &&
    contentStore.activeFrameCaptureSession.metadata.video_id !== metadata.video_id
  ) {
    await flushAndStopActiveFrameCapture(`${options.reason}-restart`);
  }

  contentStore.hoveredMedia = media;

  const session = startFrameCaptureSession(media, metadata, {
    sendAuthorized: options.authorizeSending
  });
  if (!session) {
    return false;
  }

  contentStore.shortsScanSession.platform = adapter.key;
  contentStore.shortsScanSession.currentVideoId = metadata.video_id;
  contentStore.shortsScanSession.currentScanId = session.scanId;
  contentStore.shortsScanSession.sendAuthorized = options.authorizeSending;

  if (options.authorizeSending) {
    const authorized = await authorizeShortsFrameSending(session, media);
    if (!authorized) {
      return false;
    }
  } else {
    updateAllButtonDisabledStates();
    scheduleReposition();
  }

  debugLog('[ODIN] Feed-scroll scan started:', {
    video_id: metadata.video_id,
    scan_id: session.scanId,
    reason: options.reason,
    user_initiated: options.userInitiated,
    send_authorized: options.authorizeSending,
    buffered_frames: session.pendingFrames.length
  });

  return true;
}


export function findVisibleFeedVideo(): HTMLVideoElement | null {
  return getActiveAdapter()?.findVisibleFeedVideo() ?? null;
}


export async function sendVideoMetadataMessage(payload: VideoMetadataPayload): Promise<void> {
  if (!contentStore.odinConsentAcceptedAt) {
    return;
  }
  const message: VideoMetadataMessage = {
    type: 'VIDEO_METADATA',
    payload
  };

  debugLog('[ODIN] YouTube metadata:', payload);
  await sendRuntimeMessage(message);
}


export function captureVideoFrameDataUrl(media: HTMLVideoElement): { dataUrl: string; mimeType: string; sizeBytes: number } | null {
  try {
    const width = media.videoWidth;
    const height = media.videoHeight;
    if (!width || !height) {
      return null;
    }

    const canvas = document.createElement('canvas');
    canvas.width = contentStore.FRAME_CAPTURE_WIDTH;
    canvas.height = contentStore.FRAME_CAPTURE_HEIGHT;

    const canvasCtx = canvas.getContext('2d', { willReadFrequently: true });
    if (!canvasCtx) {
      return null;
    }

    canvasCtx.imageSmoothingEnabled = true;
    canvasCtx.imageSmoothingQuality = 'high';
    canvasCtx.fillStyle = '#000000';
    canvasCtx.fillRect(0, 0, canvas.width, canvas.height);

    const scale = Math.min(canvas.width / width, canvas.height / height);
    const drawWidth = Math.round(width * scale);
    const drawHeight = Math.round(height * scale);
    const left = Math.round((canvas.width - drawWidth) / 2);
    const top = Math.round((canvas.height - drawHeight) / 2);
    canvasCtx.drawImage(media, left, top, drawWidth, drawHeight);

    const mimeType = 'image/jpeg';
    const dataUrl = canvas.toDataURL(mimeType, contentStore.FRAME_CAPTURE_JPEG_QUALITY);
    const base64 = dataUrl.split(',')[1] ?? '';
    const sizeBytes = Math.floor(base64.length * 0.75);
    return { dataUrl, mimeType, sizeBytes };
  } catch (err) {
    console.warn('[ODIN] Failed to capture frame data URL:', err);
    return null;
  }
}


function batchFailureReason(error: unknown): string {
  const normalized = typeof error === 'string' ? error.toLowerCase() : '';
  if (normalized.includes('401') || normalized.includes('unauthorized')) {
    return 'Please sign in to keep checking this video.';
  }
  if (normalized.includes('403') || normalized.includes('forbidden')) {
    return 'Complete ODIN setup to keep checking this video.';
  }
  if (
    normalized.includes('408') ||
    normalized.includes('429') ||
    normalized.includes('5xx') ||
    normalized.includes('500') ||
    normalized.includes('502') ||
    normalized.includes('503') ||
    normalized.includes('504') ||
    normalized.includes('timeout') ||
    normalized.includes('network') ||
    normalized.includes('unavailable')
  ) {
    return "Couldn't reach ODIN. Check your connection and try again.";
  }
  return "ODIN couldn't analyse this video. Try again later.";
}


function applyFailedBatch(
  session: FrameCaptureSession,
  error: unknown,
  shouldSyncUi: boolean
): void {
  session.consecutiveBatchFailures += 1;
  const reason = batchFailureReason(error);
  pushAnalysisPillFact(odinPillBatchFailed());
  if (session.consecutiveBatchFailures < 2) {
    return;
  }

  stopFrameCaptureSession('batch-failures', { session });
  const contentIdentity = session.contentIdentity;
  const current = contentStore.verificationByIdentity.get(contentIdentity);
  upsertIdentityState(contentIdentity, {
    status: 'error',
    result: {
      trustLevel: 'gray',
      label: 'Error',
      reason,
      source: 'agent',
      isDeepfake: undefined
    },
    startedAt: current?.startedAt ?? Date.now(),
    requestId: current?.requestId ?? contentStore.nextVerificationRequestId++,
    lastMediaRef: session.media
  });
  if (shouldSyncUi) {
    syncVerificationUi(contentIdentity);
  }
}


export async function blobToDataUrl(blob: Blob): Promise<string> {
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


export function clearFrameCaptureTimers(session: FrameCaptureSession): void {
  if (session.captureTimerId !== null) {
    window.clearTimeout(session.captureTimerId);
    session.captureTimerId = null;
  }
  if (session.flushTimerId !== null) {
    window.clearInterval(session.flushTimerId);
    session.flushTimerId = null;
  }
}


export function handleFrameCaptureVisibilityChange(): void {
  const session = contentStore.activeFrameCaptureSession;
  if (
    document.visibilityState !== 'visible' ||
    !session ||
    session.stopped ||
    session.captureComplete ||
    session.captureTimerId !== null
  ) {
    return;
  }

  void captureFrameTick(session, performance.now());
}


function recordCapturedFrame(session: FrameCaptureSession, frame: CapturedFrame): void {
  session.capturedCount += 1;
  session.pendingFrames.push(frame);
  if (!session.sendAuthorized && session.pendingFrames.length > contentStore.FRAME_BATCH_SIZE) {
    session.pendingFrames.splice(0, session.pendingFrames.length - contentStore.FRAME_BATCH_SIZE);
  }
}


async function completeFrameLimit(session: FrameCaptureSession): Promise<void> {
  session.captureComplete = true;
  session.truncated = true;
  clearFrameCaptureTimers(session);
  if (!session.sendAuthorized) {
    return;
  }
  await flushCapturedFrames(session, { final: true });
  stopFrameCaptureSession('frame-limit', { keepAudio: true, session });
}


export function clearShortsScrollTimer(): void {
  if (contentStore.shortsScanSession.scrollTimerId !== null) {
    window.clearTimeout(contentStore.shortsScanSession.scrollTimerId);
    contentStore.shortsScanSession.scrollTimerId = null;
  }
}


export function stopShortsScanSession(reason: string): void {
  clearShortsScrollTimer();
  contentStore.shortsScanSession.active = false;
  contentStore.shortsScanSession.startedByUser = false;
  contentStore.shortsScanSession.currentVideoId = null;
  contentStore.shortsScanSession.currentScanId = null;
  contentStore.shortsScanSession.restarting = false;
  contentStore.shortsScanSession.sendAuthorized = false;
  stopFrameCaptureSession(reason);
}


export async function flushAndStopActiveFrameCapture(reason: string): Promise<void> {
  const session = contentStore.activeFrameCaptureSession;
  if (!session || session.stopped) {
    return;
  }

  await flushCapturedFrames(session, { final: true });
  if (contentStore.activeFrameCaptureSession === session) {
    stopFrameCaptureSession(reason);
  }
}


export function scheduleShortsScrollRestart(): void {
  if (
    !contentStore.shortsScanSession.active ||
    !contentStore.shortsScanSession.startedByUser ||
    contentStore.shortsScanSession.restarting
  ) {
    return;
  }

  clearShortsScrollTimer();
  contentStore.shortsScanSession.scrollTimerId = window.setTimeout(() => {
    contentStore.shortsScanSession.scrollTimerId = null;
    void restartShortsScanForVisibleVideo();
  }, contentStore.SHORTS_SCROLL_SCAN_DEBOUNCE_MS);
}


export function reconcileShortsScanSession(): void {
  if (!contentStore.shortsScanSession.active) {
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


export async function ensureShortsBufferingForVisibleVideo(): Promise<void> {
  if (!contentStore.extensionEnabled || !isFeedScrollPage() || contentStore.shortsScanSession.restarting) {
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

  void prefetchCheckFirst(metadata, adapter.key).catch(() => {});

  if (isFrameCaptureAlreadyCompleted(metadata)) {
    return;
  }

  if (
    contentStore.activeFrameCaptureSession?.metadata.video_id === metadata.video_id &&
    !contentStore.activeFrameCaptureSession.stopped
  ) {
    return;
  }

  contentStore.shortsScanSession.restarting = true;
  try {
    if (contentStore.activeFrameCaptureSession) {
      if (contentStore.activeFrameCaptureSession.sendAuthorized) {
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
    contentStore.shortsScanSession.restarting = false;
  }
}


export async function restartShortsScanForVisibleVideo(): Promise<void> {
  if (!contentStore.shortsScanSession.active || contentStore.shortsScanSession.restarting) {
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
    contentStore.shortsScanSession.currentVideoId === metadata.video_id &&
    contentStore.activeFrameCaptureSession?.metadata.video_id === metadata.video_id &&
    !contentStore.activeFrameCaptureSession.stopped
  ) {
    return;
  }

  contentStore.shortsScanSession.restarting = true;
  try {
    if (contentStore.activeFrameCaptureSession?.sendAuthorized) {
      await flushAndStopActiveFrameCapture('shorts-scroll-restart');
    } else {
      stopFrameCaptureSession('shorts-scroll-restart');
    }
    await startShortsScanForMedia(media, {
      userInitiated: false,
      authorizeSending: contentStore.shortsScanSession.sendAuthorized,
      reason: 'shorts-scroll'
    });
  } finally {
    contentStore.shortsScanSession.restarting = false;
  }
}


export async function reconcileRegularVideoScan(): Promise<void> {
  const adapter = getActiveAdapter();
  const platform = adapter?.key ?? 'unknown';

  if (!isMainVideoPage()) {
    contentStore.regularVideoScanState.currentVideoId = null;
    contentStore.regularVideoScanState.scanTriggered = false;
    return;
  }

  if (!adapter) return;

  const media = adapter.findMainVideoElement();
  if (!media) {
    debugLog(`[ODIN][${platform}] reconcileRegularVideoScan: no main video element found`);
    return;
  }

  const metadata = adapter.extractMetadata(media);
  if (!metadata) {
    debugLog(`[ODIN][${platform}] reconcileRegularVideoScan: extractMetadata returned null`);
    return;
  }

  void prefetchCheckFirst(metadata, adapter.key).catch(() => {});

  if (metadata.video_id !== contentStore.regularVideoScanState.currentVideoId) {
    contentStore.regularVideoScanState.currentVideoId = metadata.video_id;
    contentStore.regularVideoScanState.scanTriggered = false;
  }

  if (contentStore.regularVideoScanState.scanTriggered) {
    debugLog(`[ODIN][${platform}] reconcileRegularVideoScan: scan already triggered for ${metadata.video_id}`);
    return;
  }

  if (isFrameCaptureAlreadyCompleted(metadata)) {
    debugLog(`[ODIN][${platform}] reconcileRegularVideoScan: capture already completed for ${metadata.video_id}`);
    return;
  }

  if (
    contentStore.activeFrameCaptureSession?.metadata.video_id === metadata.video_id &&
    !contentStore.activeFrameCaptureSession.stopped
  ) {
    contentStore.regularVideoScanState.scanTriggered = true;
    return;
  }

  debugLog(`[ODIN][${platform}] reconcileRegularVideoScan: starting scan`, { video_id: metadata.video_id, url: metadata.url });
  contentStore.regularVideoScanState.scanTriggered = true;
  startFrameCaptureSession(media, metadata, { sendAuthorized: false });
}


export function createFrameCaptureScanId(metadata: VideoMetadataPayload): string {
  const randomPart =
    typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2);
  return `${metadata.video_id}:${Date.now()}:${randomPart}`;
}


export async function sendFrameBatch(session: FrameCaptureSession, message: VideoFramesBatchMessage): Promise<void> {
  if (!contentStore.odinConsentAcceptedAt) {
    return;
  }
  const batchIndex = message.payload.batch_index;
  try {
    const response = await sendRuntimeMessage(message);
    if (session.stopped) {
      return;
    }
    applyFrameBatchRuntimeResponse(session, response, batchIndex);
  } catch (err) {
    if (session.stopped) {
      return;
    }
    applyFrameBatchRuntimeResponse(session, {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    }, batchIndex);
  }
}


export function seekbarDurationHintFromSession(session: FrameCaptureSession): number {
  return Math.max(
    session.metadata.duration_seconds > 0 ? session.metadata.duration_seconds : 0,
    Number.isFinite(session.media.duration) && session.media.duration > 0 ? session.media.duration : 0
  );
}


export function frameBatchTimestampSpan(frames: CapturedFrame[]): { startSec: number; endSec: number } {
  let startSec = frames[0].timestamp_seconds;
  let endSec = frames[0].timestamp_seconds;
  for (let i = 1; i < frames.length; i++) {
    const t = frames[i].timestamp_seconds;
    startSec = Math.min(startSec, t);
    endSec = Math.max(endSec, t);
  }
  return { startSec, endSec };
}


function totalBatchesForProgress(session: FrameCaptureSession, batchIndex: number): number {
  return Math.max(
    batchIndex,
    Math.ceil(session.capturedCount / contentStore.FRAME_BATCH_SIZE)
  );
}


function enqueueFrameBatch(
  session: FrameCaptureSession,
  frames: CapturedFrame[],
  isFinalBatch: boolean
): void {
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
      is_final_batch: isFinalBatch,
      ...(isFinalBatch && session.truncated ? { truncated: true } : {}),
      frame_count: frames.length,
      page_url: window.location.href,
      sent_at: new Date().toISOString(),
      platform_name: getAdapter(session.platform).displayName,
      channel_name: session.metadata.channel_name,
      frames
    }
  };

  debugLog('[ODIN] Queuing frame batch:', {
    video_id: session.metadata.video_id,
    batch_index: sentBatchIndex,
    frame_count: frames.length,
    sequence_range: [frames[0]?.sequence_id, frames[frames.length - 1]?.sequence_id],
    frame_sizes: frames.map((frame) => frame.size_bytes),
    is_final_batch: message.payload.is_final_batch,
    truncated: message.payload.truncated
  });

  session.batchIndex += 1;
  updateSeekbarOverlay(session.metadata.video_id, contentStore.extensionEnabled);
  addProcessingBatch(session.metadata.video_id, session.scanId, sentBatchIndex, startSec, endSec, durationHint);
  pushAnalysisPillFact(
    odinPillSendingBatch(
      sentBatchIndex,
      frames.length,
      totalBatchesForProgress(session, sentBatchIndex)
    )
  );
  session.batchQueue.push(message);
}


async function drainFrameBatchQueue(session: FrameCaptureSession): Promise<void> {
  if (session.batchDrainPromise) {
    return session.batchDrainPromise;
  }

  const drain = (async () => {
    const worker = async (): Promise<void> => {
      while (!session.stopped && session.batchQueue.length > 0) {
        const message = session.batchQueue.shift();
        if (!message) {
          return;
        }
        session.activeBatchUploads += 1;
        try {
          await sendFrameBatch(session, message);
        } finally {
          session.activeBatchUploads -= 1;
        }
      }
    };

    await Promise.all([worker(), worker()]);
  })();

  session.batchDrainPromise = drain.finally(() => {
    session.batchDrainPromise = null;
  });
  return session.batchDrainPromise;
}


export async function flushCapturedFrames(session: FrameCaptureSession, options?: { final?: boolean }): Promise<void> {
  if (
    contentStore.deepfakeDetectedScanIds.has(session.scanId) ||
    contentStore.activeFrameCaptureSession !== session ||
    session.stopped
  ) {
    return;
  }

  if (!contentStore.odinConsentAcceptedAt || !session.sendAuthorized) {
    return;
  }

  while (session.pendingFrames.length >= contentStore.FRAME_BATCH_SIZE) {
    const takeCount = contentStore.FRAME_BATCH_SIZE;
    const frames = session.pendingFrames.splice(0, takeCount);
    enqueueFrameBatch(
      session,
      frames,
      options?.final === true && session.pendingFrames.length === 0
    );
  }

  if (options?.final && session.pendingFrames.length > 0) {
    const frames = session.pendingFrames.splice(0, session.pendingFrames.length);
    enqueueFrameBatch(session, frames, true);
  }

  if (session.batchQueue.length > 0 || session.activeBatchUploads > 0) {
    const drainPromise = drainFrameBatchQueue(session);
    if (options?.final) {
      await drainPromise;
    }
  }
}


function shouldSyncUiForBatchResponse(session: FrameCaptureSession): boolean {
  const active = contentStore.activeFrameCaptureSession;
  if (
    active?.contentIdentity === session.contentIdentity &&
    active.scanId !== session.scanId
  ) {
    return false;
  }
  return true;
}


function isDeepfakeBatchHit(
  normalized: VerifyResult,
  agent: VideoFramesBatchRuntimeResponse['agent']
): boolean {
  if (normalized.isDeepfake === true) {
    return true;
  }
  if (normalized.isDeepfake === false) {
    return false;
  }
  return agent?.batch_verdict === 'deepfake';
}


function isVisualVerificationComplete(
  session: FrameCaptureSession,
  normalized: VerifyResult,
  agent: VideoFramesBatchRuntimeResponse['agent']
): boolean {
  if (normalized.isDeepfake === false) {
    return true;
  }
  if (normalized.isDeepfake === true) {
    return false;
  }
  if (agent?.batch_verdict !== 'authentic') {
    return false;
  }
  return session.stopped || session.captureComplete;
}


function buildVisualCompleteResult(
  normalized: VerifyResult,
  agent: VideoFramesBatchRuntimeResponse['agent']
): VerifyResult {
  if (normalized.isDeepfake === false) {
    return normalized;
  }
  return normalizeCardResult({
    trustLevel: 'green',
    label: 'Authentic',
    reason: 'Visual scan completed without deepfake evidence.',
    confidence: typeof agent?.confidence === 'number' ? agent.confidence : normalized.confidence,
    source: 'agent',
    isDeepfake: false
  });
}


function handleDeepfakeDetected(
  session: FrameCaptureSession,
  normalized: VerifyResult,
  current: ReturnType<typeof contentStore.verificationByIdentity.get>
): void {
  contentStore.deepfakeDetectedScanIds.add(session.scanId);
  discardAudioCapture();
  stopFrameCaptureSession('deepfake-detected', { session, keepAudio: false });
  markFrameCaptureCompleted(session.metadata);

  const contentIdentity = session.contentIdentity;
  const deepfakeResult = normalizeCardResult({
    ...normalized,
    trustLevel: 'red',
    label: 'Deepfake: True',
    isDeepfake: true,
    reason: normalized.reason || 'At least one frame batch was deepfake.',
    source: normalized.source ?? 'agent'
  });

  upsertIdentityState(contentIdentity, {
    status: 'done',
    result: deepfakeResult,
    startedAt: current?.startedAt ?? Date.now(),
    requestId: current?.requestId ?? contentStore.nextVerificationRequestId++,
    lastMediaRef: session.media
  });

  pushAnalysisPillFact(odinPillDeepfakeStop());
  if (shouldSyncUiForBatchResponse(session)) {
    syncVerificationUi(contentIdentity);
  }

  debugLog('[ODIN] Deepfake detected; stopped capture and skipped audio:', {
    video_id: session.metadata.video_id,
    scan_id: session.scanId
  });
}


export function buildBatchReplyPillFact(
  agent: VideoFramesBatchRuntimeResponse['agent'],
  _normalized: VerifyResult,
  totalBatches?: number
): string {
  if (
    agent &&
    typeof agent.batch_index === 'number' &&
    typeof agent.batch_verdict === 'string'
  ) {
    return formatAgentBatchPillFact(agent, totalBatches ?? agent.batch_index);
  }
  return odinPillBatchFallback();
}


export function applyFrameBatchRuntimeResponse(
  session: FrameCaptureSession,
  response: unknown,
  batchIndex: number
): void {
  try {
    if (!response || typeof response !== 'object') {
      applyFailedBatch(session, undefined, shouldSyncUiForBatchResponse(session));
      removeProcessingBatch(session.metadata.video_id, session.scanId, batchIndex);
      return;
    }

    const expectedVideoUuid = buildVideoUuid(session.platform, session.metadata.video_id);
    const pageVideoId = currentPageVideoId();
    if (pageVideoId && pageVideoId !== session.metadata.video_id) {
      console.warn('[ODIN] Ignoring frame batch response for stale page video', {
        expected: session.metadata.video_id,
        page: pageVideoId
      });
      return;
    }

    const batchResponse = response as VideoFramesBatchRuntimeResponse & {
      video_uuid?: string;
    };

    if (batchResponse.ok !== false) {
      session.consecutiveBatchFailures = 0;
    }
    if (
      batchResponse.video_uuid &&
      batchResponse.video_uuid !== expectedVideoUuid
    ) {
      console.warn('[ODIN] Ignoring frame batch response for mismatched video_uuid', {
        expected: expectedVideoUuid,
        received: batchResponse.video_uuid
      });
      return;
    }

    if (
      contentStore.activeFrameCaptureSession &&
      contentStore.activeFrameCaptureSession.contentIdentity === session.contentIdentity &&
      contentStore.activeFrameCaptureSession.scanId !== session.scanId
    ) {
      return;
    }

    if (contentStore.deepfakeDetectedScanIds.has(session.scanId)) {
      return;
    }

    const shouldSyncUi = shouldSyncUiForBatchResponse(session);

    debugLog('[ODIN] Agent reply received:', {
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

    const contentIdentity = session.contentIdentity;
    const current = contentStore.verificationByIdentity.get(contentIdentity);
    const batchAggregate = batchResponse.aggregate
      ? normalizeCardResult(batchResponse.aggregate)
      : null;

    if (batchResponse.frameMarkers && batchResponse.frameMarkers.length > 0) {
      const durationHint = Math.max(
        session.metadata.duration_seconds > 0 ? session.metadata.duration_seconds : 0,
        Number.isFinite(session.media.duration) && session.media.duration > 0 ? session.media.duration : 0
      );
      if (batchAggregate?.isDeepfake === false) {
        removeDeepfakeSeekbarMarkers(session.metadata.video_id);
      }
      const markersToMerge =
        batchAggregate?.isDeepfake === false
          ? batchResponse.frameMarkers.filter((m) => m.kind === 'authentic')
          : batchResponse.frameMarkers;
      if (markersToMerge.length > 0) {
        mergeSeekbarMarkers(session.metadata.video_id, markersToMerge, durationHint);
        updateSeekbarOverlay(session.metadata.video_id, contentStore.extensionEnabled);
      }
    }

    if (batchResponse.aggregate) {
      const normalized = batchAggregate ?? normalizeCardResult(batchResponse.aggregate);

      if (isDeepfakeBatchHit(normalized, batchResponse.agent)) {
        handleDeepfakeDetected(session, normalized, current);
        return;
      }

      pushAnalysisPillFact(
        buildBatchReplyPillFact(
          batchResponse.agent,
          normalized,
          totalBatchesForProgress(session, batchResponse.agent?.batch_index ?? batchIndex)
        )
      );
      if (isVisualVerificationComplete(session, normalized, batchResponse.agent)) {
        const completeResult = buildVisualCompleteResult(normalized, batchResponse.agent);
        if (hasPendingAudioAnalysis(session)) {
          setAudioProcessingState(session);
          sendAudioForAnalysis(session);
        } else {
          if (completeResult.isDeepfake === false) {
            removeDeepfakeSeekbarMarkers(session.metadata.video_id);
            updateSeekbarOverlay(session.metadata.video_id, contentStore.extensionEnabled);
          }
          upsertIdentityState(contentIdentity, {
            status: 'done',
            result: completeResult,
            startedAt: current?.startedAt ?? Date.now(),
            requestId: current?.requestId ?? contentStore.nextVerificationRequestId++,
            lastMediaRef: session.media
          });
          if (shouldSyncUi) {
            syncVerificationUi(contentIdentity);
          }
        }
      } else {
        upsertIdentityState(contentIdentity, {
          status: 'checking',
          result: normalized,
          startedAt: current?.startedAt ?? Date.now(),
          requestId: current?.requestId ?? contentStore.nextVerificationRequestId++,
          lastMediaRef: session.media
        });
        if (shouldSyncUi) {
          syncVerificationUi(contentIdentity);
        }
      }
      return;
    }

    if (batchResponse.ok === false) {
      applyFailedBatch(session, batchResponse.error, shouldSyncUi);
    }
  } finally {
    removeProcessingBatch(session.metadata.video_id, session.scanId, batchIndex);
  }
}


export function stopFrameCaptureSession(
  reason: string,
  { keepAudio = false, session: targetSession }: { keepAudio?: boolean; session?: FrameCaptureSession } = {}
): void {
  const session = targetSession ?? contentStore.activeFrameCaptureSession;
  if (!session || session.stopped) {
    return;
  }

  if (!keepAudio) {
    discardAudioCapture();
  }
  session.stopped = true;
  clearFrameCaptureTimers(session);
  session.batchQueue.length = 0;
  if (!session.sendAuthorized) {
    releaseRegularVideoScanTrigger(session.metadata.video_id);
  }
  debugLog('[ODIN] Stopped frame capture session:', {
    reason,
    video_id: session.metadata.video_id,
    captured_total: session.capturedCount
  });
  if (contentStore.activeFrameCaptureSession === session) {
    contentStore.activeFrameCaptureSession = null;
  }
}


export async function finalizeFrameCaptureSession(session: FrameCaptureSession, reason: string): Promise<void> {
  await flushCapturedFrames(session, { final: true });
  markFrameCaptureCompleted(session.metadata);
  stopFrameCaptureSession(reason, { keepAudio: true });
}


export async function captureFrameTick(session: FrameCaptureSession, tickStart = performance.now()): Promise<void> {
  if (contentStore.activeFrameCaptureSession !== session || session.stopped || session.inFlight) {
    return;
  }

  if (isDocumentHidden()) {
    if (session.captureTimerId !== null) {
      window.clearTimeout(session.captureTimerId);
      session.captureTimerId = null;
    }
    return;
  }

  session.inFlight = true;
  const nextTickDelay = (): number => Math.max(0, contentStore.FRAME_CAPTURE_INTERVAL_MS - (performance.now() - tickStart));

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
        debugLog('[ODIN] Buffered capture complete; waiting for send authorization:', {
          video_id: session.metadata.video_id,
          captured_total: session.capturedCount,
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

    if (session.capturedCount >= contentStore.MAX_FRAMES_PER_SCAN) {
      await completeFrameLimit(session);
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

      if (contentStore.activeFrameCaptureSession !== session || session.stopped) {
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

          recordCapturedFrame(session, finalFrame);

          debugLog('[ODIN] Captured final frame near video end:', {
            video_id: session.metadata.video_id,
            sequence_id: finalFrame.sequence_id,
            timestamp: finalFrame.timestamp_seconds,
            size_bytes: finalFrame.size_bytes
          });

          if (session.capturedCount >= contentStore.MAX_FRAMES_PER_SCAN) {
            await completeFrameLimit(session);
            return;
          }
          await flushCapturedFrames(session);
        }
      }

      if (!session.sendAuthorized) {
        session.captureComplete = true;
        clearFrameCaptureTimers(session);
        debugLog('[ODIN] Buffered capture complete near video end; waiting for send authorization:', {
          video_id: session.metadata.video_id,
          captured_total: session.capturedCount,
          pending_total: session.pendingFrames.length
        });
        return;
      }

      await finalizeFrameCaptureSession(session, 'video-ended');
      return;
    }

    const captured = captureVideoFrameDataUrl(media);
    if (!captured) {
      session.consecutiveNullCaptures += 1;
      if (
        session.consecutiveNullCaptures >= 8 &&
        !session.captureErrorReported
      ) {
        session.captureErrorReported = true;
        const contentIdentity = session.contentIdentity;
        const current = contentStore.verificationByIdentity.get(contentIdentity);
        upsertIdentityState(contentIdentity, {
          status: 'error',
          result: {
            trustLevel: 'gray',
            label: 'Error',
            reason: "This video can't be analysed in this player",
            source: 'extension',
            isDeepfake: undefined
          },
          startedAt: current?.startedAt ?? Date.now(),
          requestId: current?.requestId ?? contentStore.nextVerificationRequestId++,
          lastMediaRef: media
        });
        syncActiveStateFromVisibleMedia(contentIdentity);
        syncVerificationUi(contentIdentity);
        stopFrameCaptureSession('capture-unavailable', { session });
      }
      return;
    }

    session.consecutiveNullCaptures = 0;

    const frame: CapturedFrame = {
      sequence_id: ++session.sequence,
      timestamp_seconds: Number(media.currentTime.toFixed(3)),
      captured_at: new Date().toISOString(),
      mime_type: captured.mimeType,
      size_bytes: captured.sizeBytes,
      data_url: captured.dataUrl
    };

    recordCapturedFrame(session, frame);

    const reachedFrameLimit = session.capturedCount >= contentStore.MAX_FRAMES_PER_SCAN;
    if (reachedFrameLimit) {
      await completeFrameLimit(session);
      return;
    }

    if (!session.stopped && contentStore.activeFrameCaptureSession === session) {
      scheduleNextCapture(session, nextTickDelay());
    }

    await flushCapturedFrames(session);

    if (session.sendAuthorized && session.sequence > 0 && session.sequence % 10 === 0) {
      pushAnalysisPillFact(odinPillSamplingFrame(session.sequence));
    }

    debugLog('[ODIN] Captured frame:', {
      video_id: session.metadata.video_id,
      sequence_id: frame.sequence_id,
      timestamp: frame.timestamp_seconds,
      size_bytes: frame.size_bytes
    });
  } finally {
    session.inFlight = false;

    if (
      !session.stopped &&
      contentStore.activeFrameCaptureSession === session &&
      session.captureTimerId === null &&
      !isDocumentHidden()
    ) {
      scheduleNextCapture(session, nextTickDelay());
    }
  }
}


export function startFrameCaptureSession(
  media: HTMLVideoElement,
  metadata: VideoMetadataPayload,
  options?: { sendAuthorized?: boolean; scanId?: string }
): FrameCaptureSession | null {
  if (isFrameCaptureAlreadyCompleted(metadata)) {
    debugLog('[ODIN] Not starting capture for completed video:', {
      video_id: metadata.video_id,
      duration_seconds: metadata.duration_seconds
    });
    return null;
  }

  const contentIdentity = getMediaContentIdentity(media);
  const sessionKey = `${metadata.video_id}|${contentIdentity}`;
  if (contentStore.activeFrameCaptureSession?.sessionKey === sessionKey && !contentStore.activeFrameCaptureSession.stopped) {
    return contentStore.activeFrameCaptureSession;
  }

  stopFrameCaptureSession('start-new-session');
  removeDeepfakeSeekbarMarkers(metadata.video_id);

  const session: FrameCaptureSession = {
    scanId: options?.scanId ?? createFrameCaptureScanId(metadata),
    sessionKey,
    contentIdentity,
    platform: metadata.platform,
    media,
    metadata,
    startedAtMs: performance.now(),
    sequence: 0,
    batchIndex: 1,
    capturedCount: 0,
    pendingFrames: [],
    batchQueue: [],
    activeBatchUploads: 0,
    batchDrainPromise: null,
    consecutiveNullCaptures: 0,
    captureErrorReported: false,
    consecutiveBatchFailures: 0,
    captureTimerId: null,
    flushTimerId: null,
    inFlight: false,
    sendAuthorized: Boolean(contentStore.odinConsentAcceptedAt) && (options?.sendAuthorized ?? true),
    captureComplete: false,
    stopped: false,
    truncated: false
  };

  contentStore.activeFrameCaptureSession = session;
  setSeekbarHintElement(media);
  void captureFrameTick(session, performance.now());

  debugLog('[ODIN] Started frame capture session:', {
    scan_id: session.scanId,
    video_id: metadata.video_id,
    url: metadata.url,
    frame_size: `${contentStore.FRAME_CAPTURE_WIDTH}x${contentStore.FRAME_CAPTURE_HEIGHT}`,
    fps: contentStore.FRAME_CAPTURE_FPS,
    batch_size: contentStore.FRAME_BATCH_SIZE
  });

  return session;
}


export function startAuthorizedAudioCapture(session: FrameCaptureSession): void {
  if (!session.sendAuthorized || session.stopped) {
    return;
  }
  startAudioCapture(session.scanId, session.metadata.video_id, session.platform, session.media);
}
