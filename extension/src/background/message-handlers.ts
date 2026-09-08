import type { UserCheckHistoryItem } from '../lib/backend-api';
import type {
  AudioAnalysisRequestMessage,
  CheckFirstLookupMessage,
  CheckHistoryPatchMessage,
  CheckStartServiceResponse,
  RuntimeMessage,
  VerifyMediaMessage,
  VerifyResult
} from '../shared/types';
import { AGENT_BATCH_TIMEOUT_MS, USE_BACKEND_ORCHESTRATOR } from '../shared/config';
import { PENDING_ACCOUNT_FOCUS_KEY } from '../shared/storage-keys';
import { checkFirstToVerifyResult } from '../shared/trust';
import { debugLog } from '../shared/debug';
import {
  AUDIO_QUOTA_EXHAUSTED_MESSAGE,
  postAudioThroughBackend,
  postCheckStart,
  fetchCheckFirst,
  clearSupabaseSession,
  storeSupabaseSession
} from './backend-client';
import { postAudioToAgent } from './agent-client';
import { handleVideoFramesBatch } from './check-first-sync';
import { setTabIconTrust, updateTabIcon } from './tab-icons';

export function broadcastCheckHistoryPatch(item: UserCheckHistoryItem): void {
  const message: CheckHistoryPatchMessage = {
    type: 'CHECK_HISTORY_PATCH',
    payload: { item, action: 'upsert' }
  };
  void browser.runtime.sendMessage(message).catch(() => {
    // Sidepanel may be closed; SSE fallback handles missed updates.
  });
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

async function handleAudioAnalysis(
  payload: AudioAnalysisRequestMessage['payload']
): Promise<{ verdict: 'deepfake' | 'authentic'; confidence: number | null }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), AGENT_BATCH_TIMEOUT_MS);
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
      return await postAudioThroughBackend(payload.video_id, form, controller.signal);
    }

    const form = new FormData();
    form.append('audio', audioBlob, 'audio.webm');
    form.append('request_id', `${payload.scan_id}:audio`);
    form.append('video_uuid', payload.video_uuid);
    form.append('mime_type', payload.mime_type);
    if (payload.duration_seconds != null) form.append('duration_seconds', String(payload.duration_seconds));
    return await postAudioToAgent(form, controller.signal);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Audio analysis request timed out.');
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

export function registerMessageHandlers(): void {
  browser.runtime.onMessage.addListener((message: RuntimeMessage, sender, sendResponse) => {
    debugLog('[ODIN] Service Worker received message:', message.type);

    if (message.type === 'VIDEO_METADATA') {
      void (async () => {
        try {
          debugLog('[ODIN] Metadata payload:', {
            timestamp: new Date().toISOString(),
            ...message.payload
          });
          sendResponse({ ok: true });
        } catch (err) {
          console.error('[ODIN] Metadata forwarding failed:', err);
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

    if (message.type === 'SIGN_OUT') {
      void (async () => {
        try {
          await clearSupabaseSession();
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

    if (message.type === 'OPEN_ACCOUNT_SETUP') {
      void (async () => {
        try {
          const tabId = sender.tab?.id;
          if (tabId !== undefined && browser.sidePanel) {
            await browser.sidePanel.open({ tabId });
          } else {
            // Firefox: sidebar_action instead of sidePanel.
            await (browser as { sidebarAction?: { open(): Promise<void> } }).sidebarAction?.open();
          }
          await browser.storage.local.set({ [PENDING_ACCOUNT_FOCUS_KEY]: true });
          await browser.action.setBadgeText({ text: '!' });
          await browser.action.setBadgeBackgroundColor({ color: '#07c7aa' });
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

    if (message.type === 'PING') {
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'CHECK_START') {
      void (async () => {
        try {
          const result = await postCheckStart(message.payload);
          if (result.ok && result.historyItem) {
            broadcastCheckHistoryPatch(result.historyItem);
          }
          sendResponse(result);
        } catch (err) {
          console.error('[ODIN] check/start failed:', err);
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
          console.error('[ODIN] check_first lookup failed:', err);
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
          if (USE_BACKEND_ORCHESTRATOR && result.historyItem) {
            broadcastCheckHistoryPatch(result.historyItem);
          }
          sendResponse(result);
        } catch (err) {
          console.error('[ODIN] Agent frame batch forwarding failed:', err);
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
          const errorMessage = err instanceof Error ? err.message : String(err);
          if (errorMessage === AUDIO_QUOTA_EXHAUSTED_MESSAGE) {
            // Expected, non-fatal condition (the shared Gemini daily circuit
            // breaker tripped, #89) -- not a bug, so log at info rather than
            // warn, and forward the clear message rather than a generic one.
            console.info('[ODIN] Audio analysis skipped:', errorMessage);
          } else {
            console.warn('[ODIN] Audio analysis failed:', err);
          }
          sendResponse({ ok: false, error: errorMessage });
        }
      })();
      return true;
    }

    if (message.type !== 'VERIFY_MEDIA') {
      return false;
    }

    void (async () => {
      try {
        const result = buildAgentOnlyVerifyResult(message.payload);
        debugLog('[ODIN] Verification result:', result);

        if (sender.tab?.id) {
          await updateTabIcon(sender.tab.id, result.trustLevel).catch(() => {});
        }

        sendResponse(result);
      } catch (err) {
        console.error('[ODIN] Service Worker Error:', err);

        const fallback: VerifyResult = {
          trustLevel: 'gray',
          label: 'Neutral (Unverified)',
          reason: err instanceof Error ? err.message : 'Backend connection failed',
          source: 'extension-fallback'
        };
        sendResponse(fallback);
      }
    })();

    return true;
  });
}
