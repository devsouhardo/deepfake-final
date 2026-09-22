import type {
  CheckFirstRecord,
  CheckStartServiceResponse,
  Platform,
  RuntimeMessage,
  VerifyMediaMessage,
  VerifyResult,
  VideoMetadataPayload
} from '../shared/types';
import { debugLog } from '../shared/debug';
import { SUPABASE_SESSION_STORAGE_KEY } from '../shared/storage-keys';
import { checkFirstToVerifyResult } from '../shared/trust';
import { isSupportedVideoPageUrl } from '../shared/platform';
import {
  odinPillGate,
  odinPillQueued,
  odinPillRemembered,
  pushAnalysisPillFact,
  resetAnalysisPillSession,
  syncAnalysisStatusPill
} from './analysis-status-pill';
import {
  mergeSeekbarMarkers,
  mergeSeekbarRanges,
  removeDeepfakeSeekbarMarkers,
  updateSeekbarOverlay
} from './seekbar-markers';
import {
  authorizeRegularVideoFrameSending,
  createFrameCaptureScanId,
  getVideoTotalSeconds,
  isFrameCaptureAlreadyCompleted,
  markFrameCaptureCompleted,
  restartShortsVideoFromBeginning,
  sendVideoMetadataMessage,
  startAuthorizedAudioCapture,
  startFrameCaptureSession,
  startShortsScanForMedia,
  stopFrameCaptureSession
} from './frame-capture';
import { buildVideoUuid, getActiveAdapter, getAdapter } from './platforms';
import {
  getMediaUrl,
  getMediaContentIdentity,
  extractContentData,
  hasChromeRuntimeApi,
  hasChromeStorageApi,
  isFeedScrollVideo,
  isMediaVisible,
  normalizeUrl
} from './page-detection';
import {
  collectVerifiableMedia,
  normalizeCardResult,
  updateAllButtonDisabledStates,
  scheduleReposition,
  hideStatusDot,
  renderBadge,
  showStatusDot
} from './overlay-ui';
import { contentStore } from './content-state';
import type { MediaElement, VerificationIdentityState } from './content-types';
import { shutdownAfterContextLoss } from './bootstrap';

type CheckFirstLookupResponse = {
  ok?: boolean;
  found?: boolean;
  record?: CheckFirstRecord;
  verifyResult?: VerifyResult;
  error?: string;
  video_uuid?: string;
};

type CheckStartOutcome = 'gated' | CheckFirstLookupResponse | null;

const CHECK_FIRST_TIMING = 'odin-check-first';

export function markCheckFirstTiming(label: string): void {
  try {
    performance.mark(`${CHECK_FIRST_TIMING}:${label}`);
  } catch {
    // ignore
  }
}

export function measureCheckFirstTiming(from: string, to: string): void {
  try {
    performance.measure(`${CHECK_FIRST_TIMING}:${from}->${to}`, `${CHECK_FIRST_TIMING}:${from}`, `${CHECK_FIRST_TIMING}:${to}`);
    const entries = performance.getEntriesByName(`${CHECK_FIRST_TIMING}:${from}->${to}`);
    const last = entries[entries.length - 1];
    if (last) {
      debugLog('[ODIN] timing', `${from}->${to}`, `${last.duration.toFixed(1)}ms`);
    }
  } catch {
    // ignore
  }
}

export async function hasSupabaseSession(): Promise<boolean> {
  if (!hasChromeStorageApi()) {
    return false;
  }
  try {
    const data = await browser.storage.local.get(SUPABASE_SESSION_STORAGE_KEY);
    const session = data[SUPABASE_SESSION_STORAGE_KEY] as { access_token?: string } | undefined;
    return typeof session?.access_token === 'string' && session.access_token.length > 0;
  } catch {
    return false;
  }
}

export function getCachedCheckFirstLookup(videoUuid: string): CheckFirstLookupResponse | null {
  const cache = contentStore.checkFirstByVideoUuid;
  if (!cache) {
    return null;
  }
  const entry = cache.get(videoUuid);
  if (!entry) {
    return null;
  }
  if (Date.now() - entry.fetchedAt > contentStore.CHECK_FIRST_PREFETCH_TTL_MS) {
    cache.delete(videoUuid);
    return null;
  }
  return {
    ok: true,
    found: entry.found,
    record: entry.record,
    verifyResult: entry.verifyResult,
    video_uuid: entry.video_uuid
  };
}

function storeCheckFirstLookup(videoUuid: string, lookup: CheckFirstLookupResponse): void {
  const cache = contentStore.checkFirstByVideoUuid;
  if (!cache) {
    return;
  }
  cache.set(videoUuid, {
    found: Boolean(lookup.found),
    record: lookup.record,
    verifyResult: lookup.verifyResult,
    fetchedAt: Date.now(),
    video_uuid: videoUuid
  });
}

export async function prefetchCheckFirst(
  metadata: VideoMetadataPayload,
  platform: Platform
): Promise<void> {
  try {
    if (!contentStore.odinConsentAcceptedAt) {
      return;
    }
    if (!contentStore.extensionEnabled) {
      return;
    }
    if (!(await hasSupabaseSession())) {
      return;
    }

    const videoUuid = buildVideoUuid(platform, metadata.video_id);
    if (getCachedCheckFirstLookup(videoUuid)) {
      return;
    }

    const inFlight = contentStore.checkFirstPrefetchInFlight;
    if (!inFlight || inFlight.has(videoUuid)) {
      return;
    }

    inFlight.add(videoUuid);
    markCheckFirstTiming('prefetch-start');
    try {
      const lookup = await lookupCheckFirstFromBackend(metadata, platform);
      if (lookup?.ok !== false) {
        storeCheckFirstLookup(videoUuid, {
          ok: true,
          found: Boolean(lookup?.found),
          record: lookup?.record,
          verifyResult: lookup?.verifyResult ?? (lookup?.record ? checkFirstToVerifyResult(lookup.record) : undefined),
          video_uuid: videoUuid
        });
      }
      markCheckFirstTiming('prefetch-done');
      measureCheckFirstTiming('prefetch-start', 'prefetch-done');
    } catch (err) {
      debugLog('[ODIN] check_first prefetch skipped:', err);
    } finally {
      inFlight.delete(videoUuid);
    }
  } catch (err) {
    debugLog('[ODIN] check_first prefetch failed:', err);
  }
}

export async function resolveCheckFirstForClick(
  metadata: VideoMetadataPayload,
  platform: Platform
): Promise<CheckFirstLookupResponse | null> {
  if (!contentStore.odinConsentAcceptedAt) {
    return null;
  }
  const videoUuid = buildVideoUuid(platform, metadata.video_id);
  const cached = getCachedCheckFirstLookup(videoUuid);
  if (cached) {
    markCheckFirstTiming('cache-hit');
    return cached;
  }

  markCheckFirstTiming('lookup-start');
  const lookup = await lookupCheckFirstFromBackend(metadata, platform);
  markCheckFirstTiming('lookup-done');
  measureCheckFirstTiming('lookup-start', 'lookup-done');
  if (lookup?.ok !== false) {
    storeCheckFirstLookup(videoUuid, {
      ok: true,
      found: Boolean(lookup?.found),
      record: lookup?.record,
      verifyResult: lookup?.verifyResult ?? (lookup?.record ? checkFirstToVerifyResult(lookup.record) : undefined),
      video_uuid: videoUuid
    });
  }
  return lookup;
}

export function requestCheckStartInBackground(
  media: HTMLVideoElement,
  metadata: VideoMetadataPayload,
  platform: Platform,
  scanId?: string
): void {
  void requestCheckStart(media, metadata, platform, scanId).catch((err) => {
    debugLog('[ODIN] background check/start failed:', err);
  });
}

export async function authorizeCheckStartWithCache(
  media: HTMLVideoElement,
  metadata: VideoMetadataPayload,
  platform: Platform,
  scanId?: string
): Promise<CheckStartOutcome> {
  const cachedLookup = await resolveCheckFirstForClick(metadata, platform);
  if (cachedLookup?.found && cachedLookup.verifyResult?.skipFrameCapture) {
    requestCheckStartInBackground(media, metadata, platform, scanId);
    return cachedLookup;
  }

  markCheckFirstTiming('check-start');
  const startOutcome = await requestCheckStart(media, metadata, platform, scanId);
  markCheckFirstTiming('check-start-done');
  measureCheckFirstTiming('check-start', 'check-start-done');
  return startOutcome;
}

export function warmServiceWorker(): void {
  if (!hasChromeRuntimeApi()) {
    return;
  }
  void browser.runtime.sendMessage({ type: 'PING' }).catch(() => {
    // service worker may be cold; ignore
  });
}

export function getCheckingIdentity(): string | null {
  if (contentStore.shortsScanSession.active && contentStore.shortsScanSession.sendAuthorized) {
    const captureIdentity = contentStore.activeFrameCaptureSession?.contentIdentity;
    if (captureIdentity) {
      const captureState = contentStore.verificationByIdentity.get(captureIdentity);
      if (captureState?.status === 'checking') {
        return captureIdentity;
      }
    }
  }

  for (const [identity, identityState] of contentStore.verificationByIdentity.entries()) {
    if (identityState.status === 'checking') {
      return identity;
    }
  }

  return null;
}


export function pickVisibleMediaForIdentity(identity: string): MediaElement | null {
  if (contentStore.hoveredMedia && isMediaVisible(contentStore.hoveredMedia) && getMediaContentIdentity(contentStore.hoveredMedia) === identity) {
    return contentStore.hoveredMedia;
  }

  if (contentStore.activeMedia && isMediaVisible(contentStore.activeMedia) && getMediaContentIdentity(contentStore.activeMedia) === identity) {
    return contentStore.activeMedia;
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


export function syncActiveStateFromVisibleMedia(preferredIdentity?: string): void {
  const hoveredIdentity =
    contentStore.hoveredMedia && isMediaVisible(contentStore.hoveredMedia) ? getMediaContentIdentity(contentStore.hoveredMedia) : null;
  let targetIdentity = preferredIdentity ?? contentStore.activeMediaContentIdentity;

  if (!targetIdentity || !contentStore.verificationByIdentity.has(targetIdentity)) {
    targetIdentity = hoveredIdentity && contentStore.verificationByIdentity.has(hoveredIdentity) ? hoveredIdentity : null;
  }

  if (!targetIdentity) {
    contentStore.activeMedia = null;
    contentStore.activeResult = null;
    contentStore.activeMediaContentIdentity = null;
    contentStore.isCheckingActive = false;
    hideStatusDot();
    return;
  }

  const identityState = contentStore.verificationByIdentity.get(targetIdentity);
  if (!identityState) {
    contentStore.activeMedia = null;
    contentStore.activeResult = null;
    contentStore.activeMediaContentIdentity = null;
    contentStore.isCheckingActive = false;
    hideStatusDot();
    return;
  }

  contentStore.activeMediaContentIdentity = targetIdentity;
  contentStore.activeResult = identityState.result;
  contentStore.isCheckingActive = identityState.status === 'checking';
  const targetMedia = pickVisibleMediaForIdentity(targetIdentity);
  contentStore.activeMedia = targetMedia;

  if (targetMedia && isMediaVisible(targetMedia)) {
    showStatusDot(targetMedia);
  } else {
    hideStatusDot();
  }
}


export function syncVerificationUi(contentIdentity: string): void {
  syncActiveStateFromVisibleMedia(contentIdentity);
  const identityState = contentStore.verificationByIdentity.get(contentIdentity);
  if (identityState?.status === 'done' || identityState?.status === 'error') {
    resetAnalysisPillSession();
  }
  updateAllButtonDisabledStates();
  scheduleReposition();
}


export function upsertIdentityState(
  identity: string,
  update: Omit<VerificationIdentityState, 'updatedAt'>
): VerificationIdentityState {
  const nextState: VerificationIdentityState = {
    ...update,
    updatedAt: Date.now()
  };
  contentStore.verificationByIdentity.set(identity, nextState);
  pruneVerificationState();
  return nextState;
}

/** Show checking UI immediately (button spinner, disabled other videos) before async work. */

export function beginCheckingForMedia(
  media: MediaElement,
  contentIdentity: string,
  reason = 'Preparing verification…'
): number {
  const requestId = contentStore.nextVerificationRequestId++;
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
  pushAnalysisPillFact(odinPillQueued());
  syncActiveStateFromVisibleMedia(contentIdentity);
  renderBadge(media, pending, false, contentIdentity);
  updateAllButtonDisabledStates();
  syncAnalysisStatusPill({
    enabled: contentStore.extensionEnabled,
    checking: true,
    media: isMediaVisible(media) ? media : null
  });
  scheduleReposition();
  return requestId;
}


export function pruneVerificationState(): void {
  const now = Date.now();
  for (const [identity, identityState] of contentStore.verificationByIdentity.entries()) {
    if (now - identityState.updatedAt > contentStore.VERIFICATION_TTL_MS) {
      contentStore.verificationByIdentity.delete(identity);
      if (contentStore.activeMediaContentIdentity === identity) {
        contentStore.activeMedia = null;
        contentStore.activeResult = null;
        contentStore.activeMediaContentIdentity = null;
        contentStore.isCheckingActive = false;
      }
    }
  }

  while (contentStore.verificationByIdentity.size > contentStore.MAX_VERIFICATION_IDENTITIES) {
    let oldestIdentity: string | null = null;
    let oldestUpdatedAt = Number.POSITIVE_INFINITY;
    for (const [identity, identityState] of contentStore.verificationByIdentity.entries()) {
      if (identityState.updatedAt < oldestUpdatedAt) {
        oldestUpdatedAt = identityState.updatedAt;
        oldestIdentity = identity;
      }
    }
    if (!oldestIdentity) {
      break;
    }
    contentStore.verificationByIdentity.delete(oldestIdentity);
  }
}


export async function verifyMedia(
  media: MediaElement,
  mediaUrl: string,
  frameDataUrl: string | null,
  signature: string,
  extracted: { url: string; platform: Platform } | null,
  contentIdentity: string,
  requestId: number
): Promise<void> {
  const mediaId = String(contentStore.nextId++);

  const message: VerifyMediaMessage = {
    type: 'VERIFY_MEDIA',
    payload: {
      mediaId,
      mediaUrl,
      effectiveUrl:
        media instanceof HTMLVideoElement && isSupportedVideoPageUrl(window.location.href)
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

  const current = contentStore.verificationByIdentity.get(contentIdentity);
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
  syncVerificationUi(contentIdentity);
}

export function requestAccountSetup(code: string): void {
  if (!hasChromeRuntimeApi()) {
    return;
  }
  void browser.runtime.sendMessage({ type: 'OPEN_ACCOUNT_SETUP', code });
}


export function isGateErrorResponse(
  response: unknown
): response is { ok: false; gate: true; code: string; message?: string } {
  return (
    !!response &&
    typeof response === 'object' &&
    (response as { gate?: boolean }).gate === true
  );
}


export function responseVideoUuidMatches(
  expectedUuid: string,
  response: { video_uuid?: string; record?: CheckFirstRecord }
): boolean {
  const received = response.video_uuid ?? response.record?.video_uuid;
  if (!received) {
    return true;
  }
  return received === expectedUuid;
}


export async function requestCheckStart(
  media: HTMLVideoElement,
  metadata: VideoMetadataPayload,
  platform: Platform,
  scanId?: string
): Promise<CheckStartOutcome> {
  if (!contentStore.odinConsentAcceptedAt) {
    return null;
  }
  if (!hasChromeRuntimeApi()) {
    shutdownAfterContextLoss();
    return null;
  }

  const videoUuid = buildVideoUuid(platform, metadata.video_id);
  try {
    const response = (await browser.runtime.sendMessage({
      type: 'CHECK_START',
      payload: {
        video_uuid: videoUuid,
        url: metadata.url,
        channel_id: metadata.channel_name ?? undefined,
        platform_name: getAdapter(platform).displayName,
        video_length_seconds: getVideoTotalSeconds(metadata.duration_seconds),
        current_timestamp_seconds: Number(media.currentTime.toFixed(3)),
        scan_id: scanId,
        view_count: metadata.view_count ?? undefined
      }
    })) as CheckStartServiceResponse & CheckFirstLookupResponse;

    if (isGateErrorResponse(response)) {
      requestAccountSetup(response.code);
      pushAnalysisPillFact(odinPillGate(response.code, response.message));
      return 'gated';
    }

    if (!response || response.ok === false) {
      return null;
    }

    if (!responseVideoUuidMatches(videoUuid, response)) {
      console.warn('[ODIN] Ignoring check/start response for mismatched video_uuid', {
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
    console.warn('[ODIN] check/start skipped:', err);
    const errorMessage = err instanceof Error ? err.message : String(err);
    if (isExtensionReloadError(errorMessage)) {
      shutdownAfterContextLoss();
    }
    return null;
  }
}



export async function lookupCheckFirstFromBackend(
  metadata: VideoMetadataPayload,
  platform: Platform = 'youtube'
): Promise<CheckFirstLookupResponse | null> {
  if (!contentStore.odinConsentAcceptedAt) {
    return null;
  }
  if (!hasChromeRuntimeApi()) {
    return null;
  }
  const videoUuid = buildVideoUuid(platform, metadata.video_id);
  try {
    const response = (await browser.runtime.sendMessage({
      type: 'CHECK_FIRST_LOOKUP',
      payload: { video_uuid: videoUuid, url: metadata.url }
    })) as CheckFirstLookupResponse;

    if (response?.record && !responseVideoUuidMatches(videoUuid, response)) {
      console.warn('[ODIN] Ignoring check_first lookup for mismatched video_uuid', {
        expected: videoUuid,
        received: response.record.video_uuid
      });
      return null;
    }

    if (response?.found && response.record && !response.verifyResult) {
      response.verifyResult = checkFirstToVerifyResult(response.record);
    }

    return response;
  } catch (err) {
    console.warn('[ODIN] check_first lookup skipped:', err);
    const errorMessage = err instanceof Error ? err.message : String(err);
    if (isExtensionReloadError(errorMessage)) {
      shutdownAfterContextLoss();
    }
    return null;
  }
}


export function applyCheckFirstCachedState(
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
    requestId: contentStore.nextVerificationRequestId,
    lastMediaRef: media
  });
  syncVerificationUi(contentIdentity);

  const durationHint = metadata.duration_seconds;
  const record = lookup.record;
  if (normalized.isDeepfake === false) {
    removeDeepfakeSeekbarMarkers(metadata.video_id);
  }
  if (record?.checked_ranges?.length) {
    mergeSeekbarRanges(
      metadata.video_id,
      record.checked_ranges.map((r) => ({ kind: 'authentic' as const, start_seconds: r.start_seconds, end_seconds: r.end_seconds })),
      durationHint
    );
    updateSeekbarOverlay(metadata.video_id, contentStore.extensionEnabled);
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
    updateSeekbarOverlay(metadata.video_id, contentStore.extensionEnabled);
  }
}


export async function maybeVerifyMedia(media: MediaElement, force = false): Promise<void> {
  if (!contentStore.odinConsentAcceptedAt) {
    return;
  }
  if (!hasChromeRuntimeApi()) {
    shutdownAfterContextLoss();
    return;
  }

  if (contentStore.extensionContextInvalid && contentStore.contextRecoveryAttempts >= contentStore.MAX_CONTEXT_RECOVERY_ATTEMPTS) {
    console.warn('[ODIN] Extension context invalid, recovery attempts exhausted');
    return;
  }

  if (contentStore.inFlightVerifications >= contentStore.MAX_CONCURRENT_VERIFICATIONS) {
    console.warn('[ODIN] Max concurrent verifications reached');
    return;
  }

  const contentIdentity = getMediaContentIdentity(media);
  let activeCheckRequestId: number | null = null;
  if (force) {
    markCheckFirstTiming('click');
    activeCheckRequestId = beginCheckingForMedia(media, contentIdentity);
  }

  const extracted = extractContentData(media);

  if (isFeedScrollVideo(media)) {
    await startShortsScanForMedia(media, {
      userInitiated: true,
      authorizeSending: true,
      reason: 'button-click'
    });
    if (force) {
      measureCheckFirstTiming('click', 'scan-authorized');
    }
    return;
  }

  const adapter = getActiveAdapter();
  let frameBatchVerificationActive = false;
  if (media instanceof HTMLVideoElement && adapter && extracted?.platform === adapter.key) {
    const metadata = adapter.extractMetadata(media);
    if (metadata) {
      frameBatchVerificationActive = true;
      if (
        contentStore.activeFrameCaptureSession?.metadata.video_id === metadata.video_id &&
        !contentStore.activeFrameCaptureSession.stopped &&
        !contentStore.activeFrameCaptureSession.sendAuthorized
      ) {
        await authorizeRegularVideoFrameSending(contentStore.activeFrameCaptureSession, media, metadata);
        if (force) {
          measureCheckFirstTiming('click', 'scan-authorized');
        }
        return;
      }

      void sendVideoMetadataMessage(metadata);

      const cachedLookup = await resolveCheckFirstForClick(metadata, adapter.key);
      if (cachedLookup?.found && cachedLookup.verifyResult) {
        applyCheckFirstCachedState(media, metadata, contentIdentity, cachedLookup);
        markCheckFirstTiming('cache-applied');
        measureCheckFirstTiming('click', 'cache-applied');
        if (cachedLookup.verifyResult.skipFrameCapture) {
          markFrameCaptureCompleted(metadata);
          pushAnalysisPillFact(odinPillRemembered());
          requestCheckStartInBackground(media, metadata, adapter.key);
          return;
        }
      }

      markCheckFirstTiming('check-start');
      const scanId = createFrameCaptureScanId(metadata);
      const startOutcome = await requestCheckStart(media, metadata, adapter.key, scanId);
      markCheckFirstTiming('check-start-done');
      measureCheckFirstTiming('check-start', 'check-start-done');
      if (startOutcome === 'gated') {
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
        return;
      }

      if (startOutcome === null && force) {
        upsertIdentityState(contentIdentity, {
          status: 'error',
          result: {
            trustLevel: 'gray',
            label: 'Error',
            reason: "Couldn't reach ODIN. Check your connection and try again.",
            source: 'extension'
          },
          startedAt: Date.now(),
          requestId: activeCheckRequestId ?? contentStore.nextVerificationRequestId++,
          lastMediaRef: media
        });
        syncActiveStateFromVisibleMedia(contentIdentity);
        return;
      }

      if (startOutcome) {
        if (startOutcome.found && startOutcome.verifyResult) {
          applyCheckFirstCachedState(media, metadata, contentIdentity, startOutcome);
          if (startOutcome.verifyResult.skipFrameCapture) {
            markFrameCaptureCompleted(metadata);
            pushAnalysisPillFact(odinPillRemembered());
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
          restartShortsVideoFromBeginning(media);
        }
        const session = startFrameCaptureSession(media, metadata, { scanId });
        if (session) {
          startAuthorizedAudioCapture(session);
        }
        if (force) {
          markCheckFirstTiming('scan-authorized');
          measureCheckFirstTiming('click', 'scan-authorized');
        }
      }
    }
  } else if (
    contentStore.activeFrameCaptureSession &&
    media instanceof HTMLVideoElement &&
    contentStore.activeFrameCaptureSession.media !== media
  ) {
    stopFrameCaptureSession('media-switched');
  }

  if (frameBatchVerificationActive) {
    return;
  }

  const mediaUrl = getMediaUrl(media) ?? '';
  const frameDataUrl = await captureFrameDataUrl(media);

  if (!mediaUrl && !frameDataUrl && !extracted?.url) {
    console.warn('[ODIN] No source found to verify for this element.');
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
  debugLog('[ODIN] Starting verification for:', { mediaUrl, hasFrame: !!frameDataUrl, signature });
  const now = Date.now();
  const mediaVerificationState =
    contentStore.verificationState.get(media) ?? {
      lastSignature: '',
      lastCheckedAt: 0,
      inFlight: false
    };

  if (mediaVerificationState.inFlight) {
    debugLog('[ODIN] Verification already in flight');
    return;
  }

  const unchanged = mediaVerificationState.lastSignature === signature;
  const tooSoon = now - mediaVerificationState.lastCheckedAt < contentStore.VERIFY_MIN_INTERVAL_MS;
  if (!force && unchanged && tooSoon) {
    return;
  }

  const existingCheckingIdentity = Array.from(contentStore.verificationByIdentity.entries()).find(
    ([, value]) => value.status === 'checking'
  )?.[0];
  if (existingCheckingIdentity && existingCheckingIdentity !== contentIdentity && !contentStore.shortsScanSession.active) {
    return;
  }

  const requestId = activeCheckRequestId ?? contentStore.nextVerificationRequestId++;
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
    pushAnalysisPillFact(odinPillQueued());
    syncActiveStateFromVisibleMedia(contentIdentity);
    renderBadge(media, pending, false, contentIdentity);
    updateAllButtonDisabledStates();
    scheduleReposition();
  }

  mediaVerificationState.inFlight = true;
  contentStore.verificationState.set(media, mediaVerificationState);
  contentStore.inFlightVerifications++;

  try {
    await verifyMedia(media, mediaUrl, frameDataUrl, signature, extracted, contentIdentity, requestId);
    mediaVerificationState.lastSignature = signature;
    mediaVerificationState.lastCheckedAt = Date.now();
    if (contentStore.extensionContextInvalid) {
      contentStore.contextRecoveryAttempts = 0;
      contentStore.extensionContextInvalid = false;
      debugLog('[ODIN] Extension context recovered successfully');
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (isExtensionReloadError(msg)) {
      contentStore.contextRecoveryAttempts++;
      console.warn(`[ODIN] Extension context invalid (attempt ${contentStore.contextRecoveryAttempts}/${contentStore.MAX_CONTEXT_RECOVERY_ATTEMPTS})`);

      const checkingState = contentStore.verificationByIdentity.get(contentIdentity);
      if (checkingState && checkingState.requestId === requestId) {
        const reconnectingResult: VerifyResult =
          contentStore.contextRecoveryAttempts >= contentStore.MAX_CONTEXT_RECOVERY_ATTEMPTS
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

      if (contentStore.contextRecoveryAttempts >= contentStore.MAX_CONTEXT_RECOVERY_ATTEMPTS) {
        contentStore.extensionContextInvalid = true;
      }
      return;
    }

    const checkingState = contentStore.verificationByIdentity.get(contentIdentity);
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
    mediaVerificationState.lastCheckedAt = Date.now();
  } finally {
    contentStore.inFlightVerifications = Math.max(0, contentStore.inFlightVerifications - 1);
    mediaVerificationState.inFlight = false;
    contentStore.verificationState.set(media, mediaVerificationState);
    updateAllButtonDisabledStates();
    scheduleReposition();
  }
}


export async function signatureFor(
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


export async function captureFrameDataUrl(media: MediaElement): Promise<string | null> {
  try {
    // Check if we even have permission to read this media
    // If the canvas is "tainted", toDataURL() will throw a SecurityError
    if (media instanceof HTMLImageElement) {
      if (!media.complete) return null;
      return drawToDataUrl(media, media.naturalWidth, media.naturalHeight);
    }
    return drawToDataUrl(media, media.videoWidth, media.videoHeight);
  } catch (err) {
    console.warn('[ODIN] SecurityError: Cannot read pixels (CORS).', err);
    return null; // This returns null, which your code handles, but verifyMedia still runs!
  }
}


export function drawToDataUrl(source: CanvasImageSource, width: number, height: number): string | null {
  const canvas = document.createElement('canvas');
  const maxSide = 512;
  const scale = Math.min(1, maxSide / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));

  const canvasCtx = canvas.getContext('2d', { willReadFrequently: true });
  if (!canvasCtx) return null;

  canvasCtx.imageSmoothingEnabled = true;
  canvasCtx.imageSmoothingQuality = 'high';

  canvasCtx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
  if (dataUrl.length > contentStore.MAX_FRAME_DATA_URL_CHARS) {
    return null;
  }
  return dataUrl;
}


export async function sendVerifyMessage(message: VerifyMediaMessage): Promise<VerifyResult> {
  if (!contentStore.odinConsentAcceptedAt) {
    throw new Error('Consent required before sending media for analysis.');
  }
  // Check if extension context is still valid
  if (!hasChromeRuntimeApi()) {
    shutdownAfterContextLoss();
    throw new Error('Extension context invalidated.');
  }

  debugLog('[ODIN] Sending verify message:', {
    type: message.type,
    mediaId: message.payload.mediaId,
    mediaType: message.payload.mediaType,
    hasFrame: Boolean(message.payload.frameDataUrl)
  });

  // Create a timeout so the badge doesn't stay "Checking" forever
  const timeout = new Promise<never>((_, reject) =>
    setTimeout(
      () => reject(new Error('Timeout: Background script did not respond')),
      contentStore.BACKGROUND_RESPONSE_TIMEOUT_MS
    )
  );

  try {
    const response = await Promise.race([
      browser.runtime.sendMessage(message),
      timeout
    ]);
    debugLog('[ODIN] Got response from service worker:', response);
    return response as VerifyResult;
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    
    // Check if this is a context invalidation error
    if (isExtensionReloadError(errorMsg)) {
      console.error('[ODIN] Extension context invalidated:', err);
      shutdownAfterContextLoss();
      throw new Error('Extension context invalidated.');
    }
    
    console.error('[ODIN] Message Error:', err);
    throw err; 
  }
}


export function isExtensionReloadError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes('extension context invalidated') ||
    m.includes('could not establish connection') ||
    m.includes('receiving end does not exist') ||
    m.includes('message channel closed')
  );
}


export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}


export async function sendRuntimeMessage(message: RuntimeMessage): Promise<unknown> {
  if (!contentStore.odinConsentAcceptedAt) {
    return { ok: false, error: 'Consent required before sending media.' };
  }
  if (!hasChromeRuntimeApi()) {
    shutdownAfterContextLoss();
    return { ok: false, error: 'Chrome runtime API is unavailable.' };
  }

  try {
    return await browser.runtime.sendMessage(message);
  } catch (err) {
    console.warn('[ODIN] Failed to send runtime message:', err);
    const errorMessage = err instanceof Error ? err.message : String(err);
    if (isExtensionReloadError(errorMessage)) {
      shutdownAfterContextLoss();
    }
    return {
      ok: false,
      error: errorMessage
    };
  }
}
