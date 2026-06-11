import type { CheckFirstRecord, TrustLevel, VerifyResult } from './types';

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
  if (finalStatus === 'Deepfake') {
    return 'Likely manipulated';
  }
  if (finalStatus === 'Real') {
    return 'Looks authentic';
  }
  if (finalStatus === 'Not Sure') {
    return 'Still checking';
  }
  if (options?.sessionStatus === 'processing') return 'Still checking';
  if (options?.sessionStatus === 'started') return 'Starting check';
  if (options?.sessionStatus === 'failed') return 'Check failed';
  if (options?.sessionStatus === 'interrupted') return 'Check stopped';
  return finalStatus ?? 'Not checked';
}

export function checkFirstToVerifyResult(record: CheckFirstRecord): VerifyResult {
  const confidence =
    record.confidence_score != null ? Math.round(record.confidence_score) : undefined;

  if (record.final_status === 'Deepfake') {
    return {
      trustLevel: 'red',
      label: 'Likely manipulated',
      reason: 'A previous check found signs of synthetic manipulation.',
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
      label: 'Looks authentic',
      reason: 'A previous full check did not find synthetic manipulation.',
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
      label: 'Partly checked',
      reason: 'Part of this video was checked. ODIN will keep checking the rest.',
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
      label: 'Still checking',
      reason: 'This video is still being checked. ODIN will keep scanning.',
      source: 'check_first',
      isDeepfake: undefined,
      skipFrameCapture: false,
      checkFirst: record
    };
  }

  if (record.analysis_status === 'failed') {
    return {
      trustLevel: 'gray',
      label: 'Not checked',
      reason: record.error_message ?? 'The previous check did not finish.',
      source: 'check_first',
      isDeepfake: undefined,
      skipFrameCapture: false,
      checkFirst: record
    };
  }

  return {
    trustLevel: 'yellow',
    label: 'Still checking',
    reason: 'No earlier check was found. ODIN is starting one now.',
    source: 'check_first',
    isDeepfake: undefined,
    skipFrameCapture: false,
    checkFirst: record
  };
}
