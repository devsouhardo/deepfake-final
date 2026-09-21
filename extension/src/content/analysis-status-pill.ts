import { contentStore } from './content-state';
import { getActiveAdapter } from './platforms';

type MediaElement = HTMLImageElement | HTMLVideoElement;

const STYLE_ID = 'odin-analysis-pill-style';
const PILL_ID = 'odin-analysis-pill-root';

const FACT_MAX_CHARS = 120;
const FADE_MS = 200;

let pillRoot: HTMLDivElement | null = null;
let primaryEl: HTMLSpanElement | null = null;
let secondaryEl: HTMLDivElement | null = null;
let primaryFadeToken = 0;
let cachedPillWidth = 0;
let lastSecondaryText = '';
let lastSecondaryPoolKey = '';
let cachedSecondaryBucket = '';
let cachedSecondaryLine = '';
let persistentMessage: string | null = null;

const shyConfidenceLines = (pct: string): readonly string[] => [
  `I think ${pct}%?`,
  `um… maybe ${pct}%`,
  `like ${pct}% sure I guess`,
  `…${pct}%? if that helps`
] as const;

function shuffleLines<T>(items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

const variationBags = new Map<string, string[]>();
const variationCursor = new Map<string, number>();
const variationLast = new Map<string, string>();

function resetVariationState(): void {
  variationBags.clear();
  variationCursor.clear();
  variationLast.clear();
  lastSecondaryPoolKey = '';
  cachedSecondaryBucket = '';
  cachedSecondaryLine = '';
}

function pickLine(poolKey: string, pool: readonly string[]): string {
  if (pool.length === 0) {
    return '';
  }
  if (pool.length === 1) {
    return pool[0];
  }

  let bag = variationBags.get(poolKey);
  let cursor = variationCursor.get(poolKey) ?? 0;
  if (!bag || cursor >= bag.length) {
    bag = shuffleLines(pool);
    variationBags.set(poolKey, bag);
    cursor = 0;
    variationCursor.set(poolKey, 0);
  }

  const last = variationLast.get(poolKey);
  let picked = bag[cursor];
  let guard = 0;
  while (picked === last && guard < bag.length) {
    cursor = (cursor + 1) % bag.length;
    picked = bag[cursor];
    guard++;
  }

  variationCursor.set(poolKey, (cursor + 1) % bag.length);
  variationLast.set(poolKey, picked);
  return picked;
}

function pickSecondary(poolKey: string, pool: readonly string[]): string {
  if (poolKey === lastSecondaryPoolKey && lastSecondaryText) {
    return lastSecondaryText;
  }
  lastSecondaryPoolKey = poolKey;
  const line = pickLine(poolKey, pool);
  lastSecondaryText = line;
  return line;
}

const ON_THE_CASE = [
  "um… ok I can look if you want",
  "oh gosh here we go…",
  "eep — ok I'll try",
  "I-I'll watch it… quietly",
  "ok ok don't make it scary please"
] as const;

const QUEUED = [
  "wait wait — getting ready…",
  "hold on I'm not ready yet",
  "ok ok one second… deep breath",
  "um… lining up to peek",
  "give me a sec I'm nervous"
] as const;

const REMEMBERED = [
  "oh! I already saw this one… phew",
  "wait I checked this before — same result I promise",
  "um I remember this… saved me a scare",
  "oh thank goodness I don't have to watch again",
  "I already hid behind the couch for this one"
] as const;

const BUFFERING = [
  "hang on… loading it slowly",
  "um… getting the pictures ready",
  "one sec… I'm psyching myself up",
  "ok ok almost ready to look",
  "wait I need a moment first"
] as const;

const SAMPLING = [
  "watching… please be normal",
  "ok I'm looking… don't jump-scare me",
  "still watching… so far so ok?",
  "um… eyes on the whole thing",
  "I'm here… quietly… watching"
] as const;

const SAMPLING_MID = [
  "still going… nothing jumped out yet",
  "ok still watching… I'm ok",
  "um we're pretty far in now",
  "still here… please stay normal",
  "deep breath… still looking"
] as const;

const SAMPLING_TICK = [
  "yep still watching…",
  "mmhm still here…",
  "ok still looking…",
  "um… still going…",
  "…still watching quietly"
] as const;

const WATCHING_PLATFORM = (platform: string): readonly string[] => [
  `um… a ${platform} video. I'll be quiet`,
  `oh it's ${platform}… ok I'll peek`,
  `eep — ${platform}. hope it's not scary`,
  `ok ${platform}… please be nice`,
  `a ${platform} video… I'll watch from here`
] as const;

const SENDING_BATCH_FIRST = [
  "ok first piece… wish me luck",
  "um sending the first bit… I'm scared",
  "here goes piece one… eep",
  "ok… first look. please be fine",
  "I-I'll start with a small peek"
] as const;

const SENDING_BATCH_LATER = (batch: number): readonly string[] => [
  `ok piece ${batch}… please don't be weird`,
  `um sending piece ${batch}… nervous`,
  `eep — piece ${batch} is next`,
  `piece ${batch}… deep breath ok`,
  `ok ok piece ${batch}… don't scare me`
] as const;

const DEEPFAKE_STOP = [
  "AH— that's fake I'm hiding",
  "nope nope nope that's fake",
  "I knew it— fake!! I'm scared",
  "eep that's not real I'm out",
  "oh no oh no it's fake…"
] as const;

const BATCH_FAILED = [
  "that part couldn't be checked",
  "um… that batch didn't finish",
  "ODIN missed that piece",
  "that bit failed to come through",
  "I couldn't read that part"
] as const;

const BATCH_FALLBACK = [
  "ok I think I got that part",
  "um… read on that bit I guess",
  "ok… something about that piece",
  "I… I have a feeling about that part",
  "that piece said… something"
] as const;

const AUDIO_CAPTURING = [
  "shh… listening…",
  "um… ears out…",
  "ok I'll listen quietly",
  "…hearing things now…",
  "eep — sound check…"
] as const;

const AUDIO_SENDING = [
  "ok now I have to hear it too…",
  "um… judging the audio now…",
  "sound's next… please be normal",
  "ok ears… don't hear anything scary",
  "I-I'll listen to the audio too"
] as const;

const AUDIO_SKIPPED = [
  "no audio? oh… ok phew",
  "um nothing to hear — that's fine",
  "no sound? less to scare me I guess",
  "ok skipped audio… relief",
  "silent? I'll take it"
] as const;

const AUDIO_FAILED = [
  "my ears got scared and quit",
  "um the audio part broke…",
  "eep couldn't hear that properly",
  "sorry ears gave up on that",
  "ok audio failed… I'm ok though"
] as const;

const AUDIO_CLEAN = [
  "audio sounded ok… I think?",
  "oh… sound seems fine. phew",
  "um nothing scary in the audio",
  "ears say it's normal… relief",
  "ok audio didn't spook me"
] as const;

const AUDIO_DEEPFAKE = [
  "WAIT the voice is scary— fake??",
  "eep the audio is fake that's worse",
  "oh no the voice isn't real…",
  "AH— fake voice I'm hiding",
  "the sound scared me it's fake"
] as const;

const GATE_SIGN_IN = [
  "um… sign in first? side panel",
  "eep I need you logged in — side panel",
  "oh… sign in please? I'm shy alone",
  "wait sign in first — side panel",
  "I can't check alone… sign in?"
] as const;

const GATE_CARD = [
  "um need a card on file… side panel",
  "oh… card required sorry — side panel",
  "eep setup first — side panel",
  "wait I need billing set up — side panel",
  "sorry card on file first — side panel"
] as const;

const GATE_SETUP = [
  "um finish setup first — side panel",
  "oh… side panel setup please",
  "eep I need help setting up — side panel",
  "wait not ready yet — side panel",
  "ok setup first in the side panel"
] as const;

const BATCH_AUTHENTIC = (n: number, suffix: string): readonly string[] => [
  `oh… piece ${n} seemed ok${suffix}`,
  `piece ${n} looked fine I think${suffix}`,
  `um piece ${n} didn't scare me${suffix}`,
  `phew piece ${n} was normal${suffix}`,
  `ok ok piece ${n} seems real${suffix}`
] as const;

const BATCH_DEEPFAKE = (n: number, suffix: string): readonly string[] => [
  `AH— piece ${n} scared me${suffix}`,
  `eep piece ${n} feels wrong${suffix}`,
  `I don't like piece ${n}…${suffix}`,
  `oh no piece ${n} is sus${suffix}`,
  `piece ${n} made me hide${suffix}`
] as const;

const BATCH_WEIRD = (n: number, suffix: string): readonly string[] => [
  `um piece ${n} was weird${suffix}`,
  `piece ${n}… I don't know?${suffix}`,
  `ok piece ${n} confused me${suffix}`,
  `eep piece ${n} felt odd${suffix}`,
  `piece ${n}… huh${suffix}`
] as const;

const SECONDARY_DEEP = [
  "ok I've seen a lot… still scared though",
  "we're so far in… please end ok",
  "um… that's a long video…",
  "still watching… my hands are shaking",
  "so much video… still no jumpscares?"
] as const;

const SECONDARY_MID = [
  "still watching… so far ok I guess",
  "um… getting through it",
  "ok still here… quietly",
  "not scared yet… I think",
  "still peeking… please be nice"
] as const;

const SECONDARY_CHUNK = (batch: number): readonly string[] => [
  `on piece ${batch}… hang on`,
  `piece ${batch}… deep breath`,
  `um chunk ${batch}… I'm ok`,
  `ok piece ${batch}… don't spook me`,
  `still going… piece ${batch}`
] as const;

const SECONDARY_WARMUP = [
  "just starting… eep",
  "ok… warming up to look",
  "um… first little peek",
  "here goes… be brave Odin",
  "ok ok… beginning now"
] as const;

const SECONDARY_AUDIO = [
  "shh… listening hard",
  "ears out… mouth shut",
  "um… sound check time",
  "ok… hearing things now",
  "…listening nervously"
] as const;

const SECONDARY_PLATFORM = (platform: string): readonly string[] => [
  `hiding on ${platform}`,
  `um… lurking on ${platform}`,
  `quietly on ${platform}`,
  `peeking at ${platform}`,
  `on ${platform}… don't notice me`
] as const;

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export function injectAnalysisPillStyles(): void {
  if (document.getElementById(STYLE_ID)) {
    return;
  }

  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    #${PILL_ID} {
      position: fixed;
      z-index: 2147483647;
      display: none;
      flex-direction: column;
      align-items: center;
      gap: 4px;
      max-width: min(420px, calc(100vw - 24px));
      padding: 10px 18px 11px;
      border-radius: 9999px;
      font-family: "Avenir Next", "Segoe UI", system-ui, -apple-system, sans-serif;
      color: #f8fafc;
      background: rgba(15, 23, 42, 0.82);
      border: 1px solid rgba(255, 255, 255, 0.1);
      box-shadow:
        0 4px 24px rgba(2, 6, 23, 0.45),
        0 0 0 1px rgba(255, 255, 255, 0.04) inset;
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      pointer-events: none;
      transform: translate(-50%, 0);
      top: 0;
      left: 0;
      will-change: transform, opacity;
    }

    @supports not ((-webkit-backdrop-filter: blur(1px)) or (backdrop-filter: blur(1px))) {
      #${PILL_ID} {
        background: rgba(15, 23, 42, 0.95);
      }
    }

    #${PILL_ID}.odin-analysis-pill--pulse {
      animation: odin-pill-pulse 2.6s ease-in-out infinite;
    }

    @keyframes odin-pill-pulse {
      0%, 100% {
        box-shadow:
          0 4px 24px rgba(2, 6, 23, 0.45),
          0 0 0 1px rgba(255, 255, 255, 0.04) inset;
        opacity: 0.96;
      }
      50% {
        box-shadow:
          0 6px 28px rgba(234, 141, 40, 0.12),
          0 0 0 1px rgba(255, 255, 255, 0.08) inset;
        opacity: 1;
      }
    }

    .odin-analysis-pill__primary {
      font-size: 13px;
      font-weight: 650;
      letter-spacing: 0.01em;
      line-height: 1.25;
      text-align: center;
      color: #f1f5f9;
      transition: opacity ${FADE_MS}ms ease, transform ${FADE_MS}ms ease;
    }

    .odin-analysis-pill__primary.odin-analysis-pill__primary--dim {
      opacity: 0.35;
      transform: translateY(2px);
    }

    .odin-analysis-pill__secondary {
      font-size: 11px;
      font-weight: 500;
      line-height: 1.35;
      text-align: center;
      color: rgba(226, 232, 240, 0.88);
      max-width: 100%;
      transition: opacity ${FADE_MS}ms ease, transform ${FADE_MS}ms ease;
    }

    .odin-analysis-pill__secondary:empty {
      display: none;
    }

    .odin-analysis-pill__secondary.odin-analysis-pill__secondary--dim {
      opacity: 0.45;
      transform: translateY(2px);
    }

    @media (prefers-reduced-motion: reduce) {
      #${PILL_ID}.odin-analysis-pill--pulse {
        animation: none;
      }

      .odin-analysis-pill__primary,
      .odin-analysis-pill__secondary {
        transition: opacity 0.12s ease;
      }

      .odin-analysis-pill__primary.odin-analysis-pill__primary--dim,
      .odin-analysis-pill__secondary.odin-analysis-pill__secondary--dim {
        transform: none;
      }
    }
  `;
  document.documentElement.appendChild(style);
}

function wirePillElements(root: HTMLDivElement): void {
  pillRoot = root;
  primaryEl = root.querySelector('.odin-analysis-pill__primary');
  secondaryEl = root.querySelector('.odin-analysis-pill__secondary');
}

export function ensureAnalysisPillInRoot(overlayRoot: HTMLElement): void {
  injectAnalysisPillStyles();

  let existing = overlayRoot.querySelector(`#${PILL_ID}`) as HTMLDivElement | null;
  if (!existing) {
    existing = document.createElement('div');
    existing.id = PILL_ID;
    const primary = document.createElement('span');
    primary.className = 'odin-analysis-pill__primary';
    primary.setAttribute('role', 'status');
    primary.setAttribute('aria-live', 'polite');

    const secondary = document.createElement('div');
    secondary.className = 'odin-analysis-pill__secondary';
    secondary.setAttribute('aria-hidden', 'true');

    existing.replaceChildren(primary, secondary);
    overlayRoot.appendChild(existing);
  }

  wirePillElements(existing);
}

function truncateFact(text: string): string {
  const t = text.trim();
  if (t.length <= FACT_MAX_CHARS) {
    return t;
  }
  return `${t.slice(0, FACT_MAX_CHARS - 1)}…`;
}

function remeasurePillWidth(): void {
  if (!pillRoot) {
    return;
  }
  cachedPillWidth = pillRoot.offsetWidth;
}

function setPrimaryText(text: string): void {
  if (!primaryEl) {
    return;
  }

  if (primaryEl.textContent === text) {
    return;
  }

  const isInitial = !primaryEl.textContent?.trim();
  const reduced = prefersReducedMotion();
  if (reduced || isInitial) {
    primaryEl.textContent = text;
    primaryEl.classList.remove('odin-analysis-pill__primary--dim');
    remeasurePillWidth();
    return;
  }

  const token = ++primaryFadeToken;
  primaryEl.classList.add('odin-analysis-pill__primary--dim');

  window.setTimeout(() => {
    if (token !== primaryFadeToken || !primaryEl) {
      return;
    }
    primaryEl.textContent = text;
    primaryEl.classList.remove('odin-analysis-pill__primary--dim');
    remeasurePillWidth();
  }, FADE_MS);
}

function setSecondaryText(text: string): void {
  if (!secondaryEl || secondaryEl.textContent === text) {
    return;
  }

  secondaryEl.textContent = text;
  lastSecondaryText = text;
  remeasurePillWidth();
}

function deriveDefaultStatus(): string {
  const session = contentStore.activeFrameCaptureSession;
  if (session) {
    if (!session.sendAuthorized) {
      return odinPillBuffering();
    }
    if (session.sequence > 0) {
      return odinPillSamplingFrame(session.sequence);
    }
    return odinPillSampling();
  }

  const audio = contentStore.activeAudioCaptureSession;
  if (audio && !audio.stopped) {
    return audio.analysisStarted ? odinPillAudioSending() : odinPillAudioCapturing();
  }

  const adapter = getActiveAdapter();
  if (adapter) {
    return odinPillWatchingPlatform(adapter.displayName);
  }

  return odinPillOnTheCase();
}

function secondaryMetricsBucket(): string {
  const session = contentStore.activeFrameCaptureSession;
  if (session) {
    if (session.capturedCount > 40) {
      return 'deep';
    }
    if (session.capturedCount > 10) {
      return 'mid';
    }
    if (session.batchIndex > 0) {
      return `chunk-${session.batchIndex}`;
    }
    if (session.capturedCount > 0) {
      return 'warmup';
    }
    return '';
  }

  const audio = contentStore.activeAudioCaptureSession;
  if (audio && !audio.stopped) {
    return 'audio';
  }

  const adapter = getActiveAdapter();
  if (adapter) {
    return `platform-${adapter.key}`;
  }

  return '';
}

function deriveSessionMetrics(): string {
  const bucket = secondaryMetricsBucket();
  if (!bucket) {
    cachedSecondaryBucket = '';
    cachedSecondaryLine = '';
    return '';
  }

  if (bucket === cachedSecondaryBucket && cachedSecondaryLine) {
    return cachedSecondaryLine;
  }

  cachedSecondaryBucket = bucket;

  const session = contentStore.activeFrameCaptureSession;
  if (session) {
    if (bucket === 'deep') {
      cachedSecondaryLine = pickSecondary('sec-deep', SECONDARY_DEEP);
    } else if (bucket === 'mid') {
      cachedSecondaryLine = pickSecondary('sec-mid', SECONDARY_MID);
    } else if (bucket.startsWith('chunk-')) {
      cachedSecondaryLine = pickSecondary(bucket, SECONDARY_CHUNK(session.batchIndex));
    } else {
      cachedSecondaryLine = pickSecondary('sec-warmup', SECONDARY_WARMUP);
    }
    return cachedSecondaryLine;
  }

  const audio = contentStore.activeAudioCaptureSession;
  if (audio && !audio.stopped) {
    cachedSecondaryLine = pickSecondary('sec-audio', SECONDARY_AUDIO);
    return cachedSecondaryLine;
  }

  const adapter = getActiveAdapter();
  if (adapter) {
    cachedSecondaryLine = pickSecondary(`sec-platform-${adapter.key}`, SECONDARY_PLATFORM(adapter.displayName));
    return cachedSecondaryLine;
  }

  return '';
}

function syncPillSecondaryFromSystem(): void {
  setSecondaryText(deriveSessionMetrics());
}

function positionPill(media: MediaElement): void {
  if (!pillRoot || !media.isConnected) {
    return;
  }

  const rect = media.getBoundingClientRect();
  const centerX = rect.left + rect.width / 2;
  const margin = 14;
  const anchorY = Math.max(margin, rect.top + margin);

  pillRoot.style.display = 'flex';
  pillRoot.style.top = `${anchorY}px`;
  pillRoot.style.left = `${centerX}px`;

  const w = cachedPillWidth > 0 ? cachedPillWidth : pillRoot.offsetWidth;
  if (w > 0) {
    cachedPillWidth = w;
  }
  const half = w / 2;
  const minCenter = 8 + half;
  const maxCenter = window.innerWidth - 8 - half;
  const clampedCenter = Math.max(minCenter, Math.min(maxCenter, centerX));
  if (clampedCenter !== centerX) {
    pillRoot.style.left = `${clampedCenter}px`;
  }

  if (!prefersReducedMotion()) {
    pillRoot.classList.add('odin-analysis-pill--pulse');
  } else {
    pillRoot.classList.remove('odin-analysis-pill--pulse');
  }
}

export function resetAnalysisPillSession(): void {
  primaryFadeToken++;
  cachedPillWidth = 0;
  lastSecondaryText = '';
  resetVariationState();
  if (persistentMessage) {
    setPrimaryText(persistentMessage);
    setSecondaryText('');
    return;
  }
  if (primaryEl) {
    primaryEl.textContent = '';
    primaryEl.classList.remove('odin-analysis-pill__primary--dim');
  }
  if (secondaryEl) {
    secondaryEl.textContent = '';
    secondaryEl.classList.remove('odin-analysis-pill__secondary--dim');
  }
}

export function repositionAnalysisStatusPill(media: MediaElement | null): void {
  if (!pillRoot || pillRoot.style.display === 'none' || !media?.isConnected) {
    return;
  }
  positionPill(media);
}

export function syncAnalysisStatusPill(options: {
  enabled: boolean;
  checking: boolean;
  media: MediaElement | null;
}): void {
  const { enabled, checking, media } = options;

  if (enabled && persistentMessage) {
    const overlay = document.getElementById('odin-overlay-root') as HTMLElement | null;
    if (overlay) {
      ensureAnalysisPillInRoot(overlay);
      setPrimaryText(persistentMessage);
      setSecondaryText('');
      if (pillRoot) {
        pillRoot.classList.remove('odin-analysis-pill--pulse');
        pillRoot.style.display = 'flex';
        if (media) {
          positionPill(media);
        }
      }
    }
    return;
  }

  if (!enabled || !checking || !media || !media.isConnected) {
    if (pillRoot) {
      pillRoot.classList.remove('odin-analysis-pill--pulse');
      pillRoot.style.display = 'none';
    }
    return;
  }

  const overlay = document.getElementById('odin-overlay-root') as HTMLElement | null;
  if (!overlay) {
    return;
  }

  ensureAnalysisPillInRoot(overlay);
  if (!primaryEl?.textContent?.trim()) {
    setPrimaryText(deriveDefaultStatus());
  }
  syncPillSecondaryFromSystem();
  positionPill(media);
}

export function pushAnalysisPillFact(text: string): void {
  if (persistentMessage) {
    return;
  }

  const overlay = document.getElementById('odin-overlay-root') as HTMLElement | null;
  if (overlay) {
    ensureAnalysisPillInRoot(overlay);
  }

  if (!primaryEl) {
    return;
  }

  const next = truncateFact(text);
  setPrimaryText(next);
  syncPillSecondaryFromSystem();
}


export function showAnalysisPillMessage(message: string, media: MediaElement | null = null): void {
  persistentMessage = message;
  const overlay = document.getElementById('odin-overlay-root') as HTMLElement | null;
  if (!overlay) {
    return;
  }
  ensureAnalysisPillInRoot(overlay);
  setPrimaryText(message);
  setSecondaryText('');
  if (pillRoot) {
    pillRoot.classList.remove('odin-analysis-pill--pulse');
    pillRoot.style.display = 'flex';
    if (media) {
      positionPill(media);
    }
  }
}

export function disposeAnalysisPill(): void {
  primaryFadeToken++;
  cachedPillWidth = 0;
  lastSecondaryText = '';
  resetVariationState();
  persistentMessage = null;
  pillRoot?.remove();
  pillRoot = null;
  primaryEl = null;
  secondaryEl = null;
}

export function formatConfidenceSnippet(confidence: number | undefined): string | null {
  if (typeof confidence !== 'number' || Number.isNaN(confidence)) {
    return null;
  }
  const normalized = confidence > 1 ? confidence : confidence * 100;
  const bounded = Math.max(0, Math.min(100, normalized));
  return pickLine('conf', shyConfidenceLines(bounded.toFixed(0)));
}

export function odinPillOnTheCase(): string {
  return pickLine('on-case', ON_THE_CASE);
}

export function odinPillQueued(): string {
  return pickLine('queued', QUEUED);
}

export function odinPillRemembered(): string {
  return pickLine('remembered', REMEMBERED);
}

export function odinPillBuffering(): string {
  return pickLine('buffering', BUFFERING);
}

export function odinPillSampling(): string {
  return pickLine('sampling', SAMPLING);
}

export function odinPillSamplingFrame(frame: number): string {
  if (frame % 20 === 0) {
    return pickLine('sampling-mid', SAMPLING_MID);
  }
  return pickLine('sampling-tick', SAMPLING_TICK);
}

export function odinPillWatchingPlatform(platformName: string): string {
  return pickLine(`platform-${platformName}`, WATCHING_PLATFORM(platformName));
}

export function odinPillSendingBatch(batch: number, _frames: number, totalBatches = batch): string {
  const progress = `batch ${batch} of ${Math.max(batch, totalBatches)}`;
  if (batch === 1) {
    return `${pickLine('send-first', SENDING_BATCH_FIRST)} · ${progress}`;
  }
  return `${pickLine(`send-${batch}`, SENDING_BATCH_LATER(batch))} · ${progress}`;
}

export function odinPillDeepfakeStop(): string {
  return pickLine('deepfake-stop', DEEPFAKE_STOP);
}

export function odinPillBatchFailed(_error?: string): string {
  return pickLine('batch-fail', BATCH_FAILED);
}

export function odinPillBatchFallback(): string {
  return pickLine('batch-fallback', BATCH_FALLBACK);
}

export function odinPillAudioCapturing(): string {
  return pickLine('audio-cap', AUDIO_CAPTURING);
}

export function odinPillAudioSending(): string {
  return pickLine('audio-send', AUDIO_SENDING);
}

export function odinPillAudioSkipped(): string {
  return pickLine('audio-skip', AUDIO_SKIPPED);
}

export function odinPillAudioFailed(_error?: string): string {
  return pickLine('audio-fail', AUDIO_FAILED);
}

export function odinPillAudioClean(): string {
  return pickLine('audio-clean', AUDIO_CLEAN);
}

export function odinPillAudioDeepfake(): string {
  return pickLine('audio-fake', AUDIO_DEEPFAKE);
}

export function odinPillGate(code: string, backendMessage?: string): string {
  switch (code) {
    case 'unauthorized':
      return pickLine('gate-signin', GATE_SIGN_IN);
    case 'card_required':
      return pickLine('gate-card', GATE_CARD);
    case 'phone_required':
    case 'account_blocked':
    case 'onboarding_incomplete':
    case 'payment_required':
    case 'trial_expired':
    case 'daily_limit':
    default:
      return backendMessage ?? pickLine('gate-setup', GATE_SETUP);
  }
}

export function formatAgentBatchPillFact(agent: {
  batch_index: number;
  batch_verdict: string;
  confidence?: number;
}, totalBatches = agent.batch_index): string {
  const conf = formatConfidenceSnippet(agent.confidence);
  const progress = `batch ${agent.batch_index} of ${Math.max(agent.batch_index, totalBatches)}`;
  const suffix = [conf, progress].filter(Boolean).join(' · ');
  const factSuffix = suffix ? ` · ${suffix}` : '';

  if (agent.batch_verdict === 'authentic') {
    return pickLine(`batch-ok-${agent.batch_index}`, BATCH_AUTHENTIC(agent.batch_index, factSuffix));
  }
  if (agent.batch_verdict === 'deepfake') {
    return pickLine(`batch-bad-${agent.batch_index}`, BATCH_DEEPFAKE(agent.batch_index, factSuffix));
  }
  return pickLine(`batch-weird-${agent.batch_index}`, BATCH_WEIRD(agent.batch_index, factSuffix));
}
