import type { AudioAnalysisRequestMessage, Platform, VerifyResult } from '../shared/types';
import { debugLog } from '../shared/debug';
import {
  odinPillAudioClean,
  odinPillAudioDeepfake,
  odinPillAudioFailed,
  odinPillAudioSending,
  odinPillAudioSkipped,
  pushAnalysisPillFact
} from './analysis-status-pill';
import { mergeSeekbarMarkers, updateSeekbarOverlay } from './seekbar-markers';
import { buildVideoUuid } from './platforms';
import {
  syncVerificationUi,
  upsertIdentityState
} from './verification-flow';
import { contentStore } from './content-state';
import type { AudioCaptureSession, FrameCaptureSession } from './content-types';

export function hasPendingAudioAnalysis(session: FrameCaptureSession): boolean {
  if (contentStore.deepfakeDetectedScanIds.has(session.scanId)) {
    return false;
  }
  return (
    contentStore.activeAudioCaptureSession?.scanId === session.scanId &&
    !contentStore.activeAudioCaptureSession.stopped &&
    !contentStore.activeAudioCaptureSession.analysisStarted
  );
}


export function setAudioProcessingState(session: FrameCaptureSession): void {
  const contentIdentity = session.contentIdentity;
  const current = contentStore.verificationByIdentity.get(contentIdentity);
  upsertIdentityState(contentIdentity, {
    status: 'checking',
    result: {
      trustLevel: 'yellow',
      label: 'Checking',
      reason: 'Visual scan done. Audio analysis in progress.',
      source: 'audio',
      isDeepfake: undefined
    },
    startedAt: current?.startedAt ?? Date.now(),
    requestId: current?.requestId ?? contentStore.nextVerificationRequestId++,
    lastMediaRef: session.media
  });
  syncVerificationUi(contentIdentity);
}


export function startAudioCapture(
  scanId: string,
  videoId: string,
  platform: Platform,
  media: HTMLVideoElement
): void {
  discardAudioCapture();
  try {
    const captureStream = (media as HTMLVideoElement & { captureStream?: () => MediaStream }).captureStream;
    if (typeof captureStream !== 'function') {
      debugLog('[ODIN] Audio capture skipped: captureStream unavailable', { videoId, platform });
      return;
    }
    const stream = captureStream.call(media);
    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) {
      debugLog('[ODIN] Audio capture skipped: no audio tracks', { videoId, platform });
      return;
    }
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : 'audio/webm';
    const audioStream = new MediaStream(audioTracks);
    const recorder = new MediaRecorder(audioStream, { mimeType });
    const session: AudioCaptureSession = {
      scanId,
      videoId,
      platform,
      mediaRecorder: recorder,
      chunks: [],
      mimeType,
      startedAt: Date.now(),
      stopped: false,
      analysisStarted: false
    };
    recorder.addEventListener('dataavailable', (e) => {
      if (e.data.size > 0) {
        session.chunks.push(e.data);
      }
    });
    recorder.start(1000);
    contentStore.activeAudioCaptureSession = session;
    debugLog('[ODIN] Starting audio capture:', { scanId, videoId, platform, mimeType });
  } catch (err) {
    debugLog('[ODIN] Audio capture unavailable (DRM or unsupported):', err instanceof Error ? err.message : String(err));
  }
}


export function discardAudioCapture(): void {
  const session = contentStore.activeAudioCaptureSession;
  contentStore.activeAudioCaptureSession = null;
  if (!session || session.stopped) {
    return;
  }
  session.stopped = true;
  try {
    if (session.mediaRecorder.state !== 'inactive') {
      session.mediaRecorder.stop();
    }
  } catch {
    // ignore
  }
  session.chunks = [];
}


export function sendAudioForAnalysis(frameSession: FrameCaptureSession): void {
  if (contentStore.deepfakeDetectedScanIds.has(frameSession.scanId)) {
    discardAudioCapture();
    return;
  }
  const audioSession = contentStore.activeAudioCaptureSession;
  if (!audioSession || audioSession.stopped || audioSession.scanId !== frameSession.scanId) {
    return;
  }
  audioSession.analysisStarted = true;
  audioSession.stopped = true;
  contentStore.activeAudioCaptureSession = null;

  const recorder = audioSession.mediaRecorder;
  const durationSeconds = (Date.now() - audioSession.startedAt) / 1000;

  void (async () => {
    try {
      let blob: Blob;
      if (recorder.state !== 'inactive') {
        blob = await new Promise<Blob>((resolve) => {
          const onStop = () => {
            recorder.removeEventListener('stop', onStop);
            resolve(new Blob(audioSession.chunks, { type: audioSession.mimeType }));
          };
          recorder.addEventListener('stop', onStop);
          recorder.stop();
        });
      } else {
        blob = new Blob(audioSession.chunks, { type: audioSession.mimeType });
      }

      if (blob.size === 0) {
        pushAnalysisPillFact(odinPillAudioSkipped());
        const contentIdentity = frameSession.contentIdentity;
        const current = contentStore.verificationByIdentity.get(contentIdentity);
        upsertIdentityState(contentIdentity, {
          status: 'done',
          result: {
            trustLevel: 'green',
            label: 'Authentic',
            reason: 'Visual and audio checks completed without deepfake evidence.',
            source: 'audio',
            isDeepfake: false
          },
          startedAt: current?.startedAt ?? Date.now(),
          requestId: current?.requestId ?? contentStore.nextVerificationRequestId++,
          lastMediaRef: frameSession.media
        });
        syncVerificationUi(contentIdentity);
        return;
      }

      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = '';
      for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      const base64 = btoa(binary);

      pushAnalysisPillFact(odinPillAudioSending());
      debugLog('[ODIN] Sending audio for analysis:', {
        video_id: audioSession.videoId,
        scan_id: audioSession.scanId,
        duration_seconds: durationSeconds,
        size_bytes: blob.size
      });

      let response: { ok?: boolean; verdict?: string; confidence?: number | null; error?: string } | null = null;
      try {
        const audioUuid = buildVideoUuid(audioSession.platform, audioSession.videoId);
        response = await browser.runtime.sendMessage({
          type: 'AUDIO_ANALYSIS_REQUEST',
          payload: {
            scan_id: audioSession.scanId,
            video_id: audioSession.videoId,
            platform: audioSession.platform,
            video_uuid: audioUuid,
            audio_base64: base64,
            mime_type: audioSession.mimeType,
            duration_seconds: durationSeconds,
            uid: audioUuid
          }
        } satisfies AudioAnalysisRequestMessage);
      } catch (err) {
        console.warn('[ODIN] Audio analysis request failed:', err instanceof Error ? err.message : String(err));
        pushAnalysisPillFact(odinPillAudioFailed());
        const contentIdentity = frameSession.contentIdentity;
        const current = contentStore.verificationByIdentity.get(contentIdentity);
        upsertIdentityState(contentIdentity, {
          status: 'error',
          result: {
            trustLevel: 'gray',
            label: 'Error',
            reason: 'Audio analysis failed after visual scan completed.',
            source: 'audio',
            isDeepfake: undefined
          },
          startedAt: current?.startedAt ?? Date.now(),
          requestId: current?.requestId ?? contentStore.nextVerificationRequestId++,
          lastMediaRef: frameSession.media
        });
        syncVerificationUi(contentIdentity);
        return;
      }

      debugLog('[ODIN] Audio analysis result:', {
        video_id: audioSession.videoId,
        scan_id: audioSession.scanId,
        ok: response?.ok === true,
        verdict: response?.verdict,
        confidence: response?.confidence,
        error: response?.ok === false ? response.error : undefined
      });

      if (!response?.ok) {
        pushAnalysisPillFact(odinPillAudioFailed(response?.error));
        const contentIdentity = frameSession.contentIdentity;
        const current = contentStore.verificationByIdentity.get(contentIdentity);
        upsertIdentityState(contentIdentity, {
          status: 'error',
          result: {
            trustLevel: 'gray',
            label: 'Error',
            reason: response?.error ?? 'Audio analysis failed after visual scan completed.',
            source: 'audio',
            isDeepfake: undefined
          },
          startedAt: current?.startedAt ?? Date.now(),
          requestId: current?.requestId ?? contentStore.nextVerificationRequestId++,
          lastMediaRef: frameSession.media
        });
        syncVerificationUi(contentIdentity);
        return;
      }

      if (response.verdict !== 'deepfake') {
        const contentIdentity = frameSession.contentIdentity;
        const current = contentStore.verificationByIdentity.get(contentIdentity);
        upsertIdentityState(contentIdentity, {
          status: 'done',
          result: {
            trustLevel: 'green',
            label: 'Authentic',
            reason: 'Visual and audio checks completed without deepfake evidence.',
            confidence: typeof response.confidence === 'number' ? response.confidence : undefined,
            source: 'audio',
            isDeepfake: false
          },
          startedAt: current?.startedAt ?? Date.now(),
          requestId: current?.requestId ?? contentStore.nextVerificationRequestId++,
          lastMediaRef: frameSession.media
        });
        pushAnalysisPillFact(odinPillAudioClean());
        syncVerificationUi(contentIdentity);
        return;
      }

      const contentIdentity = frameSession.contentIdentity;
      const current = contentStore.verificationByIdentity.get(contentIdentity);
      const deepfakeResult: VerifyResult = {
        trustLevel: 'red',
        label: 'Audio Deepfake Found',
        reason: 'Audio analysis detected deepfake manipulation in this video.',
        confidence: typeof response.confidence === 'number' ? response.confidence : undefined,
        source: 'audio',
        isDeepfake: true
      };
      upsertIdentityState(contentIdentity, {
        status: 'done',
        result: deepfakeResult,
        startedAt: current?.startedAt ?? Date.now(),
        requestId: current?.requestId ?? contentStore.nextVerificationRequestId++,
        lastMediaRef: frameSession.media
      });
      mergeSeekbarMarkers(
        audioSession.videoId,
        [{ timestamp_seconds: 0, kind: 'deepfake' }],
        frameSession.metadata.duration_seconds
      );
      updateSeekbarOverlay(audioSession.videoId, contentStore.extensionEnabled);
      pushAnalysisPillFact(odinPillAudioDeepfake());
      syncVerificationUi(contentIdentity);
    } catch (err) {
      console.warn('[ODIN] Audio analysis failed:', err instanceof Error ? err.message : String(err));
      const contentIdentity = frameSession.contentIdentity;
      const current = contentStore.verificationByIdentity.get(contentIdentity);
      if (current?.status === 'checking') {
        upsertIdentityState(contentIdentity, {
          status: 'error',
          result: {
            trustLevel: 'gray',
            label: 'Error',
            reason: 'Audio analysis failed after visual scan completed.',
            source: 'audio',
            isDeepfake: undefined
          },
          startedAt: current.startedAt,
          requestId: current.requestId,
          lastMediaRef: frameSession.media
        });
        syncVerificationUi(contentIdentity);
      }
    }
  })();
}

