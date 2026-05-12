type MediaElement = HTMLImageElement | HTMLVideoElement;

const STYLE_ID = 'veri-real-analysis-pill-style';
const PILL_ID = 'veri-real-analysis-pill-root';

const FILLER_PHRASES: readonly string[] = [
  'Analyzing…',
  'Thinking…',
  'Inspecting frames…',
  'Cross-checking signals…',
  'Tinkering with the model…',
  'Crunching visual cues…',
  'Reading pixel patterns…',
  'Running consistency checks…',
  'Building a verdict…',
  'Scanning for anomalies…',
  'Parsing motion cues…',
  'Almost there…',
  'Validating textures…',
  'Comparing temporal hints…',
  'Stabilizing confidence…'
];

const PRIMARY_INTERVAL_MS = 2800;
const FACT_MAX_CHARS = 120;
const FADE_MS = 200;

let pillRoot: HTMLDivElement | null = null;
let primaryEl: HTMLSpanElement | null = null;
let secondaryEl: HTMLDivElement | null = null;
let fillerTimer: ReturnType<typeof setInterval> | null = null;
let shuffledFillers: string[] = [];
let fillerIndex = 0;
let primaryFadeToken = 0;

function shuffle<T>(items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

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

    #${PILL_ID}.veri-real-analysis-pill--pulse {
      animation: veri-real-pill-pulse 2.6s ease-in-out infinite;
    }

    @keyframes veri-real-pill-pulse {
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

    .veri-real-analysis-pill__primary {
      font-size: 13px;
      font-weight: 650;
      letter-spacing: 0.01em;
      line-height: 1.25;
      text-align: center;
      color: #f1f5f9;
      transition: opacity ${FADE_MS}ms ease, transform ${FADE_MS}ms ease;
    }

    .veri-real-analysis-pill__primary.veri-real-analysis-pill__primary--dim {
      opacity: 0.35;
      transform: translateY(2px);
    }

    .veri-real-analysis-pill__secondary {
      font-size: 11px;
      font-weight: 500;
      line-height: 1.35;
      text-align: center;
      color: rgba(226, 232, 240, 0.88);
      max-width: 100%;
      transition: opacity ${FADE_MS}ms ease, transform ${FADE_MS}ms ease;
    }

    .veri-real-analysis-pill__secondary.veri-real-analysis-pill__secondary--dim {
      opacity: 0.45;
      transform: translateY(2px);
    }

    @media (prefers-reduced-motion: reduce) {
      #${PILL_ID}.veri-real-analysis-pill--pulse {
        animation: none;
      }

      .veri-real-analysis-pill__primary,
      .veri-real-analysis-pill__secondary {
        transition: opacity 0.12s ease;
      }

      .veri-real-analysis-pill__primary.veri-real-analysis-pill__primary--dim,
      .veri-real-analysis-pill__secondary.veri-real-analysis-pill__secondary--dim {
        transform: none;
      }
    }
  `;
  document.documentElement.appendChild(style);
}

function wirePillElements(root: HTMLDivElement): void {
  pillRoot = root;
  primaryEl = root.querySelector('.veri-real-analysis-pill__primary');
  secondaryEl = root.querySelector('.veri-real-analysis-pill__secondary');
}

export function ensureAnalysisPillInRoot(overlayRoot: HTMLElement): void {
  injectAnalysisPillStyles();

  let existing = overlayRoot.querySelector(`#${PILL_ID}`) as HTMLDivElement | null;
  if (!existing) {
    existing = document.createElement('div');
    existing.id = PILL_ID;
    existing.innerHTML = `
      <span class="veri-real-analysis-pill__primary" aria-hidden="true"></span>
      <div class="veri-real-analysis-pill__secondary" role="status" aria-live="polite"></div>
    `;
    overlayRoot.appendChild(existing);
  }

  wirePillElements(existing);
}

function stopFillerTimer(): void {
  if (fillerTimer !== null) {
    window.clearInterval(fillerTimer);
    fillerTimer = null;
  }
}

function truncateFact(text: string): string {
  const t = text.trim();
  if (t.length <= FACT_MAX_CHARS) {
    return t;
  }
  return `${t.slice(0, FACT_MAX_CHARS - 1)}…`;
}

function setPrimaryText(text: string): void {
  if (!primaryEl) {
    return;
  }

  const reduced = prefersReducedMotion();
  if (reduced) {
    primaryEl.textContent = text;
    return;
  }

  const token = ++primaryFadeToken;
  primaryEl.classList.add('veri-real-analysis-pill__primary--dim');

  window.setTimeout(() => {
    if (token !== primaryFadeToken || !primaryEl) {
      return;
    }
    primaryEl.textContent = text;
    primaryEl.classList.remove('veri-real-analysis-pill__primary--dim');
  }, FADE_MS);
}

function advancePrimaryFiller(): void {
  if (!primaryEl || !pillRoot || pillRoot.style.display === 'none') {
    return;
  }
  if (shuffledFillers.length === 0) {
    shuffledFillers = shuffle(FILLER_PHRASES);
  }
  const phrase = shuffledFillers[fillerIndex % shuffledFillers.length] ?? 'Analyzing…';
  fillerIndex += 1;
  setPrimaryText(phrase);
}

function startFillerTimer(): void {
  if (fillerTimer !== null) {
    return;
  }
  if (shuffledFillers.length === 0) {
    shuffledFillers = shuffle(FILLER_PHRASES);
  }
  advancePrimaryFiller();
  fillerTimer = window.setInterval(advancePrimaryFiller, PRIMARY_INTERVAL_MS);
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

  const w = pillRoot.offsetWidth;
  const half = w / 2;
  const minCenter = 8 + half;
  const maxCenter = window.innerWidth - 8 - half;
  const clampedCenter = Math.max(minCenter, Math.min(maxCenter, centerX));
  if (clampedCenter !== centerX) {
    pillRoot.style.left = `${clampedCenter}px`;
  }

  if (!prefersReducedMotion()) {
    pillRoot.classList.add('veri-real-analysis-pill--pulse');
  } else {
    pillRoot.classList.remove('veri-real-analysis-pill--pulse');
  }
}

export function resetAnalysisPillSession(): void {
  stopFillerTimer();
  shuffledFillers = shuffle(FILLER_PHRASES);
  fillerIndex = 0;
  primaryFadeToken++;
  if (primaryEl) {
    primaryEl.textContent = '';
    primaryEl.classList.remove('veri-real-analysis-pill__primary--dim');
  }
  if (secondaryEl) {
    secondaryEl.textContent = '';
    secondaryEl.classList.remove('veri-real-analysis-pill__secondary--dim');
  }
}

export function syncAnalysisStatusPill(options: {
  enabled: boolean;
  checking: boolean;
  media: MediaElement | null;
}): void {
  const { enabled, checking, media } = options;

  if (!enabled || !checking || !media || !media.isConnected) {
    stopFillerTimer();
    if (pillRoot) {
      pillRoot.classList.remove('veri-real-analysis-pill--pulse');
      pillRoot.style.display = 'none';
    }
    return;
  }

  const overlay = document.getElementById('veri-real-overlay-root') as HTMLElement | null;
  if (!overlay) {
    return;
  }

  ensureAnalysisPillInRoot(overlay);
  positionPill(media);
  startFillerTimer();
}

export function pushAnalysisPillFact(text: string): void {
  const overlay = document.getElementById('veri-real-overlay-root') as HTMLElement | null;
  if (overlay) {
    ensureAnalysisPillInRoot(overlay);
  }

  if (!secondaryEl) {
    return;
  }

  const next = truncateFact(text);
  if (secondaryEl.textContent === next) {
    return;
  }

  if (prefersReducedMotion()) {
    secondaryEl.textContent = next;
    return;
  }

  secondaryEl.classList.add('veri-real-analysis-pill__secondary--dim');
  window.setTimeout(() => {
    if (!secondaryEl) {
      return;
    }
    secondaryEl.textContent = next;
    secondaryEl.classList.remove('veri-real-analysis-pill__secondary--dim');
  }, FADE_MS);
}

export function disposeAnalysisPill(): void {
  stopFillerTimer();
  primaryFadeToken++;
  pillRoot?.remove();
  pillRoot = null;
  primaryEl = null;
  secondaryEl = null;
  shuffledFillers = [];
  fillerIndex = 0;
}

export function formatConfidenceSnippet(confidence: number | undefined): string | null {
  if (typeof confidence !== 'number' || Number.isNaN(confidence)) {
    return null;
  }
  const normalized = confidence > 1 ? confidence : confidence * 100;
  const bounded = Math.max(0, Math.min(100, normalized));
  return `${bounded.toFixed(0)}% conf.`;
}

export function formatAgentBatchPillFact(agent: {
  batch_index: number;
  batch_verdict: string;
  confidence?: number;
}): string {
  const n = agent.batch_index;
  const conf = formatConfidenceSnippet(agent.confidence);
  const suffix = conf ? ` · ${conf}` : '';

  if (agent.batch_verdict === 'authentic') {
    return `Batch ${n}: segment looks natural${suffix}`;
  }
  if (agent.batch_verdict === 'deepfake') {
    return `Batch ${n}: deepfake signals detected${suffix}`;
  }
  return `Batch ${n} complete (${agent.batch_verdict})${suffix}`;
}
