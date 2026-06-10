import type { CheckFirstRecord, TrustLevel, VerifyResult } from './types';

const TERMINAL_VERDICTS = new Set(['Deepfake', 'Real', 'Not Sure']);

export function trustLevelForVerdict(
  finalStatus: string | null | undefined,
  options?: { analysisStatus?: string; sessionStatus?: string }
): TrustLevel {
  if (finalStatus === 'Deepfake') return 'red';
  if (finalStatus === 'Real') return 'green';
  if (finalStatus === 'Not Sure' || finalStatus === 'Partial Clean') return 'yellow';
  if (options?.analysisStatus === 'processing') return 'yellow';
  if (options?.sessionStatus === 'started' || options?.sessionStatus === 'processing') return 'yellow';
  return 'gray';
}

export function verdictLabelForFinalStatus(
  finalStatus: string | null | undefined,
  options?: { sessionStatus?: string }
): string {
  if (finalStatus && TERMINAL_VERDICTS.has(finalStatus)) {
    return finalStatus;
  }
  if (options?.sessionStatus === 'processing') return 'Checking';
  if (options?.sessionStatus === 'started') return 'In progress';
  if (options?.sessionStatus === 'failed') return 'Failed';
  if (options?.sessionStatus === 'interrupted') return 'Interrupted';
  return finalStatus ?? 'Unverified';
}

export function checkFirstToVerifyResult(record: CheckFirstRecord): VerifyResult {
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
