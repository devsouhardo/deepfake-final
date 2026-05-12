export type TrustLevel = 'green' | 'yellow' | 'red' | 'gray';

export interface VerifyMediaMessage {
  type: 'VERIFY_MEDIA';
  payload: {
    mediaId: string;
    mediaUrl: string;
    effectiveUrl?: string;
    contentUrl?: string;
    platform?: 'youtube' | 'twitter';
    frameDataUrl?: string;
    signature: string;
    mediaType: 'img' | 'video';
    pageUrl: string;
  };
}

export interface VideoMetadataPayload {
  url: string;
  video_id: string;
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
  video_total_seconds: number;
  batch_index: number;
  batch_start_frame: number;
  batch_end_frame: number;
  is_final_batch: boolean;
  frame_count: number;
  page_url: string;
  sent_at: string;
  frames: CapturedFrame[];
}

export interface VideoFramesBatchMessage {
  type: 'VIDEO_FRAMES_BATCH';
  payload: VideoFramesBatchPayload;
}

export type RuntimeMessage =
  | VerifyMediaMessage
  | VideoMetadataMessage
  | VideoFramesBatchMessage;

export interface VerifyResult {
  trustLevel: TrustLevel;
  label: string;
  reason: string;
  status?: string;
  confidence?: number;
  manipulationPoints?: string[];
  source: string;
  isDeepfake?: boolean;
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
