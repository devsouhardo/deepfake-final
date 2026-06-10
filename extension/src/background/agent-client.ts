import type { VideoFramesBatchPayload } from '../shared/types';
import { AGENT_BASE, AGENT_BATCH_TIMEOUT_MS } from '../shared/config';
import { buildVideoUuid } from '../shared/platform';

export type AgentBatchAnalysisResponse = {
  request_id: string;
  uid: string;
  batch_index: number;
  batch_verdict: string;
  confidence: number;
  suspicious_frame_numbers: number[];
  status: string;
  model_version?: string;
  notes?: string;
};

export async function postFrameBatchToAgent(
  payload: VideoFramesBatchPayload
): Promise<AgentBatchAnalysisResponse> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), AGENT_BATCH_TIMEOUT_MS);

  try {
    const response = await fetch(`${AGENT_BASE}/v1/analyze/batch`, {
      method: 'POST',
      body: buildAgentBatchFormData(payload),
      signal: controller.signal
    });

    const text = await response.text();
    if (!response.ok) {
      throw new Error(`Agent batch endpoint status ${response.status}: ${text}`);
    }

    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (err) {
      throw new Error(`Agent returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
    }

    return normalizeAgentBatchResponse(raw);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Agent frame batch request timed out.');
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

export function buildAgentBatchFormData(payload: VideoFramesBatchPayload): FormData {
  const form = new FormData();
  const metadata = {
    request_id: `${payload.scan_id}:batch:${payload.batch_index}`,
    uid: buildVideoUuid(payload.platform, payload.video_id),
    video_total_seconds: payload.video_total_seconds,
    batch_index: payload.batch_index,
    batch_start_frame: payload.batch_start_frame,
    batch_end_frame: payload.batch_end_frame,
    is_final_batch: payload.is_final_batch,
    frame_count: payload.frame_count,
    frames: payload.frames.map((frame) => ({
      frame_number: frame.sequence_id,
      timestamp_ms: Math.round(frame.timestamp_seconds * 1000),
      field_name: `frame_${frame.sequence_id}`,
      content_type: frame.mime_type || 'image/jpeg'
    }))
  };

  form.append(
    'metadata',
    new Blob([JSON.stringify(metadata)], { type: 'application/json' }),
    'metadata.json'
  );

  for (const frame of payload.frames) {
    const contentType = frame.mime_type || 'image/jpeg';
    form.append(
      `frame_${frame.sequence_id}`,
      dataUrlToBlob(frame.data_url, contentType),
      `frame_${frame.sequence_id}.${extensionForMimeType(contentType)}`
    );
  }

  return form;
}

function dataUrlToBlob(dataUrl: string, fallbackMimeType: string): Blob {
  const commaIndex = dataUrl.indexOf(',');
  if (commaIndex === -1) {
    throw new Error('Captured frame data URL is malformed.');
  }

  const header = dataUrl.slice(0, commaIndex);
  const payload = dataUrl.slice(commaIndex + 1);
  const mimeMatch = /^data:([^;,]+)/.exec(header);
  const mimeType = mimeMatch?.[1] ?? fallbackMimeType;

  if (!header.includes(';base64')) {
    return new Blob([decodeURIComponent(payload)], { type: mimeType });
  }

  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return new Blob([bytes], { type: mimeType });
}

function extensionForMimeType(mimeType: string): string {
  if (mimeType === 'image/png') return 'png';
  if (mimeType === 'image/webp') return 'webp';
  return 'jpg';
}

export function normalizeAgentBatchResponse(raw: unknown): AgentBatchAnalysisResponse {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Agent response must be an object.');
  }

  const data = raw as Partial<AgentBatchAnalysisResponse>;
  if (data.status !== 'ok') {
    throw new Error(`Agent returned non-ok status: ${String(data.status)}`);
  }
  if (typeof data.request_id !== 'string') {
    throw new Error('Agent response missing request_id.');
  }
  if (typeof data.uid !== 'string') {
    throw new Error('Agent response missing uid.');
  }
  if (typeof data.batch_index !== 'number') {
    throw new Error('Agent response missing batch_index.');
  }
  if (typeof data.batch_verdict !== 'string') {
    throw new Error('Agent response missing batch_verdict.');
  }
  if (typeof data.confidence !== 'number') {
    throw new Error('Agent response missing confidence.');
  }
  if (!Array.isArray(data.suspicious_frame_numbers)) {
    throw new Error('Agent response missing suspicious_frame_numbers.');
  }

  return {
    request_id: data.request_id,
    uid: data.uid,
    batch_index: data.batch_index,
    batch_verdict: data.batch_verdict,
    confidence: data.confidence,
    suspicious_frame_numbers: data.suspicious_frame_numbers.filter(
      (value): value is number => typeof value === 'number'
    ),
    status: data.status,
    model_version: data.model_version,
    notes: data.notes
  };
}

export async function postAudioToAgent(
  form: FormData,
  signal: AbortSignal
): Promise<{ verdict: 'deepfake' | 'authentic'; confidence: number | null }> {
  const res = await fetch(`${AGENT_BASE}/v1/analyze/audio`, {
    method: 'POST',
    body: form,
    signal
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Agent audio status ${res.status}: ${text}`);
  }
  const data = JSON.parse(text) as { verdict: string; confidence?: number };
  const verdict = data.verdict === 'deepfake' ? 'deepfake' : 'authentic';
  return { verdict, confidence: data.confidence ?? null };
}
