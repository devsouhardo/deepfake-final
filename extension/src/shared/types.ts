export type TrustLevel = 'green' | 'yellow' | 'red' | 'gray';

export type Platform = 'youtube' | 'twitter' | 'tiktok';

export interface VerifyMediaMessage {
  type: 'VERIFY_MEDIA';
  payload: {
    mediaId: string;
    mediaUrl: string;
    effectiveUrl?: string;
    contentUrl?: string;
    platform?: Platform;
    frameDataUrl?: string;
    signature: string;
    mediaType: 'img' | 'video';
    pageUrl: string;
  };
}

export interface VideoMetadataPayload {
  url: string;
  video_id: string;
  platform: Platform;
  duration_seconds: number;
  publish_date: string | null;
  channel_name: string | null;
  content_title: string | null;
  captured_at: string;
}

export interface VideoMetadataMessage {
  type: 'VIDEO_METADATA';
  payload: VideoMetadataPayload;
}

export interface CapturedFrame {
  sequence_id: number;
  timestamp_seconds: number;
  captured_at: string;
  mime_type: string;
  size_bytes: number;
  data_url: string;
}

export interface VideoFramesBatchPayload {
  scan_id: string;
  url: string;
  video_id: string;
  platform: Platform;
  video_total_seconds: number;
  batch_index: number;
  batch_start_frame: number;
  batch_end_frame: number;
  is_final_batch: boolean;
  frame_count: number;
  page_url: string;
  sent_at: string;
  platform_name?: string;
  channel_name?: string | null;
  frames: CapturedFrame[];
}

export interface VideoFramesBatchMessage {
  type: 'VIDEO_FRAMES_BATCH';
  payload: VideoFramesBatchPayload;
}

export interface CheckedRange {
  start_seconds: number;
  end_seconds: number;
}

export interface CheckFirstRecord {
  video_uuid: string;
  url?: string | null;
  channel_id?: string | null;
  platform_name?: string | null;
  video_length_seconds?: number | null;
  final_status?: 'Deepfake' | 'Real' | 'Not Sure' | null;
  coverage_status?: 'none' | 'partial' | 'full';
  analysis_status?: 'pending' | 'processing' | 'paused' | 'completed' | 'failed';
  checked_ranges?: CheckedRange[];
  deepfake_found_at_second?: number | null;
  confidence_score?: number | null;
  search_count?: number;
  error_message?: string | null;
}

export interface CheckFirstLookupMessage {
  type: 'CHECK_FIRST_LOOKUP';
  payload: {
    video_uuid: string;
    url?: string;
  };
}

export interface SupabaseSessionPayload {
  access_token: string;
  refresh_token?: string;
  expires_at?: number;
  expires_in?: number;
  token_type?: string;
  user?: {
    id?: string;
    email?: string;
    phone?: string;
  };
}

export interface SupabaseSessionMessage {
  type: 'SUPABASE_SESSION';
  session: SupabaseSessionPayload;
}

export interface SignOutMessage {
  type: 'SIGN_OUT';
}

export interface OpenAccountSetupMessage {
  type: 'OPEN_ACCOUNT_SETUP';
  code?: CheckStartGateCode;
}

export interface FocusAccountTabMessage {
  type: 'FOCUS_ACCOUNT_TAB';
}

export interface CheckHistoryUpdatedMessage {
  type: 'CHECK_HISTORY_UPDATED';
  final?: boolean;
}

export interface CheckStartPayload {
  video_uuid: string;
  url: string;
  channel_id?: string;
  platform_name: string;
  video_length_seconds: number;
  current_timestamp_seconds: number;
}

export interface CheckStartMessage {
  type: 'CHECK_START';
  payload: CheckStartPayload;
}

export type CheckStartGateCode =
  | 'phone_required'
  | 'card_required'
  | 'payment_required'
  | 'daily_limit'
  | 'unauthorized'
  | string;

export type CheckStartServiceResponse =
  | {
      ok: true;
      video_uuid: string;
      found?: boolean;
      record?: CheckFirstRecord;
      verifyResult?: VerifyResult;
    }
  | {
      ok: false;
      gate: true;
      code: CheckStartGateCode;
      message?: string;
    }
  | {
      ok: false;
      skipped?: boolean;
      error?: string;
    };

export interface AudioAnalysisRequestMessage {
  type: 'AUDIO_ANALYSIS_REQUEST';
  payload: {
    scan_id: string;
    video_id: string;
    platform: Platform;
    video_uuid: string;
    audio_base64: string;
    mime_type: string;
    duration_seconds: number;
    uid: string | null;
  };
}

export interface AudioAnalysisResultMessage {
  type: 'AUDIO_ANALYSIS_RESULT';
  payload: {
    scan_id: string;
    video_id: string;
    verdict: 'deepfake' | 'authentic';
    confidence: number | null;
  };
}

export type RuntimeMessage =
  | VerifyMediaMessage
  | VideoMetadataMessage
  | VideoFramesBatchMessage
  | CheckFirstLookupMessage
  | CheckStartMessage
  | SupabaseSessionMessage
  | SignOutMessage
  | OpenAccountSetupMessage
  | FocusAccountTabMessage
  | CheckHistoryUpdatedMessage
  | AudioAnalysisRequestMessage
  | AudioAnalysisResultMessage;

export interface VerifyResult {
  trustLevel: TrustLevel;
  label: string;
  reason: string;
  status?: string;
  confidence?: number;
  manipulationPoints?: string[];
  source: string;
  isDeepfake?: boolean;
  skipFrameCapture?: boolean;
  checkFirst?: CheckFirstRecord;
}

export interface DeepfakeCacheEntry {
  url: string;
  signature: string;
  isDeepfake: boolean | undefined;
  confidence?: number;
  timestamp: number;
}

export type FrameMarkerKind = 'deepfake' | 'authentic';

export interface FrameMarker {
  timestamp_seconds: number;
  kind: FrameMarkerKind;
}

/** In-flight agent batch span on the seekbar (content-script local state). */
export interface ProcessingBatchSpan {
  batch_index: number;
  start_seconds: number;
  end_seconds: number;
}

export interface ScanHistoryEntry {
  id: string;
  videoId: string;
  platform: Platform;
  platformName: string;
  title: string | null;
  channelName: string | null;
  url: string;
  pageUrl: string;
  trustLevel: TrustLevel;
  verdict: string;
  confidence: number | null;
  durationSeconds: number;
  scannedAt: string;
}
