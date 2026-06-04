import type {
  AudioAnalysisRequestMessage,
  CheckFirstLookupMessage,
  CheckFirstRecord,
  CheckStartPayload,
  CheckStartServiceResponse,
  DeepfakeCacheEntry,
  FrameMarker,
  Platform,
  RuntimeMessage,
  ScanHistoryEntry,
  SupabaseSessionPayload,
  VerifyMediaMessage,
  VerifyResult,
  VideoFramesBatchPayload,
  VideoMetadataPayload
} from '../shared/types';

const ORCHESTRATOR_BASE =
  import.meta.env.VITE_ORCHESTRATOR_BASE ?? 'http://localhost:3000';
const AGENT_BASE = import.meta.env.VITE_AGENT_BASE ?? 'http://127.0.0.1:8002';
const BACKEND_BASE = (import.meta.env.VITE_BACKEND_BASE ?? '').trim();
const ONBOARDING_URL = (
  import.meta.env.VITE_ONBOARDING_URL ?? 'http://localhost:3000/onboarding'
).trim();
const USE_BACKEND_ORCHESTRATOR = BACKEND_BASE.length > 0;

function onboardingUrlWithSource(): string {
  const url = new URL(ONBOARDING_URL);
  url.searchParams.set('source', 'extension');
  return url.toString();
}

const FORWARD_METADATA_TO_ORCHESTRATOR =
  import.meta.env.VITE_FORWARD_METADATA_TO_ORCHESTRATOR === 'true';
const USE_ORCHESTRATOR_VERIFY = import.meta.env.VITE_USE_ORCHESTRATOR_VERIFY === 'true';
const RESULT_TTL_MS = 30000;
const BACKEND_VERIFY_TIMEOUT_MS = 125000;
const AGENT_BATCH_TIMEOUT_MS = 130000;
const DEEPFAKE_CACHE_STORAGE_KEY = 'veri-deepfake-cache';
const DEEPFAKE_CACHE_MAX_ITEMS = 5;
const SUPABASE_SESSION_STORAGE_KEY = 'veriSupabaseSession';
const SCAN_HISTORY_KEY = 'veriScanHistory';
const SCAN_HISTORY_MAX = 50;

type AgentBatchAnalysisResponse = {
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

type VideoAgentAnalysisState = {
  uid: string;
  videoId: string;
  seenBatches: Set<number>;
  finalBatchSeen: boolean;
  expectedBatchCount: number | null;
  deepfakeFound: boolean;
  maxConfidence: number;
  suspiciousFrames: Set<number>;
  lastUpdatedAt: number;
};

const recentResults = new Map<
  string,
  {
    value: VerifyResult;
    at: number;
  }
>();
const latestVideoScanByTab = new Map<number, string>();
const videoMetadataCache = new Map<string, VideoMetadataPayload>();

/**
 * Manages persistent Chrome storage cache for the last N deepfake verification results
 */
class DeepfakeCache {
  private entries: Map<string, DeepfakeCacheEntry> = new Map();
  private initialized: Promise<void>;

  constructor() {
    this.initialized = this.loadFromStorage();
  }

  private async loadFromStorage(): Promise<void> {
    try {
      const data = await chrome.storage.local.get(DEEPFAKE_CACHE_STORAGE_KEY);
      if (data[DEEPFAKE_CACHE_STORAGE_KEY]) {
        const items = data[DEEPFAKE_CACHE_STORAGE_KEY] as DeepfakeCacheEntry[];
        items.forEach((entry) => {
          this.entries.set(entry.signature, entry);
        });
        console.log('[VERI-Real] Loaded cache with', this.entries.size, 'entries');
      }
    } catch (err) {
      console.warn('[VERI-Real] Failed to load cache from storage:', err);
    }
  }

  private async saveToStorage(): Promise<void> {
    try {
      const items = Array.from(this.entries.values())
        .sort((a, b) => b.timestamp - a.timestamp)
        .slice(0, DEEPFAKE_CACHE_MAX_ITEMS);
      await chrome.storage.local.set({
        [DEEPFAKE_CACHE_STORAGE_KEY]: items
      });
      console.log('[VERI-Real] Saved cache with', items.length, 'entries');
    } catch (err) {
      console.warn('[VERI-Real] Failed to save cache to storage:', err);
    }
  }

  async ensureInitialized(): Promise<void> {
    await this.initialized;
  }

  get(signature: string): DeepfakeCacheEntry | undefined {
    return this.entries.get(signature);
  }

  async set(signature: string, entry: DeepfakeCacheEntry): Promise<void> {
    this.entries.set(signature, entry);
    // Auto-prune to keep only max items
    if (this.entries.size > DEEPFAKE_CACHE_MAX_ITEMS) {
      const sorted = Array.from(this.entries.values())
        .sort((a, b) => b.timestamp - a.timestamp);
      this.entries.clear();
      sorted.slice(0, DEEPFAKE_CACHE_MAX_ITEMS).forEach((entry) => {
        this.entries.set(entry.signature, entry);
      });
    }
    await this.saveToStorage();
  }

  async clear(): Promise<void> {
    this.entries.clear();
    try {
      await chrome.storage.local.remove(DEEPFAKE_CACHE_STORAGE_KEY);
    } catch (err) {
      console.warn('[VERI-Real] Failed to clear cache:', err);
    }
  }
}

const deepfakeCache = new DeepfakeCache();

async function appendScanHistory(entry: ScanHistoryEntry): Promise<void> {
  try {
    const data = await chrome.storage.local.get(SCAN_HISTORY_KEY);
    const history = (data[SCAN_HISTORY_KEY] as ScanHistoryEntry[] | undefined) ?? [];
    const filtered = history.filter((e) => e.id !== entry.id);
    const updated = [entry, ...filtered].slice(0, SCAN_HISTORY_MAX);
    await chrome.storage.local.set({ [SCAN_HISTORY_KEY]: updated });
  } catch (err) {
    console.warn('[VERI-Real] Failed to save scan history:', err);
  }
}

type IconTrust = 'green' | 'yellow' | 'red' | 'gray' | 'unknown';
const tabTrust = new Map<number, IconTrust>();
const videoAgentAnalysisState = new Map<string, VideoAgentAnalysisState>();

chrome.runtime.onInstalled.addListener(async () => {
  const { veriRealEnabled } = await chrome.storage.sync.get('veriRealEnabled');
  if (typeof veriRealEnabled !== 'boolean') {
    await chrome.storage.sync.set({ veriRealEnabled: true });
  }
  await chrome.action.setBadgeText({ text: '' });
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});

chrome.runtime.onMessageExternal.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'SUPABASE_SESSION') {
    return false;
  }

  void (async () => {
    try {
      await storeSupabaseSession(message.session);
      sendResponse({ ok: true });
    } catch (err) {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  })();

  return true;
});

async function storeSupabaseSession(session: unknown): Promise<void> {
  if (!session || typeof session !== 'object') {
    throw new Error('Supabase session payload is missing.');
  }

  const payload = session as SupabaseSessionPayload;
  if (typeof payload.access_token !== 'string' || !payload.access_token) {
    throw new Error('Supabase session is missing access_token.');
  }

  await chrome.storage.local.set({ [SUPABASE_SESSION_STORAGE_KEY]: payload });
  console.log('[VERI-Real] Stored Supabase session for user:', payload.user?.id ?? 'unknown');
}

export async function getAccessToken(): Promise<string | null> {
  const data = await chrome.storage.local.get(SUPABASE_SESSION_STORAGE_KEY);
  const session = data[SUPABASE_SESSION_STORAGE_KEY] as SupabaseSessionPayload | undefined;
  if (!session?.access_token) {
    return null;
  }

  if (session.expires_at && session.expires_at * 1000 < Date.now() - 30_000) {
    return null;
  }

  return session.access_token;
}

async function getAuthenticatedUserId(): Promise<string | null> {
  const data = await chrome.storage.local.get(SUPABASE_SESSION_STORAGE_KEY);
  const session = data[SUPABASE_SESSION_STORAGE_KEY] as SupabaseSessionPayload | undefined;
  return session?.user?.id ?? null;
}

async function authorizedBackendFetch(url: string, init?: RequestInit): Promise<Response> {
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

chrome.runtime.onMessage.addListener((message: RuntimeMessage, sender, sendResponse) => {
  console.log('[VERI-Real] Service Worker received message:', message);

  if (message.type === 'VIDEO_METADATA') {
    void (async () => {
      try {
        console.log('[VERI-Real] Metadata payload:', {
          timestamp: new Date().toISOString(),
          ...message.payload
        });
        videoMetadataCache.set(message.payload.video_id, message.payload);
        if (FORWARD_METADATA_TO_ORCHESTRATOR) {
          await forwardMetadataToBackend(message.payload);
        }
        sendResponse({ ok: true });
      } catch (err) {
        console.error('[VERI-Real] Metadata forwarding failed:', err);
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    })();

    return true;
  }

  if (message.type === 'SUPABASE_SESSION') {
    void (async () => {
      try {
        await storeSupabaseSession(message.session);
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    })();
    return true;
  }

  if (message.type === 'CHECK_START') {
    void (async () => {
      try {
        const result = await postCheckStart(message.payload);
        sendResponse(result);
      } catch (err) {
        console.error('[VERI-Real] check/start failed:', err);
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        } satisfies CheckStartServiceResponse);
      }
    })();
    return true;
  }

  if (message.type === 'CHECK_FIRST_LOOKUP') {
    void (async () => {
      try {
        const lookup = message as CheckFirstLookupMessage;
        const record = await fetchCheckFirst(lookup.payload.video_uuid, lookup.payload.url);
        if (!record) {
          sendResponse({ ok: true, found: false });
          return;
        }
        sendResponse({
          ok: true,
          found: true,
          record,
          verifyResult: checkFirstToVerifyResult(record)
        });
      } catch (err) {
        console.error('[VERI-Real] check_first lookup failed:', err);
        sendResponse({
          ok: false,
          found: false,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    })();
    return true;
  }

  if (message.type === 'VIDEO_FRAMES_BATCH') {
    void (async () => {
      try {
        const result = await handleVideoFramesBatch(message.payload, sender.tab?.id);
        sendResponse(result);
      } catch (err) {
        console.error('[VERI-Real] Agent frame batch forwarding failed:', err);
        if (sender.tab?.id) {
          await setTabIconTrust(sender.tab.id, 'gray').catch(() => {});
        }
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    })();
    return true;
  }
  
  if (message.type === 'AUDIO_ANALYSIS_REQUEST') {
    void (async () => {
      try {
        const result = await handleAudioAnalysis(message.payload);
        sendResponse({ ok: true, ...result });
      } catch (err) {
        console.warn('[VERI-Real] Audio analysis failed:', err);
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    })();
    return true;
  }

  if (message.type !== 'VERIFY_MEDIA') {
    return false;
  }

  // A. This IIFE ensures the async work is contained and always calls sendResponse
  (async () => {
    try {
      // 1. Attempt the backend verification
      const result = USE_ORCHESTRATOR_VERIFY
        ? await verifyWithBackend(message.payload)
        : buildAgentOnlyVerifyResult(message.payload);
      console.log('[VERI-Real] Verification result:', result);
      
      // 2. Update the UI icon
      if (sender.tab?.id) {
        await updateTabIcon(sender.tab.id, result.trustLevel).catch(() => {});
      }
      
      // 3. CRITICAL: Send the result back to main.ts
      sendResponse(result);
    } catch (err) {
      console.error('[VERI-Real] Service Worker Error:', err);
      
      // 4. Fallback so main.ts doesn't hang on "Checking"
      const fallback: VerifyResult = {
        trustLevel: 'gray',
        label: 'Neutral (Unverified)',
        reason: err instanceof Error ? err.message : 'Backend connection failed',
        source: 'extension-fallback'
      };
      sendResponse(fallback);
    }
  })();

  // B. This must remain at the bottom to tell Chrome we will respond asynchronously
  return true; 
});

function buildVideoUuid(platform: Platform, videoId: string): string {
  return `${platform}:${videoId}`;
}

function platformDisplayName(platform: Platform): string {
  if (platform === 'youtube') return 'YouTube';
  if (platform === 'twitter') return 'Twitter';
  return 'TikTok';
}

async function postCheckStart(payload: CheckStartPayload): Promise<CheckStartServiceResponse> {
  if (!USE_BACKEND_ORCHESTRATOR) {
    return { ok: false, skipped: true };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);
  try {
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
      const code =
        typeof raw.code === 'string'
          ? raw.code
          : typeof raw.detail === 'string'
            ? raw.detail
            : 'forbidden';
      return {
        ok: false,
        gate: true,
        code,
        message: typeof raw.message === 'string' ? raw.message : undefined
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
      console.warn('[VERI-Real] check/start video_uuid mismatch', {
        expected: payload.video_uuid,
        received: videoUuid
      });
      return { ok: false, error: 'video_uuid mismatch' };
    }

    const verifyResult =
      record && (record.final_status || record.coverage_status || record.analysis_status)
        ? checkFirstToVerifyResult(record)
        : undefined;

    return {
      ok: true,
      video_uuid: videoUuid,
      found: Boolean(record?.final_status || record?.coverage_status === 'partial'),
      record: record ?? undefined,
      verifyResult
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

async function fetchCheckFirst(
  videoUuid: string,
  url?: string
): Promise<CheckFirstRecord | null> {
  if (!USE_BACKEND_ORCHESTRATOR) {
    return null;
  }
  const encoded = encodeURIComponent(videoUuid);
  let endpoint = `${BACKEND_BASE}/v1/check-first/${encoded}`;
  if (!videoUuid && url) {
    endpoint = `${BACKEND_BASE}/v1/check-first?url=${encodeURIComponent(url)}`;
  }
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await authorizedBackendFetch(endpoint, { signal: controller.signal });
    if (res.status === 404) {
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

function checkFirstToVerifyResult(record: CheckFirstRecord): VerifyResult {
  const confidence =
    record.confidence_score != null ? Math.round(record.confidence_score) : undefined;

  if (record.final_status === 'Deepfake') {
    return {
      trustLevel: 'red',
      label: 'Deepfake: True',
      reason: 'This video was previously verified as a deepfake in the global database.',
      confidence,
      source: 'check_first',
      isDeepfake: true,
      skipFrameCapture: true,
      checkFirst: record
    };
  }

  if (record.coverage_status === 'full' && record.final_status === 'Real') {
    return {
      trustLevel: 'green',
      label: 'Authentic',
      reason: 'This video was previously verified as authentic with full coverage.',
      confidence,
      source: 'check_first',
      isDeepfake: false,
      skipFrameCapture: true,
      checkFirst: record
    };
  }

  if (record.coverage_status === 'partial') {
    return {
      trustLevel: 'yellow',
      label: 'Partially verified',
      reason: 'Part of this video was previously checked clean; continuing analysis for remaining segments.',
      confidence,
      source: 'check_first',
      isDeepfake: undefined,
      skipFrameCapture: false,
      checkFirst: record
    };
  }

  if (record.analysis_status === 'processing') {
    return {
      trustLevel: 'yellow',
      label: 'Checking',
      reason: 'This video is being analyzed globally; local scan will continue.',
      source: 'check_first',
      isDeepfake: undefined,
      skipFrameCapture: false,
      checkFirst: record
    };
  }

  if (record.analysis_status === 'failed') {
    return {
      trustLevel: 'gray',
      label: 'Neutral (Unverified)',
      reason: record.error_message ?? 'Previous global analysis failed.',
      source: 'check_first',
      isDeepfake: undefined,
      skipFrameCapture: false,
      checkFirst: record
    };
  }

  return {
    trustLevel: 'yellow',
    label: 'Checking',
    reason: 'No prior global verification; starting analysis.',
    source: 'check_first',
    isDeepfake: undefined,
    skipFrameCapture: false,
    checkFirst: record
  };
}

function buildAgentOnlyVerifyResult(payload: VerifyMediaMessage['payload']): VerifyResult {
  if (payload.mediaType === 'video') {
    return {
      trustLevel: 'yellow',
      label: 'Checking',
      reason: 'Agent frame analysis is running. The extension badge will update as frame batches complete.',
      source: 'agent',
      isDeepfake: undefined
    };
  }

  return {
    trustLevel: 'gray',
    label: 'Neutral (Unverified)',
    reason: 'Direct agent mode currently analyzes video frame batches only.',
    source: 'agent',
    isDeepfake: undefined
  };
}

async function handleVideoFramesBatch(
  payload: VideoFramesBatchPayload,
  tabId: number | undefined
): Promise<{
  ok: true;
  received: number;
  agent: AgentBatchAnalysisResponse;
  aggregate: VerifyResult;
  frameMarkers: FrameMarker[];
}> {
  const frameSizes = payload.frames.map((frame) => frame.size_bytes);
  if (tabId) {
    latestVideoScanByTab.set(tabId, payload.scan_id);
  }

  console.log('[VERI-Real] Frame batch payload:', {
    timestamp: new Date().toISOString(),
    scan_id: payload.scan_id,
    url: payload.url,
    video_id: payload.video_id,
    page_url: payload.page_url,
    frame_count: payload.frames.length,
    frame_sizes: frameSizes,
    first_frame_timestamp: payload.frames[0]?.timestamp_seconds,
    last_frame_timestamp: payload.frames[payload.frames.length - 1]?.timestamp_seconds
  });

  const agentResponse = USE_BACKEND_ORCHESTRATOR
    ? await postFrameBatchThroughBackend(payload)
    : await postFrameBatchToAgent(payload);
  const aggregate = updateVideoAgentAnalysisState(payload, agentResponse);
  const frameMarkers = computeFrameMarkers(payload, agentResponse);

  if (tabId && latestVideoScanByTab.get(tabId) === payload.scan_id) {
    await setTabIconTrust(tabId, aggregate.trustLevel).catch(() => {});
  }

  if (payload.is_final_batch) {
    const meta = videoMetadataCache.get(payload.video_id);
    void appendScanHistory({
      id: payload.scan_id,
      videoId: payload.video_id,
      platform: payload.platform,
      platformName: payload.platform_name ?? platformDisplayName(payload.platform),
      title: meta?.content_title ?? null,
      channelName: payload.channel_name ?? meta?.channel_name ?? null,
      url: payload.url,
      pageUrl: payload.page_url,
      trustLevel: aggregate.trustLevel,
      verdict: aggregate.label,
      confidence: aggregate.confidence ?? null,
      durationSeconds: payload.video_total_seconds,
      scannedAt: new Date().toISOString(),
    });
  }

  console.log('[VERI-Real] Agent frame batch result:', {
    video_id: payload.video_id,
    batch_index: agentResponse.batch_index,
    batch_verdict: agentResponse.batch_verdict,
    confidence: agentResponse.confidence,
    suspicious_frame_numbers: agentResponse.suspicious_frame_numbers,
    aggregate
  });

  return {
    ok: true,
    received: payload.frames.length,
    agent: agentResponse,
    aggregate,
    frameMarkers
  };
}

async function getBackendUserId(): Promise<string> {
  const key = 'veriBackendUserId';
  const data = await chrome.storage.local.get(key);
  let id = data[key] as string | undefined;
  if (!id || typeof id !== 'string') {
    id = crypto.randomUUID();
    await chrome.storage.local.set({ [key]: id });
  }
  return id;
}

async function postFrameBatchThroughBackend(
  payload: VideoFramesBatchPayload
): Promise<AgentBatchAnalysisResponse> {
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
    return await pollBackendJob(raw.job_id, controller.signal);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Backend frame batch request timed out.');
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function pollBackendJob(
  jobId: string,
  outerSignal: AbortSignal
): Promise<AgentBatchAnalysisResponse> {
  const deadline = Date.now() + AGENT_BATCH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (outerSignal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const r = await authorizedBackendFetch(`${BACKEND_BASE}/v1/jobs/${encodeURIComponent(jobId)}`);
    const text = await r.text();
    let j: {
      status: string;
      agent_response?: AgentBatchAnalysisResponse;
      error?: string | null;
    };
    try {
      j = JSON.parse(text) as typeof j;
    } catch {
      await new Promise((res) => setTimeout(res, 400));
      continue;
    }
    if (j.status === 'completed' && j.agent_response) {
      return normalizeAgentBatchResponse(j.agent_response as unknown);
    }
    if (j.status === 'failed') {
      throw new Error(j.error || 'Backend analysis job failed');
    }
    await new Promise((res) => setTimeout(res, 400));
  }
  throw new Error('Backend job polling timed out.');
}

async function postFrameBatchToAgent(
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

function buildAgentBatchFormData(payload: VideoFramesBatchPayload): FormData {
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
    })),
    vector_match: null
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
  if (mimeType === 'image/png') {
    return 'png';
  }
  if (mimeType === 'image/webp') {
    return 'webp';
  }
  return 'jpg';
}

function computeFrameMarkers(
  payload: VideoFramesBatchPayload,
  agent: AgentBatchAnalysisResponse
): FrameMarker[] {
  const markers: FrameMarker[] = [];
  const suspicious = new Set(agent.suspicious_frame_numbers);

  if (agent.batch_verdict === 'authentic') {
    for (const frame of payload.frames) {
      markers.push({ timestamp_seconds: frame.timestamp_seconds, kind: 'authentic' });
    }
    return markers;
  }

  if (payload.frames.length === 0) {
    return markers;
  }

  if (suspicious.size === 0) {
    for (const frame of payload.frames) {
      markers.push({ timestamp_seconds: frame.timestamp_seconds, kind: 'deepfake' });
    }
    return markers;
  }

  for (const frame of payload.frames) {
    if (suspicious.has(frame.sequence_id)) {
      markers.push({ timestamp_seconds: frame.timestamp_seconds, kind: 'deepfake' });
    } else {
      markers.push({ timestamp_seconds: frame.timestamp_seconds, kind: 'authentic' });
    }
  }
  return markers;
}

function normalizeAgentBatchResponse(raw: unknown): AgentBatchAnalysisResponse {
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

function updateVideoAgentAnalysisState(
  payload: VideoFramesBatchPayload,
  response: AgentBatchAnalysisResponse
): VerifyResult {
  const key = payload.scan_id || buildVideoUuid(payload.platform, payload.video_id);
  const state =
    videoAgentAnalysisState.get(key) ??
    {
      uid: response.uid,
      videoId: payload.video_id,
      seenBatches: new Set<number>(),
      finalBatchSeen: false,
      expectedBatchCount: null,
      deepfakeFound: false,
      maxConfidence: 0,
      suspiciousFrames: new Set<number>(),
      lastUpdatedAt: Date.now()
    };

  state.seenBatches.add(response.batch_index);
  state.finalBatchSeen = state.finalBatchSeen || payload.is_final_batch;
  if (payload.is_final_batch) {
    state.expectedBatchCount = Math.max(
      state.expectedBatchCount ?? 0,
      response.batch_index
    );
  }
  state.maxConfidence = Math.max(state.maxConfidence, response.confidence);
  state.lastUpdatedAt = Date.now();

  if (response.batch_verdict === 'deepfake') {
    state.deepfakeFound = true;
    for (const frameNumber of response.suspicious_frame_numbers) {
      state.suspiciousFrames.add(frameNumber);
    }
  }

  videoAgentAnalysisState.set(key, state);
  return videoAgentStateToVerifyResult(state);
}

function videoAgentStateToVerifyResult(state: VideoAgentAnalysisState): VerifyResult {
  const suspiciousFrames = Array.from(state.suspiciousFrames).sort((a, b) => a - b);
  const expectedBatchCount = state.expectedBatchCount;
  const hasAllExpectedBatches =
    expectedBatchCount !== null &&
    state.seenBatches.size >= expectedBatchCount &&
    Array.from({ length: expectedBatchCount }, (_, index) => index + 1).every((batchIndex) =>
      state.seenBatches.has(batchIndex)
    );

  if (state.deepfakeFound) {
    return {
      trustLevel: 'red',
      label: 'Deepfake: True',
      reason: `At least one frame batch was deepfake. The video verdict is now deepfake by default.`,
      confidence: state.maxConfidence,
      manipulationPoints: suspiciousFrames.map((frameNumber) => `Frame ${frameNumber}`),
      source: 'agent',
      isDeepfake: true
    };
  }

  if (state.finalBatchSeen && hasAllExpectedBatches) {
    return {
      trustLevel: 'green',
      label: 'Authentic',
      reason: `Agent completed visual analysis across ${expectedBatchCount} batches.`,
      confidence: state.maxConfidence,
      source: 'agent',
      isDeepfake: false
    };
  }

  if (state.finalBatchSeen && expectedBatchCount !== null) {
    const missingCount = Math.max(0, expectedBatchCount - state.seenBatches.size);
    return {
      trustLevel: 'yellow',
      label: 'Checking',
      reason: `Waiting for ${missingCount} earlier frame batch${missingCount === 1 ? '' : 'es'} before visual verdict.`,
      confidence: state.maxConfidence || undefined,
      source: 'agent',
      isDeepfake: undefined
    };
  }

  return {
    trustLevel: 'yellow',
    label: 'Deepfake: Unknown',
    reason: `No deepfake batch found yet. Agent analyzed ${state.seenBatches.size} frame batches so far.`,
    confidence: state.maxConfidence || undefined,
    source: 'agent',
    isDeepfake: undefined
  };
}

async function handleAudioAnalysis(
  payload: AudioAnalysisRequestMessage['payload']
): Promise<{ verdict: 'deepfake' | 'authentic'; confidence: number | null }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 130000);
  try {
    const binaryStr = atob(payload.audio_base64);
    const bytes = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i++) bytes[i] = binaryStr.charCodeAt(i);
    const audioBlob = new Blob([bytes], { type: payload.mime_type.split(';')[0].trim() });

    if (USE_BACKEND_ORCHESTRATOR) {
      const form = new FormData();
      form.append('audio', audioBlob, 'audio.webm');
      form.append('scan_id', payload.scan_id);
      form.append('mime_type', payload.mime_type);
      if (payload.duration_seconds != null) form.append('duration_seconds', String(payload.duration_seconds));
      if (payload.uid) form.append('uid', payload.uid);
      const res = await authorizedBackendFetch(
        `${BACKEND_BASE}/v1/videos/${encodeURIComponent(payload.video_id)}/audio`,
        { method: 'POST', body: form, signal: controller.signal }
      );
      const text = await res.text();
      if (!res.ok) {
        throw new Error(`Backend audio status ${res.status}: ${text}`);
      }
      const data = JSON.parse(text) as { verdict: string; confidence: number | null };
      const verdict = data.verdict === 'deepfake' ? 'deepfake' : 'authentic';
      return { verdict, confidence: data.confidence ?? null };
    } else {
      const form = new FormData();
      form.append('audio', audioBlob, 'audio.webm');
      form.append('request_id', `${payload.scan_id}:audio`);
      form.append('video_uuid', payload.video_uuid);
      form.append('mime_type', payload.mime_type);
      if (payload.duration_seconds != null) form.append('duration_seconds', String(payload.duration_seconds));
      const res = await fetch(`${AGENT_BASE}/v1/analyze/audio`, {
        method: 'POST',
        body: form,
        signal: controller.signal
      });
      const text = await res.text();
      if (!res.ok) {
        throw new Error(`Agent audio status ${res.status}: ${text}`);
      }
      const data = JSON.parse(text) as { verdict: string; confidence?: number };
      const verdict = data.verdict === 'deepfake' ? 'deepfake' : 'authentic';
      return { verdict, confidence: data.confidence ?? null };
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Audio analysis request timed out.');
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function forwardMetadataToBackend(payload: VideoMetadataPayload): Promise<void> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);

  try {
    const response = await fetch(`${ORCHESTRATOR_BASE}/api/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contentUrl: payload.url,
        platform: payload.platform,
        metadata: payload
      }),
      signal: controller.signal
    });

    if (!response.ok) {
      throw new Error(`Metadata endpoint status ${response.status}`);
    }
  } finally {
    clearTimeout(timeoutId);
  }
}

async function verifyWithBackend(
  payload: VerifyMediaMessage['payload']
): Promise<VerifyResult> {
  await deepfakeCache.ensureInitialized();

  const effectiveUrl = payload.contentUrl ?? preferredVerificationUrl(payload);
  const platform = payload.platform ?? inferPlatform(payload, effectiveUrl);
  const hasHttpMediaUrl = isHttpUrl(effectiveUrl);

  if (!hasHttpMediaUrl) {
    return {
      trustLevel: 'gray',
      label: 'Neutral (Unverified)',
      reason: 'No usable HTTP media URL was available for verification.',
      source: 'extension-skip'
    };
  }

  const cacheKey = `${payload.mediaType}:${payload.signature}`;
  
  // Check memory cache first (fast, short-lived)
  const cached = recentResults.get(cacheKey);
  if (cached && Date.now() - cached.at < RESULT_TTL_MS) {
    console.log('[VERI-Real] Using in-memory cache for:', payload.signature);
    return cached.value;
  }

  // Check persistent localStorage cache
  const persistedCacheEntry = deepfakeCache.get(payload.signature);
  if (persistedCacheEntry) {
    console.log('[VERI-Real] Using persistent cache for:', payload.signature);
    const result = persistedCacheEntryToVerifyResult(persistedCacheEntry);
    recentResults.set(cacheKey, { value: result, at: Date.now() });
    return result;
  }

  // Cache miss - call backend
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), BACKEND_VERIFY_TIMEOUT_MS);

  let res: Response;
  try {
    res = await fetch(`${ORCHESTRATOR_BASE}/api/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contentUrl: effectiveUrl,
        platform
      }),
      signal: controller.signal
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return {
        trustLevel: 'gray',
        label: 'Neutral (Unverified)',
        reason: 'Verification timed out while waiting for backend response.',
        source: 'extension-timeout'
      };
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }

  if (!res.ok) {
    return {
      trustLevel: 'gray',
      label: 'Neutral (Unverified)',
      reason: `Verification backend unavailable (status ${res.status}).`,
      source: 'extension-fallback'
    };
  }

  const raw = (await res.json()) as {
    verified?: boolean | null;
    is_deepfake?: boolean;
    source?: string;
    confidence?: number;
    details?: string[];
    error?: string;
    status?: string;
    verification_skipped?: boolean;
  };

  if (raw.error) {
    return {
      trustLevel: 'gray',
      label: 'Error',
      reason: `Verification temporarily unavailable: ${raw.error}`,
      source: 'extension-fallback',
      status: 'error'
    };
  }

  if (raw.status === 'no_human_subject') {
    return {
      trustLevel: 'gray',
      label: 'No Human Subject',
      reason: raw.details?.[0] ?? 'No human subject detected. Analysis skipped.',
      source: raw.source ?? 'face_detection_gate',
      status: raw.status,
      isDeepfake: undefined
    };
  }

  if (raw.status === 'no_actionable_content') {
    return {
      trustLevel: 'gray',
      label: 'No Actionable Content',
      reason: raw.details?.[0] ?? 'No actionable content found. Analysis skipped.',
      source: raw.source ?? 'content_gate',
      status: raw.status,
      isDeepfake: undefined
    };
  }

  const source = (raw.source ?? 'unknown').toLowerCase();
  const confidence = typeof raw.confidence === 'number' ? raw.confidence : undefined;
  
  // Determine isDeepfake: blockchain-first, fallback to AI analysis
  let isDeepfake: boolean | undefined;
  if (typeof raw.is_deepfake === 'boolean') {
    isDeepfake = raw.is_deepfake;
  } else if (raw.verified === true) {
    isDeepfake = false;
  } else if (raw.verified === false) {
    isDeepfake = true;
  } else {
    isDeepfake = undefined;
  }

  // Build result with simplified binary color logic
  const result = buildDeepfakeResult(
    payload.signature,
    payload.mediaUrl,
    isDeepfake,
    confidence,
    source,
    raw.details ?? [],
    raw.status
  );

  // Cache the result
  await deepfakeCache.set(payload.signature, {
    url: payload.mediaUrl,
    signature: payload.signature,
    isDeepfake,
    confidence,
    timestamp: Date.now()
  });

  recentResults.set(cacheKey, { value: result, at: Date.now() });
  return result;
}

/**
 * Convert a persisted cache entry back to VerifyResult
 */
function persistedCacheEntryToVerifyResult(entry: DeepfakeCacheEntry): VerifyResult {
  return buildDeepfakeResult(
    entry.signature,
    entry.url,
    entry.isDeepfake,
    entry.confidence,
    'cache',
    []
  );
}

/**
 * Build a simplified verification result based on deepfake status
 * Red: deepfake detected
 * Green: authentic detected
 * Gray: unknown/no data
 */
function buildDeepfakeResult(
  signature: string,
  url: string,
  isDeepfake: boolean | undefined,
  confidence: number | undefined,
  source: string,
  details: string[],
  status?: string
): VerifyResult {
  if (isDeepfake === undefined) {
    return {
      trustLevel: 'gray',
      label: 'Neutral (Unverified)',
      reason: 'Verification result inconclusive.',
      source,
      status,
      isDeepfake: undefined
    };
  }

  if (isDeepfake) {
    // RED: Deepfake detected
    return {
      trustLevel: 'red',
      label: '⚠️ Deepfake Detected',
      reason: confidence !== undefined ? `Deepfake confidence: ${confidence.toFixed(0)}%` : 'Deepfake detected',
      confidence,
      source,
      status,
      isDeepfake: true,
      manipulationPoints: details
    };
  } else {
    // GREEN: Authentic
    return {
      trustLevel: 'green',
      label: '✓ Authentic',
      reason: confidence !== undefined ? `Authentic confidence: ${confidence.toFixed(0)}%` : 'Content appears authentic',
      confidence,
      source,
      status,
      isDeepfake: false
    };
  }
}

function isHttpUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function preferredVerificationUrl(payload: VerifyMediaMessage['payload']): string {
  if (payload.mediaType === 'video' && isSupportedVideoPageUrl(payload.pageUrl)) {
    return payload.pageUrl;
  }

  if (payload.effectiveUrl) {
    return payload.effectiveUrl;
  }

  return payload.mediaUrl;
}

function inferPlatform(
  payload: VerifyMediaMessage['payload'],
  effectiveUrl: string
): Platform {
  const candidateUrls = [effectiveUrl, payload.pageUrl, payload.mediaUrl];

  for (const raw of candidateUrls) {
    try {
      const host = new URL(raw).hostname.toLowerCase();
      if (
        host === 'x.com' ||
        host === 'www.x.com' ||
        host === 'twitter.com' ||
        host === 'www.twitter.com'
      ) {
        return 'twitter';
      }
      if (
        host === 'tiktok.com' ||
        host === 'www.tiktok.com' ||
        host === 'm.tiktok.com'
      ) {
        return 'tiktok';
      }
      if (
        host === 'youtube.com' ||
        host === 'www.youtube.com' ||
        host === 'm.youtube.com' ||
        host === 'youtu.be'
      ) {
        return 'youtube';
      }
    } catch {
      // Ignore invalid URLs and continue to next candidate.
    }
  }

  return 'youtube';
}

function isSupportedVideoPageUrl(raw: string): boolean {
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

async function updateTabIcon(tabId: number | undefined, trust: IconTrust): Promise<void> {
  if (typeof tabId !== 'number') {
    return;
  }

  const prev = tabTrust.get(tabId) ?? 'unknown';
  const next = mergeTrust(prev, trust);
  await setTabIconTrust(tabId, next);
}

async function setTabIconTrust(tabId: number | undefined, trust: IconTrust): Promise<void> {
  if (typeof tabId !== 'number') {
    return;
  }

  const next = trust;
  tabTrust.set(tabId, next);

  try {
    if (next === 'unknown') {
      await chrome.action.setBadgeText({ tabId, text: '' });
      return;
    }

    await chrome.action.setBadgeText({ tabId, text: '●' });
    await chrome.action.setBadgeBackgroundColor({ tabId, color: badgeColor(next) });
    await chrome.action.setBadgeTextColor({ tabId, color: '#ffffff' });
    await chrome.action.setTitle({
      tabId,
      title:
        next === 'green'
          ? 'VERI-Real: Verified Human'
          : next === 'yellow'
            ? 'VERI-Real: Likely Human'
            : next === 'gray'
              ? 'VERI-Real: Neutral (Unverified)'
              : 'VERI-Real: Synthetic Suspected'
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes('No tab with id')) {
      tabTrust.delete(tabId);
      return;
    }
    throw err;
  }
}

function mergeTrust(prev: IconTrust, next: IconTrust): IconTrust {
  const score = (value: IconTrust): number => {
    if (value === 'red') {
      return 3;
    }
    if (value === 'yellow') {
      return 2;
    }
    if (value === 'green') {
      return 1;
    }
    if (value === 'gray') {
      return 0.5;
    }
    return 0;
  };

  return score(next) >= score(prev) ? next : prev;
}

function badgeColor(trust: Exclude<IconTrust, 'unknown'>): string {
  if (trust === 'green') {
    return '#10b981';
  }
  if (trust === 'yellow') {
    return '#f59e0b';
  }
  if (trust === 'gray') {
    return '#64748b';
  }
  return '#ef4444';
}
