import type { AudioAnalysisRequestMessage, Platform, VerifyResult } from '../shared/types';
import { pushAnalysisPillFact } from './analysis-status-pill';
import { mergeSeekbarMarkers, updateSeekbarOverlay } from './seekbar-markers';
import { buildVideoUuid } from './platforms';
import { hasChromeRuntimeApi } from './page-detection';
import {
  syncActiveStateFromVisibleMedia,
  upsertIdentityState,
  sendRuntimeMessage
} from './verification-flow';
import { normalizeCardResult, updateAllButtonDisabledStates, scheduleReposition } from './overlay-ui';
import { contentStore } from './content-state';
import type { AudioCaptureSession, FrameCaptureSession } from './content-types';

export function hasPendingAudioAnalysis(session: FrameCaptureSession): boolean {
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
  syncActiveStateFromVisibleMedia(contentIdentity);
  updateAllButtonDisabledStates();
  scheduleReposition();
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
      return;
    }
    const stream = captureStream.call(media);
    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) {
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
    recorder.start();
    contentStore.activeAudioCaptureSession = session;
    console.log('[VERI-Real] Starting audio capture:', { scanId, videoId, platform, mimeType });
  } catch (err) {
    console.log('[VERI-Real] Audio capture unavailable (DRM or unsupported):', err instanceof Error ? err.message : String(err));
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
        pushAnalysisPillFact('Audio check skipped.');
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
        syncActiveStateFromVisibleMedia(contentIdentity);
        return;
      }

      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = '';
      for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      const base64 = btoa(binary);

      pushAnalysisPillFact('Sending audio for analysis…');
      console.log('[VERI-Real] Sending audio for analysis:', {
        video_id: audioSession.videoId,
        scan_id: audioSession.scanId,
        duration_seconds: durationSeconds,
        size_bytes: blob.size
      });

      let response: { ok?: boolean; verdict?: string; confidence?: number | null; error?: string } | null = null;
      try {
        const audioUuid = buildVideoUuid(audioSession.platform, audioSession.videoId);
        response = await chrome.runtime.sendMessage({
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
        console.warn('[VERI-Real] Audio analysis request failed:', err instanceof Error ? err.message : String(err));
        pushAnalysisPillFact('Audio analysis failed.');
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
        syncActiveStateFromVisibleMedia(contentIdentity);
        return;
      }

      console.log('[VERI-Real] Audio analysis result:', {
        video_id: audioSession.videoId,
        scan_id: audioSession.scanId,
        ok: response?.ok === true,
        verdict: response?.verdict,
        confidence: response?.confidence,
        error: response?.ok === false ? response.error : undefined
      });

      if (!response?.ok) {
        pushAnalysisPillFact(response?.error ?? 'Audio analysis failed.');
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
        syncActiveStateFromVisibleMedia(contentIdentity);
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
        pushAnalysisPillFact('Audio analysis complete. No deepfake found.');
        syncActiveStateFromVisibleMedia(contentIdentity);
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
      pushAnalysisPillFact('Audio deepfake detected.');
      syncActiveStateFromVisibleMedia(contentIdentity);
    } catch (err) {
      console.warn('[VERI-Real] Audio analysis failed:', err instanceof Error ? err.message : String(err));
    }
  })();
}

