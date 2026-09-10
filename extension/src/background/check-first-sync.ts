import type {
  FrameMarker,
  VerifyResult,
  VideoFramesBatchPayload
} from '../shared/types';
import { buildVideoUuid } from '../shared/platform';
import { checkFirstToVerifyResult } from '../shared/trust';
import { debugLog } from '../shared/debug';
import type { AgentBatchAnalysisResponse } from './agent-client';
import type { BackendFrameBatchResult } from './backend-client';
import { fetchCheckFirst, postFrameBatchThroughBackend } from './backend-client';
import { setTabIconTrust } from './tab-icons';

export const latestVideoScanByTab = new Map<number, string>();

type VideoAgentAnalysisState = {
  uid: string;
  videoId: string;
  seenBatches: Set<number>;
  finalBatchSeen: boolean;
  deepfakeFound: boolean;
  maxConfidence: number;
  suspiciousFrames: Set<number>;
  lastUpdatedAt: number;
};

const VIDEO_AGENT_ANALYSIS_STATE_STORAGE_KEY = 'odinVideoAgentAnalysisState';

type StoredVideoAgentAnalysisState = Omit<
  VideoAgentAnalysisState,
  'seenBatches' | 'suspiciousFrames'
> & {
  seenBatches: number[];
  suspiciousFrames: number[];
};

function serializeVideoAgentAnalysisState(state: VideoAgentAnalysisState): StoredVideoAgentAnalysisState {
  return {
    ...state,
    seenBatches: Array.from(state.seenBatches),
    suspiciousFrames: Array.from(state.suspiciousFrames)
  };
}

function deserializeVideoAgentAnalysisState(value: unknown): VideoAgentAnalysisState | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  const state = value as Partial<StoredVideoAgentAnalysisState>;
  if (typeof state.uid !== 'string' || typeof state.videoId !== 'string') {
    return undefined;
  }

  return {
    uid: state.uid,
    videoId: state.videoId,
    seenBatches: new Set(
      Array.isArray(state.seenBatches) ? state.seenBatches.filter((value) => typeof value === 'number') : []
    ),
    finalBatchSeen: state.finalBatchSeen === true,
    deepfakeFound: state.deepfakeFound === true,
    maxConfidence: typeof state.maxConfidence === 'number' ? state.maxConfidence : 0,
    suspiciousFrames: new Set(
      Array.isArray(state.suspiciousFrames)
        ? state.suspiciousFrames.filter((value) => typeof value === 'number')
        : []
    ),
    lastUpdatedAt: typeof state.lastUpdatedAt === 'number' ? state.lastUpdatedAt : Date.now()
  };
}

async function readVideoAgentAnalysisState(key: string): Promise<VideoAgentAnalysisState | undefined> {
  const data = await browser.storage.session.get(VIDEO_AGENT_ANALYSIS_STATE_STORAGE_KEY);
  const stored = data[VIDEO_AGENT_ANALYSIS_STATE_STORAGE_KEY];
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
    return undefined;
  }

  return deserializeVideoAgentAnalysisState((stored as Record<string, unknown>)[key]);
}

async function writeVideoAgentAnalysisState(key: string, state: VideoAgentAnalysisState): Promise<void> {
  const data = await browser.storage.session.get(VIDEO_AGENT_ANALYSIS_STATE_STORAGE_KEY);
  const stored =
    data[VIDEO_AGENT_ANALYSIS_STATE_STORAGE_KEY] &&
    typeof data[VIDEO_AGENT_ANALYSIS_STATE_STORAGE_KEY] === 'object' &&
    !Array.isArray(data[VIDEO_AGENT_ANALYSIS_STATE_STORAGE_KEY])
      ? (data[VIDEO_AGENT_ANALYSIS_STATE_STORAGE_KEY] as Record<string, unknown>)
      : {};

  stored[key] = serializeVideoAgentAnalysisState(state);
  await browser.storage.session.set({ [VIDEO_AGENT_ANALYSIS_STATE_STORAGE_KEY]: stored });
}

export function computeFrameMarkers(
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

function trackAgentBatchProgress(
  payload: VideoFramesBatchPayload,
  response: AgentBatchAnalysisResponse
): Promise<VideoAgentAnalysisState> {
  const key = payload.scan_id || buildVideoUuid(payload.platform, payload.video_id);
  return readVideoAgentAnalysisState(key).then(async (existingState) => {
    const state =
      existingState ??
      {
        uid: response.uid,
        videoId: payload.video_id,
        seenBatches: new Set<number>(),
        finalBatchSeen: false,
        deepfakeFound: false,
        maxConfidence: 0,
        suspiciousFrames: new Set<number>(),
        lastUpdatedAt: Date.now()
      };

    state.seenBatches.add(response.batch_index);
    state.finalBatchSeen = state.finalBatchSeen || payload.is_final_batch;
    state.maxConfidence = Math.max(state.maxConfidence, response.confidence);
    state.lastUpdatedAt = Date.now();

    if (response.batch_verdict === 'deepfake') {
      state.deepfakeFound = true;
      for (const frameNumber of response.suspicious_frame_numbers) {
        state.suspiciousFrames.add(frameNumber);
      }
    }

    await writeVideoAgentAnalysisState(key, state);
    return state;
  });
}

function agentProgressVerifyResult(state: VideoAgentAnalysisState): VerifyResult {
  const suspiciousFrames = Array.from(state.suspiciousFrames).sort((a, b) => a - b);

  if (state.deepfakeFound) {
    return {
      trustLevel: 'red',
      label: 'Deepfake: True',
      reason: 'At least one frame batch was deepfake.',
      confidence: state.maxConfidence,
      manipulationPoints: suspiciousFrames.map((frameNumber) => `Frame ${frameNumber}`),
      source: 'agent',
      isDeepfake: true
    };
  }

  if (state.finalBatchSeen) {
    return {
      trustLevel: 'green',
      label: 'Authentic',
      reason: `Agent completed visual analysis across ${state.seenBatches.size} batches.`,
      confidence: state.maxConfidence,
      source: 'agent',
      isDeepfake: false
    };
  }

  return {
    trustLevel: 'yellow',
    label: 'Checking',
    reason: `Agent analyzed ${state.seenBatches.size} frame batch${state.seenBatches.size === 1 ? '' : 'es'} so far.`,
    confidence: state.maxConfidence || undefined,
    source: 'agent',
    isDeepfake: undefined
  };
}

async function buildAgentAggregate(
  payload: VideoFramesBatchPayload,
  agentResponse: AgentBatchAnalysisResponse
): Promise<VerifyResult> {
  const state = await trackAgentBatchProgress(payload, agentResponse);
  return agentProgressVerifyResult(state);
}

async function resolveBatchAggregate(
  payload: VideoFramesBatchPayload,
  agentResponse: AgentBatchAnalysisResponse
): Promise<VerifyResult> {
  const agentAggregate = await buildAgentAggregate(payload, agentResponse);

  const videoUuid = buildVideoUuid(payload.platform, payload.video_id);
  const record = await fetchCheckFirst(videoUuid, payload.url);

  if (record?.final_status === 'Deepfake') {
    return checkFirstToVerifyResult(record);
  }

  // Prefer a definitive agent scan result over a global "processing" stub.
  if (agentAggregate.isDeepfake === true || agentAggregate.isDeepfake === false) {
    return agentAggregate;
  }

  if (
    record &&
    (record.final_status === 'Real' ||
      record.coverage_status === 'full' ||
      record.coverage_status === 'partial')
  ) {
    return checkFirstToVerifyResult(record);
  }

  if (record?.analysis_status === 'processing') {
    return checkFirstToVerifyResult(record);
  }

  return agentAggregate;
}

export async function handleVideoFramesBatch(
  payload: VideoFramesBatchPayload,
  tabId: number | undefined
): Promise<{
  ok: true;
  received: number;
  agent: AgentBatchAnalysisResponse;
  aggregate: VerifyResult;
  frameMarkers: FrameMarker[];
  historyItem?: BackendFrameBatchResult['historyItem'];
}> {
  const frameSizes = payload.frames.map((frame) => frame.size_bytes);
  if (tabId) {
    latestVideoScanByTab.set(tabId, payload.scan_id);
  }

  debugLog('[ODIN] Frame batch payload:', {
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

  const batchResult = await postFrameBatchThroughBackend(payload);
  const agentResponse = batchResult.agent;
  const aggregate = await resolveBatchAggregate(payload, agentResponse);
  let frameMarkers = computeFrameMarkers(payload, agentResponse);
  if (aggregate.isDeepfake === false) {
    frameMarkers = frameMarkers.filter((m) => m.kind === 'authentic');
  }

  if (tabId && latestVideoScanByTab.get(tabId) === payload.scan_id) {
    await setTabIconTrust(tabId, aggregate.trustLevel).catch(() => {});
  }

  debugLog('[ODIN] Agent frame batch result:', {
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
    frameMarkers,
    historyItem: batchResult.historyItem
  };
}
