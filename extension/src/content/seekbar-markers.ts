import type { FrameMarker, FrameMarkerKind } from '../shared/types';
import { debugLog } from '../shared/debug';
import { getActiveAdapter } from './platforms';
import { resolveSeekbarVideoId } from './page-detection';

function seekbarSupported(): boolean {
  const key = getActiveAdapter()?.key;
  return key === 'youtube' || key === 'twitter' || key === 'tiktok';
}

const OVERLAY_ID = 'odin-seekbar-overlay';
const STYLE_ID = 'odin-seekbar-style-v2';

/** Merge markers into one bar when gaps are at most this (seconds); ties ~1 Hz runs and 4 fps bursts into continuous segments. */
const MAX_MERGE_GAP_SECONDS = 1.85;

const markersByVideoId = new Map<string, FrameMarker[]>();
const rangesByVideoId = new Map<string, SeekbarSegment[]>();
const durationByVideoId = new Map<string, number>();

/** Per-video, per-scan in-flight frame batches (sent to agent, reply not yet applied). */
const processingBatchesByVideoId = new Map<
  string,
  Map<string, Map<number, { start_seconds: number; end_seconds: number }>>
>();

let lastOverlayVideoId: string | null = null;
let lastOverlayExtensionEnabled = false;
let seekbarHintElement: HTMLVideoElement | null = null;

export function setSeekbarHintElement(el: HTMLVideoElement | null): void {
  seekbarHintElement = el;
}

type SeekbarSegment = {
  kind: FrameMarkerKind;
  start_seconds: number;
  end_seconds: number;
};

function clusterIntoRuns(sortedSameKind: FrameMarker[], maxGapSeconds: number): SeekbarSegment[] {
  if (sortedSameKind.length === 0) {
    return [];
  }

  const kind = sortedSameKind[0].kind;
  const out: SeekbarSegment[] = [];
  let segStart = sortedSameKind[0].timestamp_seconds;
  let segEnd = sortedSameKind[0].timestamp_seconds;

  for (let i = 1; i < sortedSameKind.length; i++) {
    const t = sortedSameKind[i].timestamp_seconds;
    if (t - segEnd <= maxGapSeconds) {
      segEnd = t;
    } else {
      out.push({ kind, start_seconds: segStart, end_seconds: segEnd });
      segStart = t;
      segEnd = t;
    }
  }
  out.push({ kind, start_seconds: segStart, end_seconds: segEnd });
  return out;
}

function buildMergedSegments(videoId: string, markers: FrameMarker[]): SeekbarSegment[] {
  const authentic = markers.filter((m) => m.kind === 'authentic').sort((a, b) => a.timestamp_seconds - b.timestamp_seconds);
  const deepfake = markers.filter((m) => m.kind === 'deepfake').sort((a, b) => a.timestamp_seconds - b.timestamp_seconds);

  const segments: SeekbarSegment[] = [
    ...clusterIntoRuns(authentic, MAX_MERGE_GAP_SECONDS),
    ...clusterIntoRuns(deepfake, MAX_MERGE_GAP_SECONDS),
    ...(rangesByVideoId.get(videoId) ?? [])
  ];

  segments.sort((a, b) => a.start_seconds - b.start_seconds || a.end_seconds - b.end_seconds);
  return segments;
}

function layoutSegmentBar(
  seg: Pick<SeekbarSegment, 'start_seconds' | 'end_seconds'>,
  duration: number,
  parentWidth: number
): { leftPct: number; widthPct: number } {
  const minWidthPct = Math.max(0.5, (8 / Math.max(parentWidth, 1)) * 100);
  const start = Math.max(0, Math.min(duration, seg.start_seconds));
  const end = Math.max(start, Math.min(duration, seg.end_seconds));
  const spanPct = ((end - start) / duration) * 100;

  if (spanPct < minWidthPct) {
    const midPct = ((start + end) / 2 / duration) * 100;
    let leftPct = midPct - minWidthPct / 2;
    leftPct = Math.max(0, Math.min(leftPct, 100 - minWidthPct));
    return { leftPct, widthPct: minWidthPct };
  }

  const leftPct = (start / duration) * 100;
  return {
    leftPct: Math.max(0, Math.min(leftPct, 100)),
    widthPct: Math.min(spanPct, 100 - Math.max(0, leftPct))
  };
}

function injectSeekbarStyles(): void {
  if (document.getElementById(STYLE_ID)) {
    return;
  }

  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    #odin-seekbar-overlay {
      overflow: visible;
      padding: 0;
      margin: 0;
      position: absolute;
      left: 0;
      top: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
      transform: none;
      z-index: 2147483640;
      isolation: isolate;
      transition: transform 0.1s cubic-bezier(0, 0, 0.2, 1);
      list-style: none;
      box-sizing: border-box;
    }

    #odin-seekbar-overlay[data-layout="tiktok-feed"] {
      top: auto;
      bottom: 0;
      height: 14px;
    }

    .ytp-progress-bar #odin-seekbar-overlay,
    .ytp-progress-list #odin-seekbar-overlay,
    .ytChapteredProgressBarHost #odin-seekbar-overlay,
    .ytProgressBarLineHost #odin-seekbar-overlay,
    .YtChapteredProgressBarHost #odin-seekbar-overlay,
    .YtProgressBarLineHost #odin-seekbar-overlay {
      transform: scaleY(0.92) translateY(-18%) translateY(1.5px);
    }

    .YtPlayerProgressBarProgressBar #odin-seekbar-overlay {
      transform: none;
    }

    .ytp-big-mode #odin-seekbar-overlay {
      transform: scaleY(0.88) translateY(-18%) translateY(1.5px);
    }

    .progress-bar-line > #odin-seekbar-overlay {
      height: 3px;
    }

    .ytp-progress-bar:hover #odin-seekbar-overlay,
    .ytp-progress-bar-container:hover #odin-seekbar-overlay {
      transform: scaleY(1) translateY(0);
    }

    .odin-seekbar-segment--deepfake-full {
      background: linear-gradient(180deg, #d81b60 0%, #c2185b 55%, #ad1457 100%);
      opacity: 0.85;
      z-index: 1;
      border: none;
      border-radius: 0;
    }

    .odin-seekbar-segment {
      position: absolute;
      top: 50%;
      height: 15px;
      min-height: 15px;
      border-radius: 4px;
      transform: translateY(-50%);
      pointer-events: none;
      box-sizing: border-box;
      border: 1px solid rgba(255, 255, 255, 0.25);
    }

    #odin-seekbar-overlay[data-layout="tiktok-feed"] .odin-seekbar-segment {
      top: auto;
      bottom: 0;
      height: 6px;
      min-height: 6px;
      border-radius: 0;
      transform: none;
    }

    .odin-seekbar-segment--authentic {
      background: linear-gradient(180deg, #00b359 0%, #00a844 55%, #009639 100%);
      opacity: 0.95;
      z-index: 2;
      border: 1px solid rgba(165, 255, 195, 0.65);
    }

    .odin-seekbar-segment--deepfake {
      background: linear-gradient(180deg, #d81b60 0%, #c2185b 55%, #ad1457 100%);
      opacity: 0.95;
      z-index: 3;
      border: 1px solid rgba(255, 92, 157, 0.9);
    }

    @keyframes odin-processing-stripes {
      from {
        background-position: 0 0;
      }
      to {
        background-position: 22px 22px;
      }
    }

    .odin-seekbar-segment--processing {
      background: repeating-linear-gradient(
        -45deg,
        #00838f,
        #00838f 7px,
        #00acc1 7px,
        #00acc1 14px
      );
      background-size: 22px 22px;
      background-position: 0 0;
      opacity: 1;
      z-index: 4;
      animation: odin-processing-stripes 1s linear infinite;
      pointer-events: none;
      border: 1px solid rgba(128, 235, 255, 0.75);
      box-shadow: 0 0 0 1px rgba(0, 40, 50, 0.35);
    }

    @media (prefers-reduced-motion: reduce) {
      .odin-seekbar-segment--processing {
        animation: none;
        opacity: 1;
        background: repeating-linear-gradient(
          -45deg,
          #00838f,
          #00838f 7px,
          #00acc1 7px,
          #00acc1 14px
        );
        background-size: 22px 22px;
      }
    }
  `;
  document.documentElement.appendChild(style);
}

function isElementVisible(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

function pickElement(selector: string, visibleOnly: boolean): HTMLElement | null {
  const all = document.querySelectorAll(selector) as NodeListOf<HTMLElement>;
  if (visibleOnly) {
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (isElementVisible(el)) {
        return el;
      }
    }
    return null;
  }
  return all[0] ?? null;
}

function normalizeTikTokSeekbarElement(el: HTMLElement): HTMLElement {
  const feedContainer = el.closest(
    '[data-e2e="feed-video"], [data-e2e="browse-video"], [data-e2e="video-detail"], [data-e2e="recipe-container"], article'
  ) as HTMLElement | null;
  if (feedContainer && isElementVisible(feedContainer)) {
    const feedRect = feedContainer.getBoundingClientRect();
    const barRect = el.getBoundingClientRect();
    if (feedRect.height >= 120 && feedRect.bottom - barRect.bottom <= 24) {
      return feedContainer;
    }
  }

  const sliderAncestor = el.closest('[role="slider"]') as HTMLElement | null;
  if (sliderAncestor && isElementVisible(sliderAncestor)) {
    return sliderAncestor;
  }

  if (el.matches('[data-e2e="progress-bar"], [class*="DivProgressBar"]')) {
    const baseRect = el.getBoundingClientRect();
    let candidate: HTMLElement | null = el.parentElement;
    for (let depth = 0; candidate && depth < 5; depth += 1, candidate = candidate.parentElement) {
      if (!isElementVisible(candidate)) {
        continue;
      }
      const rect = candidate.getBoundingClientRect();
      if (rect.width >= baseRect.width + 12 && rect.height >= Math.max(baseRect.height, 4)) {
        return candidate;
      }
    }
  }

  return el;
}

function isTikTokFeedOverlayParent(el: HTMLElement): boolean {
  if (getActiveAdapter()?.key !== 'tiktok') {
    return false;
  }

  if (
    el.matches(
      '[data-e2e="feed-video"], [data-e2e="browse-video"], [data-e2e="video-detail"], [data-e2e="recipe-container"], article'
    )
  ) {
    return true;
  }

  const rect = el.getBoundingClientRect();
  return rect.height >= 120;
}

function normalizeTwitterSeekbarElement(el: HTMLElement): HTMLElement {
  // el is [role="slider"] (the moving thumb). Walk up to find the track container.
  const thumbRect = el.getBoundingClientRect();
  let candidate: HTMLElement | null = el.parentElement;
  for (let depth = 0; candidate && depth < 6; depth++, candidate = candidate.parentElement as HTMLElement | null) {
    if (candidate.matches('[data-testid="videoPlayer"]')) break;
    const rect = candidate.getBoundingClientRect();
    // Track is wide (>3x thumb width) and thin (height < 60px)
    if (rect.width > thumbRect.width * 3 && rect.height > 0 && rect.height < 60) {
      return candidate;
    }
  }
  return el.parentElement as HTMLElement ?? el;
}

function normalizeSeekbarAttachElement(el: HTMLElement): HTMLElement {
  const key = getActiveAdapter()?.key;
  if (key === 'tiktok') {
    return normalizeTikTokSeekbarElement(el);
  }
  if (key === 'twitter' && el.matches('[role="slider"]')) {
    return normalizeTwitterSeekbarElement(el);
  }
  return el;
}

export function getSeekbarAttachElement(): HTMLElement | null {
  const adapterKey = getActiveAdapter()?.key;

  // For feed-based platforms with multiple simultaneous videos, constrain the search
  // to the container of the hint video so we don't attach to the wrong player.
  if (seekbarHintElement?.isConnected && (adapterKey === 'twitter' || adapterKey === 'tiktok')) {
    const containerSelector =
      adapterKey === 'twitter'
        ? '[data-testid="videoPlayer"], article'
        : '[data-e2e="feed-video"], [data-e2e="browse-video"], [data-e2e="video-detail"], [data-e2e="recipe-container"], article';
    const playerContainer = seekbarHintElement.closest(containerSelector) as HTMLElement | null;
    if (playerContainer) {
      const feedSelectors =
        adapterKey === 'twitter'
          ? [
              '[data-testid="videoProgressBar"]',
              '[role="slider"]',
              '[role="progressbar"]'
            ]
          : [
              '[data-e2e="progress-bar"]',
              '[class*="DivSeekBar"], [class*="DivProgressBar"]'
            ];
      for (const sel of feedSelectors) {
        const el = playerContainer.querySelector(sel) as HTMLElement | null;
        if (el) {
          const normalized = normalizeSeekbarAttachElement(el);
          debugLog('[ODIN seekbar] hint attach element found', sel, '→', normalized);
          return normalized;
        }
      }
    }
  }

  const options: { selector: string; visibleOnly: boolean }[] = [
    {
      selector:
        '.ytChapteredProgressBarHost, .ytProgressBarLineHost, .YtProgressBarLineHost, .YtChapteredProgressBarHost',
      visibleOnly: true
    },
    { selector: '.YtmProgressBarProgressBarLine', visibleOnly: true },
    {
      selector: '#video-preview .ytp-progress-bar, #video-preview .YtProgressBarLineHost',
      visibleOnly: true
    },
    { selector: '.ytp-progress-bar', visibleOnly: true },
    { selector: '.no-model.cue-range-marker', visibleOnly: true },
    { selector: '.vjs-progress-holder', visibleOnly: false },
    {
      selector: '#progress-bar>#sliderContainer>div>#sliderBar>#progressContainer',
      visibleOnly: false
    },
    { selector: '.shaka-ad-markers', visibleOnly: false },
    {
      selector: '.ytp-progress-bar-container > .html5-progress-bar > .ytp-progress-list',
      visibleOnly: false
    },
    { selector: '.yssi-slider > div.ytu-ss-timeline-container', visibleOnly: false },
    // Twitter/X — controls may be hidden when not hovering; use visibleOnly: false
    // Try the full progress bar track first; fall back to slider thumb (normalized to track)
    { selector: '[data-testid="videoProgressBar"]', visibleOnly: false },
    { selector: '[data-testid="videoPlayer"] [role="slider"]', visibleOnly: false },
    { selector: '[data-testid="videoPlayer"] [role="progressbar"]', visibleOnly: false },
    // TikTok
    { selector: '[data-e2e="progress-bar"]', visibleOnly: true },
    { selector: '[class*="DivSeekBar"], [class*="DivProgressBar"]', visibleOnly: true }
  ];

  for (const opt of options) {
    const el = pickElement(opt.selector, opt.visibleOnly);
    if (el) {
      const normalized = normalizeSeekbarAttachElement(el);
      debugLog('[ODIN seekbar] attach element found', opt.selector, '→', normalized);
      return normalized;
    }
  }
  debugLog('[ODIN seekbar] no attach element found; adapter=', getActiveAdapter()?.key);
  return null;
}

function getLargestVideoDurationSeconds(): number {
  // Prefer the hint element (the specific video being analyzed) to avoid picking a
  // different-aspect-ratio video's duration off a multi-video feed page.
  if (seekbarHintElement?.isConnected && Number.isFinite(seekbarHintElement.duration) && seekbarHintElement.duration > 0) {
    return seekbarHintElement.duration;
  }
  const videos = document.querySelectorAll('video');
  let best: HTMLVideoElement | null = null;
  let bestArea = 0;
  for (let i = 0; i < videos.length; i++) {
    const v = videos[i];
    const r = v.getBoundingClientRect();
    const area = r.width * r.height;
    if (area > bestArea && Number.isFinite(v.duration) && v.duration > 0) {
      bestArea = area;
      best = v;
    }
  }
  return best?.duration ?? 0;
}

export function removeDeepfakeSeekbarMarkers(videoId: string): void {
  const existing = markersByVideoId.get(videoId);
  if (!existing?.some((m) => m.kind === 'deepfake')) {
    return;
  }
  const filtered = existing.filter((m) => m.kind !== 'deepfake');
  if (filtered.length === 0) {
    markersByVideoId.delete(videoId);
  } else {
    markersByVideoId.set(videoId, filtered);
  }
  rerenderSeekbarOverlayFromCache();
}

export function mergeSeekbarMarkers(
  videoId: string,
  newMarkers: FrameMarker[],
  durationHintSeconds: number
): void {
  if (!seekbarSupported() || newMarkers.length === 0) {
    return;
  }

  injectSeekbarStyles();
  const existing = markersByVideoId.get(videoId) ?? [];
  const merged = new Map<string, FrameMarker>();
  for (const m of existing) {
    merged.set(`${m.kind}:${m.timestamp_seconds.toFixed(3)}`, m);
  }
  for (const m of newMarkers) {
    merged.set(`${m.kind}:${m.timestamp_seconds.toFixed(3)}`, m);
  }
  markersByVideoId.set(videoId, Array.from(merged.values()));

  const live = getLargestVideoDurationSeconds();
  const hint = Math.max(
    durationHintSeconds > 0 ? durationHintSeconds : 0,
    live > 0 ? live : 0,
    durationByVideoId.get(videoId) ?? 0,
    1
  );
  durationByVideoId.set(videoId, hint);
}

function rerenderSeekbarOverlayFromCache(): void {
  const adapter = getActiveAdapter();
  const videoId =
    resolveSeekbarVideoId() ??
    (adapter?.isFeedScrollPage() ? null : lastOverlayVideoId);
  updateSeekbarOverlay(videoId, lastOverlayExtensionEnabled);
}

export function addProcessingBatch(
  videoId: string,
  scanId: string,
  batchIndex: number,
  startSeconds: number,
  endSeconds: number,
  durationHintSeconds: number
): void {
  if (!seekbarSupported()) return;
  injectSeekbarStyles();
  let byScan = processingBatchesByVideoId.get(videoId);
  if (!byScan) {
    byScan = new Map();
    processingBatchesByVideoId.set(videoId, byScan);
  }
  let byBatch = byScan.get(scanId);
  if (!byBatch) {
    byBatch = new Map();
    byScan.set(scanId, byBatch);
  }
  byBatch.set(batchIndex, {
    start_seconds: startSeconds,
    end_seconds: endSeconds
  });

  const live = getLargestVideoDurationSeconds();
  const hint = Math.max(
    durationHintSeconds > 0 ? durationHintSeconds : 0,
    live > 0 ? live : 0,
    durationByVideoId.get(videoId) ?? 0,
    1
  );
  durationByVideoId.set(videoId, hint);
  rerenderSeekbarOverlayFromCache();
}

export function removeProcessingBatch(videoId: string, scanId: string, batchIndex: number): void {
  const byScan = processingBatchesByVideoId.get(videoId);
  if (!byScan) {
    return;
  }
  const byBatch = byScan.get(scanId);
  if (!byBatch) {
    return;
  }
  byBatch.delete(batchIndex);
  if (byBatch.size === 0) {
    byScan.delete(scanId);
  }
  if (byScan.size === 0) {
    processingBatchesByVideoId.delete(videoId);
  }
  rerenderSeekbarOverlayFromCache();
}

export function mergeSeekbarRanges(
  videoId: string,
  ranges: Array<{ kind: FrameMarkerKind; start_seconds: number; end_seconds: number }>,
  durationHintSeconds: number
): void {
  if (!seekbarSupported() || ranges.length === 0) return;
  injectSeekbarStyles();
  const existing = rangesByVideoId.get(videoId) ?? [];
  rangesByVideoId.set(videoId, [...existing, ...ranges]);
  const live = getLargestVideoDurationSeconds();
  const hint = Math.max(
    durationHintSeconds > 0 ? durationHintSeconds : 0,
    live > 0 ? live : 0,
    durationByVideoId.get(videoId) ?? 0,
    1
  );
  durationByVideoId.set(videoId, hint);
}

export function clearAllSeekbarMarkers(): void {
  markersByVideoId.clear();
  rangesByVideoId.clear();
  durationByVideoId.clear();
  processingBatchesByVideoId.clear();
  document.getElementById(OVERLAY_ID)?.remove();
}

export function updateSeekbarOverlay(
  currentVideoId: string | null,
  extensionEnabled: boolean
): void {
  // Only update lastOverlayVideoId when we have a real ID — null means "no URL context"
  // (e.g. Twitter inline feed), not "no video". Preserving the cached ID lets markers
  // persist through session end and video loops on platforms where the ID isn't in the URL.
  if (currentVideoId !== null) {
    lastOverlayVideoId = currentVideoId;
  } else if (getActiveAdapter()?.isFeedScrollPage()) {
    document.getElementById(OVERLAY_ID)?.remove();
    return;
  }
  lastOverlayExtensionEnabled = extensionEnabled;

  const effectiveVideoId = currentVideoId ?? lastOverlayVideoId;

  if (!extensionEnabled || !seekbarSupported()) {
    debugLog('[ODIN seekbar] skip: enabled=', extensionEnabled, 'supported=', seekbarSupported(), 'adapter=', getActiveAdapter()?.key);
    document.getElementById(OVERLAY_ID)?.remove();
    return;
  }

  if (!effectiveVideoId) {
    document.getElementById(OVERLAY_ID)?.remove();
    return;
  }

  const markers = markersByVideoId.get(effectiveVideoId) ?? [];
  const processingByScan = processingBatchesByVideoId.get(effectiveVideoId);
  const hasProcessing =
    processingByScan !== undefined &&
    [...processingByScan.values()].some((byBatch) => byBatch.size > 0);

  const hasRanges = (rangesByVideoId.get(effectiveVideoId)?.length ?? 0) > 0;

  debugLog('[ODIN seekbar] update videoId=', effectiveVideoId, 'markers=', markers.length, 'processing=', hasProcessing, 'ranges=', hasRanges);

  if (markers.length === 0 && !hasProcessing && !hasRanges) {
    document.getElementById(OVERLAY_ID)?.remove();
    return;
  }

  injectSeekbarStyles();

  let duration = durationByVideoId.get(effectiveVideoId) ?? 0;
  const live = getLargestVideoDurationSeconds();
  duration = Math.max(duration, live, 1);
  if (!Number.isFinite(duration) || duration <= 0) {
    duration = 1;
  }

  const parent = getSeekbarAttachElement();
  if (!parent) {
    return;
  }

  if (getComputedStyle(parent).position === 'static') {
    parent.style.position = 'relative';
  }

  let ul = document.getElementById(OVERLAY_ID) as HTMLUListElement | null;
  if (!ul || ul.parentElement !== parent) {
    document.getElementById(OVERLAY_ID)?.remove();
    ul = document.createElement('ul');
    ul.id = OVERLAY_ID;
    parent.appendChild(ul);
  }

  if (isTikTokFeedOverlayParent(parent)) {
    ul.dataset.layout = 'tiktok-feed';
  } else {
    delete ul.dataset.layout;
  }

  const overlayRoot = ul;

  const hasDeepfake = markers.some((m) => m.kind === 'deepfake');

  overlayRoot.replaceChildren();

  const parentWidth = Math.max(parent.clientWidth, 1);
  const segments = buildMergedSegments(effectiveVideoId, markers);

  const appendSegmentLi = (seg: SeekbarSegment, className: string, layerZIndex?: number): void => {
    const li = document.createElement('li');
    li.className = className;
    const { leftPct, widthPct } = layoutSegmentBar(seg, duration, parentWidth);
    li.style.left = `${leftPct}%`;
    li.style.width = `${widthPct}%`;
    if (layerZIndex !== undefined) {
      li.style.zIndex = String(layerZIndex);
    }
    overlayRoot.appendChild(li);
  };

  if (hasDeepfake) {
    appendSegmentLi(
      { kind: 'deepfake', start_seconds: 0, end_seconds: duration },
      'odin-seekbar-segment odin-seekbar-segment--deepfake-full'
    );
    return;
  }

  for (const seg of segments) {
    if (seg.kind !== 'authentic') {
      continue;
    }
    appendSegmentLi(seg, 'odin-seekbar-segment odin-seekbar-segment--authentic', 2);
  }

  if (processingByScan) {
    for (const byBatch of processingByScan.values()) {
      if (!byBatch) {
        continue;
      }
      for (const span of byBatch.values()) {
        appendSegmentLi(
          {
            kind: 'authentic',
            start_seconds: span.start_seconds,
            end_seconds: span.end_seconds
          },
          'odin-seekbar-segment odin-seekbar-segment--processing',
          4
        );
      }
    }
  }

}
