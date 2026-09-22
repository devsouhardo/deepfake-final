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
  /** Scraped from the platform's own view-count UI; null when not shown/found (#171). */
  view_count: number | null;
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
  truncated?: boolean;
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

export interface CheckStartPayload {
  video_uuid: string;
  url: string;
  channel_id?: string;
  platform_name: string;
  video_length_seconds: number;
  current_timestamp_seconds: number;
  /**
   * The frame-capture session's scan id, when one already exists for this
   * check/start call. Omitted (never fabricated) when no scan has actually
   * been started yet; the backend falls back to its latest-session guess.
   */
  scan_id?: string;
  /** Scraped view count for video_view_buckets population (#171); omitted when unavailable. */
  view_count?: number;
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

export interface CheckHistoryPatchMessage {
  type: 'CHECK_HISTORY_PATCH';
  payload: {
    item: import('../lib/backend-api').UserCheckHistoryItem;
    action: 'upsert';
  };
}

export type CheckStartServiceResponse =
  | {
      ok: true;
      video_uuid: string;
      found?: boolean;
      record?: CheckFirstRecord;
      verifyResult?: VerifyResult;
      historyItem?: import('../lib/backend-api').UserCheckHistoryItem;
    }
  | {
      ok: false;
      gate: true;
      code: CheckStartGateCode;
      message?: string;
    }
  | {
      ok: false;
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

export interface PingMessage {
  type: 'PING';
}

export type ActiveTabScanState =
  | 'unsupported'
  | 'no-access'
  | 'no_video'
  | 'ready'
  | 'checking'
  | 'result'
  | 'paused'
  | 'error';

export interface ActiveTabStatusRequestMessage {
  type: 'GET_ACTIVE_TAB_STATUS';
}

export interface ActiveTabStatusResponse {
  state: ActiveTabScanState;
  platform?: Platform;
  platformName?: string;
  videoId?: string | null;
  label?: string;
  reason?: string;
  trustLevel?: TrustLevel;
  accessPattern?: string;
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
  | AudioAnalysisRequestMessage
  | ActiveTabStatusRequestMessage
  | PingMessage;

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

export type FrameMarkerKind = 'deepfake' | 'authentic';

export interface FrameMarker {
  timestamp_seconds: number;
  kind: FrameMarkerKind;
}
