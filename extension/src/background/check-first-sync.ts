import type {
  FrameMarker,
  VerifyResult,
  VideoFramesBatchPayload
} from '../shared/types';
import { USE_BACKEND_ORCHESTRATOR } from '../shared/config';
import { buildVideoUuid } from '../shared/platform';
import { checkFirstToVerifyResult } from '../shared/trust';
import type { AgentBatchAnalysisResponse } from './agent-client';
import { postFrameBatchToAgent } from './agent-client';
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

const videoAgentAnalysisState = new Map<string, VideoAgentAnalysisState>();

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
): void {
  const key = payload.scan_id || buildVideoUuid(payload.platform, payload.video_id);
  const state =
    videoAgentAnalysisState.get(key) ??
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

  videoAgentAnalysisState.set(key, state);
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

function buildAgentAggregate(
  payload: VideoFramesBatchPayload,
  agentResponse: AgentBatchAnalysisResponse
): VerifyResult {
  trackAgentBatchProgress(payload, agentResponse);
  const key = payload.scan_id || buildVideoUuid(payload.platform, payload.video_id);
  const state = videoAgentAnalysisState.get(key);
  return state
    ? agentProgressVerifyResult(state)
    : agentProgressVerifyResult({
        uid: agentResponse.uid,
        videoId: payload.video_id,
        seenBatches: new Set([agentResponse.batch_index]),
        finalBatchSeen: payload.is_final_batch,
        deepfakeFound: agentResponse.batch_verdict === 'deepfake',
        maxConfidence: agentResponse.confidence,
        suspiciousFrames: new Set(agentResponse.suspicious_frame_numbers),
        lastUpdatedAt: Date.now()
      });
}

async function resolveBatchAggregate(
  payload: VideoFramesBatchPayload,
  agentResponse: AgentBatchAnalysisResponse
): Promise<VerifyResult> {
  const agentAggregate = buildAgentAggregate(payload, agentResponse);

  if (!USE_BACKEND_ORCHESTRATOR) {
    return agentAggregate;
  }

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

  const batchResult = USE_BACKEND_ORCHESTRATOR
    ? await postFrameBatchThroughBackend(payload)
    : { agent: await postFrameBatchToAgent(payload) };
  const agentResponse = batchResult.agent;
  const aggregate = await resolveBatchAggregate(payload, agentResponse);
  let frameMarkers = computeFrameMarkers(payload, agentResponse);
  if (aggregate.isDeepfake === false) {
    frameMarkers = frameMarkers.filter((m) => m.kind === 'authentic');
  }

  if (tabId && latestVideoScanByTab.get(tabId) === payload.scan_id) {
    await setTabIconTrust(tabId, aggregate.trustLevel).catch(() => {});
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
    frameMarkers,
    historyItem: batchResult.historyItem
  };
}
