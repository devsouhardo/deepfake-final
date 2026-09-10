import type {
  CapturedFrame,
  FrameMarker,
  Platform,
  VerifyResult,
  VideoMetadataPayload,
  VideoFramesBatchMessage
} from '../shared/types';

export type MediaElement = HTMLImageElement | HTMLVideoElement;
export type VerificationStatus = 'checking' | 'done' | 'error';

export type VerificationIdentityState = {
  status: VerificationStatus;
  result: VerifyResult;
  startedAt: number;
  updatedAt: number;
  requestId: number;
  lastMediaRef: MediaElement | null;
};

export type VideoFramesBatchRuntimeResponse = {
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

export type FrameCaptureSession = {
  scanId: string;
  sessionKey: string;
  contentIdentity: string;
  platform: Platform;
  media: HTMLVideoElement;
  metadata: VideoMetadataPayload;
  startedAtMs: number;
  sequence: number;
  batchIndex: number;
  capturedCount: number;
  pendingFrames: CapturedFrame[];
  batchQueue: VideoFramesBatchMessage[];
  activeBatchUploads: number;
  batchDrainPromise: Promise<void> | null;
  consecutiveNullCaptures: number;
  captureErrorReported: boolean;
  consecutiveBatchFailures: number;
  captureTimerId: number | null;
  flushTimerId: number | null;
  inFlight: boolean;
  sendAuthorized: boolean;
  captureComplete: boolean;
  stopped: boolean;
  truncated: boolean;
};

export type ShortsScanSession = {
  active: boolean;
  startedByUser: boolean;
  platform: Platform | null;
  currentVideoId: string | null;
  currentScanId: string | null;
  scrollTimerId: number | null;
  restarting: boolean;
  sendAuthorized: boolean;
};

export type AudioCaptureSession = {
  scanId: string;
  videoId: string;
  platform: Platform;
  mediaRecorder: MediaRecorder;
  chunks: Blob[];
  mimeType: string;
  startedAt: number;
  maxDurationTimerId: number | null;
  visualResult: VerifyResult | null;
  stopped: boolean;
  analysisStarted: boolean;
};
