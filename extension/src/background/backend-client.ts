import type {
  CheckFirstRecord,
  CheckStartPayload,
  CheckStartServiceResponse,
  SupabaseSessionPayload,
  VideoFramesBatchPayload
} from '../shared/types';
import {
  AGENT_BATCH_TIMEOUT_MS,
  BACKEND_BASE,
  SUPABASE_ANON_KEY,
  SUPABASE_URL
} from '../shared/config';
import { buildVideoUuid, platformDisplayName } from '../shared/platform';
import { debugLog } from '../shared/debug';
import { BACKEND_USER_ID_KEY, SUPABASE_SESSION_STORAGE_KEY } from '../shared/storage-keys';
import { checkFirstToVerifyResult } from '../shared/trust';
import { refreshSupabaseSession } from '../lib/supabase/refresh';
import type { UserCheckHistoryItem } from '../lib/backend-api';
import type { AgentBatchAnalysisResponse } from './agent-client';
import { normalizeAgentBatchResponse } from './agent-client';

export type BackendFrameBatchResult = {
  agent: AgentBatchAnalysisResponse;
  historyItem?: UserCheckHistoryItem;
};

// Surfaced when the backend's shared Gemini daily circuit breaker (#89) has
// rejected an audio analysis request with 429. Callers (message-handlers.ts)
// match on this exact message to log/report it as a quota skip rather than a
// generic failure -- audio is supplementary, so this must never look like the
// video scan itself failed.
export const AUDIO_QUOTA_EXHAUSTED_MESSAGE =
  "Audio analysis skipped: today's analysis budget is used up. Your video scan result is unaffected.";

let refreshInFlight: Promise<string | null> | null = null;
let cachedAccessToken: string | null = null;
let cachedAccessTokenExpiresAtMs: number | null = null;

export async function storeSupabaseSession(session: unknown): Promise<void> {
  if (!session || typeof session !== 'object') {
    throw new Error('Supabase session payload is missing.');
  }

  const payload = session as SupabaseSessionPayload;
  if (typeof payload.access_token !== 'string' || !payload.access_token) {
    throw new Error('Supabase session is missing access_token.');
  }

  await browser.storage.local.set({ [SUPABASE_SESSION_STORAGE_KEY]: payload });
  cachedAccessToken = payload.access_token;
  cachedAccessTokenExpiresAtMs = payload.expires_at ? payload.expires_at * 1000 : null;
  debugLog('[ODIN] Stored Supabase session for user:', payload.user?.id ?? 'unknown');
}

export async function getAccessToken(): Promise<string | null> {
  if (
    cachedAccessToken &&
    cachedAccessTokenExpiresAtMs !== null &&
    cachedAccessTokenExpiresAtMs > Date.now() + 30_000
  ) {
    return cachedAccessToken;
  }

  const data = await browser.storage.local.get(SUPABASE_SESSION_STORAGE_KEY);
  const session = data[SUPABASE_SESSION_STORAGE_KEY] as SupabaseSessionPayload | undefined;
  if (!session?.access_token) {
    cachedAccessToken = null;
    cachedAccessTokenExpiresAtMs = null;
    return null;
  }

  const expiresAtMs = session.expires_at ? session.expires_at * 1000 : null;
  const needsRefresh = expiresAtMs !== null && expiresAtMs < Date.now() + 30_000;
  if (!needsRefresh) {
    cachedAccessToken = session.access_token;
    cachedAccessTokenExpiresAtMs = expiresAtMs;
    return session.access_token;
  }

  if (!session.refresh_token || !SUPABASE_URL || !SUPABASE_ANON_KEY) {
    cachedAccessToken = null;
    cachedAccessTokenExpiresAtMs = null;
    return null;
  }

  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const refreshed = await refreshSupabaseSession(
          SUPABASE_URL,
          SUPABASE_ANON_KEY,
          session.refresh_token!
        );
        if (!refreshed) {
          await browser.storage.local.remove(SUPABASE_SESSION_STORAGE_KEY);
          cachedAccessToken = null;
          cachedAccessTokenExpiresAtMs = null;
          return null;
        }
        await browser.storage.local.set({ [SUPABASE_SESSION_STORAGE_KEY]: refreshed });
        cachedAccessToken = refreshed.access_token;
        cachedAccessTokenExpiresAtMs = refreshed.expires_at ? refreshed.expires_at * 1000 : null;
        return refreshed.access_token;
      } finally {
        refreshInFlight = null;
      }
    })();
  }

  return refreshInFlight;
}

export async function clearSupabaseSession(): Promise<void> {
  await browser.storage.local.remove(SUPABASE_SESSION_STORAGE_KEY);
  cachedAccessToken = null;
  cachedAccessTokenExpiresAtMs = null;
}

export async function getAuthenticatedUserId(): Promise<string | null> {
  const data = await browser.storage.local.get(SUPABASE_SESSION_STORAGE_KEY);
  const session = data[SUPABASE_SESSION_STORAGE_KEY] as SupabaseSessionPayload | undefined;
  return session?.user?.id ?? null;
}

export async function authorizedBackendFetch(url: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (init?.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const token = await getAccessToken();
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  return fetch(url, { ...init, headers });
}

async function getBackendUserId(): Promise<string> {
  const data = await browser.storage.local.get(BACKEND_USER_ID_KEY);
  let id = data[BACKEND_USER_ID_KEY] as string | undefined;
  if (!id || typeof id !== 'string') {
    id = crypto.randomUUID();
    await browser.storage.local.set({ [BACKEND_USER_ID_KEY]: id });
  }
  return id;
}

export async function postCheckStart(payload: CheckStartPayload): Promise<CheckStartServiceResponse> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);
  try {
    debugLog('[ODIN] check/start scan_id:', payload.scan_id ?? '(none, will use latest-session fallback)');
    const res = await authorizedBackendFetch(`${BACKEND_BASE}/v1/check/start`, {
      method: 'POST',
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const text = await res.text();
    let raw: Record<string, unknown> = {};
    if (text) {
      try {
        raw = JSON.parse(text) as Record<string, unknown>;
      } catch {
        raw = { detail: text };
      }
    }

    if (res.status === 401) {
      return {
        ok: false,
        gate: true,
        code: 'unauthorized',
        message: typeof raw.detail === 'string' ? raw.detail : 'Sign in required'
      };
    }

    if (res.status === 403) {
      const detail = raw.detail;
      const detailObject =
        detail && typeof detail === 'object' ? (detail as Record<string, unknown>) : undefined;
      const code =
        typeof detailObject?.code === 'string'
          ? detailObject.code
          : typeof detail === 'string'
            ? detail
            : typeof raw.code === 'string'
              ? raw.code
              : 'forbidden';
      return {
        ok: false,
        gate: true,
        code,
        message: typeof detailObject?.message === 'string' ? detailObject.message : undefined
      };
    }

    if (!res.ok) {
      throw new Error(`check/start status ${res.status}: ${text}`);
    }

    const record = (raw.check_first ?? null) as CheckFirstRecord | null;
    const videoUuid =
      typeof raw.video_uuid === 'string'
        ? raw.video_uuid
        : typeof record?.video_uuid === 'string'
          ? record.video_uuid
          : payload.video_uuid;

    if (videoUuid !== payload.video_uuid) {
      console.warn('[ODIN] check/start video_uuid mismatch', {
        expected: payload.video_uuid,
        received: videoUuid
      });
      return { ok: false, error: 'video_uuid mismatch' };
    }

    const verifyResult =
      record && (record.final_status || record.coverage_status || record.analysis_status)
        ? checkFirstToVerifyResult(record)
        : undefined;

    const historyItem = raw.history_item as UserCheckHistoryItem | undefined;

    return {
      ok: true,
      video_uuid: videoUuid,
      found: Boolean(record?.final_status || record?.coverage_status === 'partial'),
      record: record ?? undefined,
      verifyResult,
      historyItem
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('check/start request timed out');
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function fetchCheckFirst(
  videoUuid: string,
  url?: string
): Promise<CheckFirstRecord | null> {
  const encoded = encodeURIComponent(videoUuid);
  let endpoint = `${BACKEND_BASE}/v1/check-first/${encoded}`;
  if (!videoUuid && url) {
    endpoint = `${BACKEND_BASE}/v1/check-first?url=${encodeURIComponent(url)}`;
  }
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);
  try {
    // Requires the same full account gates (signed in + payment method on file)
    // as the write path: a signed-out or no-card caller gets 401/403 here, which
    // is treated the same as "not found" so the badge simply stays unset rather
    // than surfacing an error.
    const res = await authorizedBackendFetch(endpoint, { signal: controller.signal });
    if (res.status === 404 || res.status === 401 || res.status === 403) {
      return null;
    }
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`check_first status ${res.status}: ${text}`);
    }
    return (await res.json()) as CheckFirstRecord;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function postFrameBatchThroughBackend(
  payload: VideoFramesBatchPayload
): Promise<BackendFrameBatchResult> {
  const userId = (await getAuthenticatedUserId()) ?? (await getBackendUserId());
  const body = {
    user_id: userId,
    scan_id: payload.scan_id,
    url: payload.url,
    page_url: payload.page_url,
    uid: buildVideoUuid(payload.platform, payload.video_id),
    video_total_seconds: payload.video_total_seconds,
    batch_index: payload.batch_index,
    batch_start_frame: payload.batch_start_frame,
    batch_end_frame: payload.batch_end_frame,
    is_final_batch: payload.is_final_batch,
    frame_count: payload.frame_count,
    enqueue: true,
    platform_name: payload.platform_name ?? platformDisplayName(payload.platform),
    channel_name: payload.channel_name ?? undefined,
    frames: payload.frames.map((frame) => ({
      sequence_id: frame.sequence_id,
      timestamp_seconds: frame.timestamp_seconds,
      mime_type: frame.mime_type || 'image/jpeg',
      image_base64: frame.data_url
    }))
  };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), AGENT_BATCH_TIMEOUT_MS);
  try {
    const up = await authorizedBackendFetch(
      `${BACKEND_BASE}/v1/videos/${encodeURIComponent(payload.video_id)}/frames`,
      {
        method: 'POST',
        body: JSON.stringify(body),
        signal: controller.signal
      }
    );
    const text = await up.text();
    if (!up.ok) {
      throw new Error(`Backend frames status ${up.status}: ${text}`);
    }
    let raw: { job_id?: string };
    try {
      raw = JSON.parse(text) as { job_id?: string };
    } catch (err) {
      throw new Error(`Backend returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!raw.job_id) {
      throw new Error('Backend did not return job_id (set enqueue=true on upload).');
    }
    return await streamBackendJob(raw.job_id, controller.signal);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Backend frame batch request timed out.');
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

function parseHistoryItem(raw: unknown): UserCheckHistoryItem | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }
  const item = raw as Partial<UserCheckHistoryItem>;
  if (typeof item.id !== 'number' || typeof item.video_uuid !== 'string') {
    return undefined;
  }
  return item as UserCheckHistoryItem;
}

async function streamBackendJob(
  jobId: string,
  outerSignal: AbortSignal
): Promise<BackendFrameBatchResult> {
  let response: Response;
  try {
    response = await authorizedBackendFetch(
      `${BACKEND_BASE}/v1/jobs/${encodeURIComponent(jobId)}/stream`,
      { signal: outerSignal, headers: { Accept: 'text/event-stream' } }
    );
  } catch {
    return pollBackendJob(jobId, outerSignal);
  }
  if (!response.ok || !response.body) {
    return pollBackendJob(jobId, outerSignal);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let lastSeenStatus: string | undefined;
  try {
    while (true) {
      if (outerSignal.aborted) throw new DOMException('Aborted', 'AbortError');
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const blocks = buf.split('\n\n');
      buf = blocks.pop() ?? '';
      for (const block of blocks) {
        const lines = block.split('\n');
        const eventType = lines.find((l) => l.startsWith('event:'))?.slice('event:'.length).trim();
        const data = lines.find((l) => l.startsWith('data:'))?.slice('data:'.length).trim();
        if (!eventType || !data) continue;
        if (eventType === 'status') {
          try {
            const parsed = JSON.parse(data) as { status?: unknown };
            if (typeof parsed.status === 'string') {
              lastSeenStatus = parsed.status;
            }
          } catch {
            // Leave the last known status unchanged for malformed status events.
          }
          continue;
        }
        if (eventType === 'done') {
          const j = JSON.parse(data) as {
            status: string;
            agent_response?: AgentBatchAnalysisResponse;
            history_item?: UserCheckHistoryItem;
            error?: string | null;
          };
          if (j.status === 'completed' && j.agent_response) {
            return {
              agent: normalizeAgentBatchResponse(j.agent_response as unknown),
              historyItem: parseHistoryItem(j.history_item)
            };
          }
          throw new Error(j.error || 'Backend analysis job failed');
        }
        if (eventType === 'error') {
          let errorMessage = 'Backend stream error';
          try {
            const parsed = JSON.parse(data) as { error?: unknown };
            if (typeof parsed.error === 'string' && parsed.error) {
              errorMessage = parsed.error;
            }
          } catch {
            // A malformed error payload is still recoverable while the job is non-terminal.
          }
          const streamStatusIsTerminal = lastSeenStatus === 'completed' || lastSeenStatus === 'failed';
          if (errorMessage === 'stream timed out' || !streamStatusIsTerminal) {
            debugLog('[ODIN] Backend job stream error; falling back to polling:', {
              jobId,
              error: errorMessage
            });
            return pollBackendJob(jobId, outerSignal);
          }
          throw new Error(errorMessage);
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  throw new Error('Backend job stream ended without result.');
}

async function pollBackendJob(
  jobId: string,
  outerSignal: AbortSignal
): Promise<BackendFrameBatchResult> {
  const deadline = Date.now() + AGENT_BATCH_TIMEOUT_MS;
  let delay = 400;
  while (Date.now() < deadline) {
    if (outerSignal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const r = await authorizedBackendFetch(`${BACKEND_BASE}/v1/jobs/${encodeURIComponent(jobId)}`);
    const text = await r.text();
    let j: {
      status: string;
      agent_response?: AgentBatchAnalysisResponse;
      history_item?: UserCheckHistoryItem;
      error?: string | null;
    };
    try {
      j = JSON.parse(text) as typeof j;
    } catch {
      await new Promise((res) => setTimeout(res, delay));
      delay = Math.min(delay * 2, 5000);
      continue;
    }
    if (j.status === 'completed' && j.agent_response) {
      return {
        agent: normalizeAgentBatchResponse(j.agent_response as unknown),
        historyItem: parseHistoryItem(j.history_item)
      };
    }
    if (j.status === 'failed') {
      throw new Error(j.error || 'Backend analysis job failed');
    }
    await new Promise((res) => setTimeout(res, delay));
    delay = Math.min(delay * 2, 5000);
  }
  throw new Error('Backend job polling timed out.');
}

export async function postAudioThroughBackend(
  videoId: string,
  form: FormData,
  signal: AbortSignal
): Promise<{ verdict: 'deepfake' | 'authentic'; confidence: number | null }> {
  const res = await authorizedBackendFetch(
    `${BACKEND_BASE}/v1/videos/${encodeURIComponent(videoId)}/audio`,
    { method: 'POST', body: form, signal }
  );
  if (res.status === 429) {
    // Daily Gemini circuit breaker tripped (shared with frame analysis, #89) --
    // a clear, specific message instead of dumping the raw 429 body.
    throw new Error(AUDIO_QUOTA_EXHAUSTED_MESSAGE);
  }
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Backend audio status ${res.status}: ${text}`);
  }
  const data = JSON.parse(text) as { verdict: string; confidence: number | null };
  const verdict = data.verdict === 'deepfake' ? 'deepfake' : 'authentic';
  return { verdict, confidence: data.confidence ?? null };
}
