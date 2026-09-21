import type { CheckFirstRecord, VideoMetadataPayload, VerifyResult } from '../shared/types';
import type {
  AudioCaptureSession,
  FrameCaptureSession,
  MediaElement,
  ShortsScanSession,
  VerificationIdentityState
} from './content-types';

export const contentStore = {
  OVERLAY_ID: 'odin-overlay-root',
  CLASS_BADGE: 'odin-badge',
  CLASS_CHECK_BUTTON: 'odin-check-button',
  CLASS_STATUS_DOT: 'odin-status-dot',
  CLASS_STATUS_TOOLTIP: 'odin-status-tooltip',
  CLASS_CHECK_BUTTON_CHECKING_ACTIVE: 'is-checking-active',
  VERIFY_MIN_INTERVAL_MS: 3000,
  MAX_CONCURRENT_VERIFICATIONS: 3,
  MAX_FRAME_DATA_URL_CHARS: 2_000_000,
  BACKGROUND_RESPONSE_TIMEOUT_MS: 130_000,
  VERIFICATION_TTL_MS: 10 * 60 * 1000,
  MAX_VERIFICATION_IDENTITIES: 50,
  FRAME_BATCH_SIZE: 20,
  MAX_FRAMES_PER_SCAN: 600,
  FRAME_CAPTURE_FPS: 4,
  FRAME_CAPTURE_INTERVAL_MS: 1000 / 4,
  FRAME_CAPTURE_WIDTH: 270,
  FRAME_CAPTURE_HEIGHT: 480,
  FRAME_CAPTURE_JPEG_QUALITY: 0.82,
  MAX_AUDIO_CAPTURE_DURATION_MS: 10 * 60 * 1000,
  MAX_AUDIO_DATA_URL_CHARS: 2_000_000,
  SHORTS_SCROLL_SCAN_DEBOUNCE_MS: 450,
  SHORTS_RESTART_THRESHOLD_SECONDS: 2,
  MAX_CONTEXT_RECOVERY_ATTEMPTS: 3,
  CHECK_FIRST_PREFETCH_TTL_MS: 60_000,

  extensionEnabled: true,
  odinConsentAcceptedAt: null as string | null,
  nextId: 1,
  inFlightVerifications: 0,
  hoveredMedia: null as MediaElement | null,
  lastPointerTarget: null as Element | null,
  cardMedia: null as MediaElement | null,
  extensionContextInvalid: false,
  contextRecoveryAttempts: 0,

  checkButtonsByMedia: new Map<MediaElement, HTMLButtonElement>(),
  statusDotEl: null as HTMLButtonElement | null,
  statusTooltipEl: null as HTMLDivElement | null,
  activeMedia: null as MediaElement | null,
  activeResult: null as VerifyResult | null,
  isCheckingActive: false,
  activeMediaContentIdentity: null as string | null,
  nextVerificationRequestId: 1,
  lastScrollY: typeof window !== 'undefined' ? window.scrollY : 0,
  verificationByIdentity: new Map<string, VerificationIdentityState>(),
  verificationState: new WeakMap<
    MediaElement,
    {
      lastSignature: string;
      lastCheckedAt: number;
      inFlight: boolean;
    }
  >(),

  activeFrameCaptureSession: null as FrameCaptureSession | null,
  activeAudioCaptureSession: null as AudioCaptureSession | null,
  shortsScanSession: {
    active: false,
    startedByUser: false,
    platform: null,
    currentVideoId: null,
    currentScanId: null,
    scrollTimerId: null,
    restarting: false,
    sendAuthorized: false
  } as ShortsScanSession,
  regularVideoScanState: {
    currentVideoId: null as string | null,
    scanTriggered: false
  },
  completedFrameCaptureKeys: new Map<
    string,
    {
      completedAt: string;
      metadata: VideoMetadataPayload;
    }
  >(),
  /** Scan IDs where a deepfake was found; suppresses further batches and audio for that scan. */
  deepfakeDetectedScanIds: new Set<string>(),

  checkFirstByVideoUuid: new Map<
    string,
    {
      found: boolean;
      record?: CheckFirstRecord;
      verifyResult?: VerifyResult;
      fetchedAt: number;
      video_uuid: string;
    }
  >(),
  checkFirstPrefetchInFlight: new Set<string>(),

  rafId: null as number | null
};
