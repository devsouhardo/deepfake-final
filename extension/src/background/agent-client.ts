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
