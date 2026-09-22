import type { Platform, VideoMetadataPayload } from '../shared/types';
import { debugLog } from '../shared/debug';
import { getTikTokItemByAwemeId, resolveTikTokFeedUrl } from './tiktok-api-intercept';

export type { Platform };

type MediaElement = HTMLImageElement | HTMLVideoElement;

export interface PlatformAdapter {
  readonly key: Platform;
  readonly displayName: string;
  matchesHost(host: string): boolean;
  isMainVideoPage(): boolean;
  isFeedScrollPage(): boolean;
  findMainVideoElement(): HTMLVideoElement | null;
  findVisibleFeedVideo(): HTMLVideoElement | null;
  extractContentUrl(media: MediaElement, pointerTarget: Element | null): string | null;
  videoIdFromUrl(href: string): string | null;
  extractMetadata(media: HTMLVideoElement): VideoMetadataPayload | null;
  getCheckButtonContainer(media: MediaElement): HTMLElement | null;
  isHoverPreview(media: HTMLVideoElement): boolean;
  isSelectedPlayer(media: HTMLVideoElement): boolean;
}

function extractMetaContent(selector: string): string | null {
  const el = document.querySelector(selector) as HTMLMetaElement | null;
  const value = el?.content?.trim();
  return value ? value : null;
}

function extractTextContent(selector: string): string | null {
  const el = document.querySelector(selector) as HTMLElement | null;
  const value = el?.textContent?.trim();
  return value ? value : null;
}

// Parses platform view-count text ("1.2M views", "12,345", "500K") into a
// number. Returns null on anything unparseable rather than guessing.
export function parseViewCountText(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const match = raw.replace(/,/g, '').match(/([\d.]+)\s*([KMB]?)/i);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  const multiplier = { k: 1_000, m: 1_000_000, b: 1_000_000_000 }[match[2].toLowerCase()] ?? 1;
  return Math.round(value * multiplier);
}

function durationFromMedia(media: HTMLVideoElement): number {
  return Number.isFinite(media.duration)
    ? Number(media.duration.toFixed(1))
    : Number(media.currentTime.toFixed(1));
}

function viewportIntersectionArea(el: Element): number {
  const rect = el.getBoundingClientRect();
  const left = Math.max(rect.left, 0);
  const top = Math.max(rect.top, 0);
  const right = Math.min(rect.right, window.innerWidth);
  const bottom = Math.min(rect.bottom, window.innerHeight);
  return Math.max(0, right - left) * Math.max(0, bottom - top);
}

function pickLargestVisibleVideo(videos: NodeListOf<HTMLVideoElement>, filter: (v: HTMLVideoElement) => boolean): HTMLVideoElement | null {
  let best: HTMLVideoElement | null = null;
  let bestArea = 0;
  for (const v of videos) {
    if (!(v instanceof HTMLVideoElement)) continue;
    if (!filter(v)) continue;
    const area = viewportIntersectionArea(v);
    if (area > bestArea) {
      bestArea = area;
      best = v;
    }
  }
  return best;
}

const YOUTUBE_HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'];
const TWITTER_HOSTS = ['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com'];
const TIKTOK_HOSTS = ['tiktok.com', 'www.tiktok.com', 'm.tiktok.com'];

// ---------- YouTube ----------

function parseYouTubeVideoId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl, window.location.origin);
    const watchId = parsed.searchParams.get('v');
    if (watchId) return watchId;
    const shortsMatch = parsed.pathname.match(/\/shorts\/([A-Za-z0-9_-]+)/);
    if (shortsMatch) return shortsMatch[1];
  } catch {
    /* noop */
  }
  return null;
}

function extractYouTubeUrl(media: MediaElement, pointerTarget: Element | null): string | null {
  if (window.location.pathname === '/watch') {
    const videoId = new URLSearchParams(window.location.search).get('v');
    if (videoId) return `https://www.youtube.com/watch?v=${videoId}`;
  }

  const candidates: Array<string | null | undefined> = [];
  const pointerAnchor = pointerTarget?.closest?.('a[href*="/watch?v="], a[href*="/shorts/"]') as
    | HTMLAnchorElement
    | null;
  const mediaAnchor = media.closest('a[href*="/watch?v="], a[href*="/shorts/"]') as
    | HTMLAnchorElement
    | null;

  if (pointerAnchor?.getAttribute('href')?.includes('/watch?v=') || pointerAnchor?.getAttribute('href')?.includes('/shorts/')) {
    candidates.push(pointerAnchor?.getAttribute('href'));
  }
  if (mediaAnchor?.getAttribute('href')?.includes('/watch?v=') || mediaAnchor?.getAttribute('href')?.includes('/shorts/')) {
    candidates.push(mediaAnchor?.getAttribute('href'));
  }

  let parent = media.parentElement;
  let depth = 0;
  while (parent && depth < 5) {
    const videoLink = parent.querySelector('a[href*="/watch?v="], a[href*="/shorts/"]') as
      | HTMLAnchorElement
      | null;
    if (videoLink?.getAttribute('href')?.includes('/watch?v=') || videoLink?.getAttribute('href')?.includes('/shorts/')) {
      candidates.push(videoLink.getAttribute('href'));
      break;
    }
    parent = parent.parentElement;
    depth++;
  }

  candidates.push(window.location.href);

  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const parsed = new URL(candidate, window.location.origin);
      const videoId = parsed.searchParams.get('v');
      if (videoId) return `https://www.youtube.com/watch?v=${videoId}`;
      const shortsMatch = parsed.pathname.match(/\/shorts\/([A-Za-z0-9_-]+)/);
      if (shortsMatch) return `https://www.youtube.com/shorts/${shortsMatch[1]}`;
      const watchMatch = parsed.pathname.match(/\/watch\?v=([A-Za-z0-9_-]+)/);
      if (watchMatch) return `https://www.youtube.com/watch?v=${watchMatch[1]}`;
    } catch {
      /* noop */
    }
  }

  return null;
}

function extractYouTubePublishDate(): string | null {
  const fromMeta =
    extractMetaContent('meta[itemprop="datePublished"]') ??
    extractMetaContent('meta[property="video:release_date"]') ??
    extractMetaContent('meta[name="date"]');
  if (fromMeta) return fromMeta;
  const timeEl = document.querySelector(
    'ytd-watch-info-text tp-yt-paper-tooltip, #info-strings yt-formatted-string'
  ) as HTMLElement | null;
  const text = timeEl?.textContent ?? '';
  const match = text.match(/(\d{4}-\d{2}-\d{2})/);
  return match?.[1] ?? null;
}

function extractYouTubeViewCount(): number | null {
  // Exact count when present (watch pages); "views" text is abbreviated ("1.2M views").
  const metaCount = extractMetaContent('meta[itemprop="interactionCount"]');
  if (metaCount) {
    const exact = Number(metaCount);
    if (Number.isFinite(exact)) return exact;
  }
  const text =
    extractTextContent('ytd-watch-info-text tp-yt-paper-tooltip') ??
    extractTextContent('#info-text yt-formatted-string') ??
    extractTextContent('#info span.view-count') ??
    document.querySelector('[aria-label$="views"], [aria-label$="Views"]')?.textContent?.trim() ??
    null;
  return parseViewCountText(text);
}

const youtubeAdapter: PlatformAdapter = {
  key: 'youtube',
  displayName: 'YouTube',
  matchesHost: (host) => YOUTUBE_HOSTS.includes(host),
  isMainVideoPage: () =>
    window.location.hostname.includes('youtube.com') &&
    window.location.pathname === '/watch' &&
    new URLSearchParams(window.location.search).has('v'),
  isFeedScrollPage: () =>
    window.location.hostname.includes('youtube.com') &&
    window.location.pathname.startsWith('/shorts/'),
  findMainVideoElement: () => {
    const container = document.querySelector('#movie_player, ytd-watch-flexy ytd-player');
    if (!container) return null;
    const video = container.querySelector('video') as HTMLVideoElement | null;
    if (!video || video.ended || video.readyState < 1) return null;
    return video;
  },
  findVisibleFeedVideo: () => {
    if (!youtubeAdapter.isFeedScrollPage()) return null;
    return pickLargestVisibleVideo(document.querySelectorAll('video'), (v) => {
      if (v.ended || v.readyState < 1) return false;
      if (youtubeAdapter.isHoverPreview(v)) return false;
      const shortsContainer = v.closest(
        'ytd-reel-video-renderer, ytd-reel-item-renderer, ytd-shorts, ytd-watch-flexy'
      );
      return !!shortsContainer;
    });
  },
  extractContentUrl: (media, pointerTarget) => extractYouTubeUrl(media, pointerTarget),
  videoIdFromUrl: parseYouTubeVideoId,
  extractMetadata: (media) => {
    const canonicalUrl = extractYouTubeUrl(media, null) ?? window.location.href;
    const videoId = parseYouTubeVideoId(canonicalUrl);
    if (!videoId) return null;
    return {
      url: canonicalUrl,
      video_id: videoId,
      platform: 'youtube',
      duration_seconds: durationFromMedia(media),
      publish_date: extractYouTubePublishDate(),
      channel_name:
        extractTextContent('#owner #channel-name a') ??
        extractTextContent('ytd-channel-name a') ??
        extractTextContent('a.yt-simple-endpoint.yt-formatted-string'),
      content_title:
        extractTextContent('h1.ytd-watch-metadata yt-formatted-string') ??
        extractTextContent('h1.title yt-formatted-string') ??
        extractMetaContent('meta[name="title"]'),
      captured_at: new Date().toISOString(),
      view_count: extractYouTubeViewCount()
    };
  },
  getCheckButtonContainer: (media) => {
    if (window.location.pathname.startsWith('/shorts/')) {
      const shortsContainer = media.closest(
        'ytd-reel-video-renderer, ytd-reel-item-renderer, ytd-shorts, ytd-watch-flexy'
      ) as HTMLElement | null;
      if (shortsContainer) return shortsContainer;
    }
    return media.closest(
      'article, ytd-rich-item-renderer, ytd-video-renderer, ytd-grid-video-renderer, ytd-compact-video-renderer, ytd-rich-grid-media, ytd-reel-item-renderer, a#thumbnail'
    ) as HTMLElement | null;
  },
  isHoverPreview: (media) =>
    Boolean(
      media.closest(
        'ytd-moving-thumbnail-renderer, ytd-video-preview, ytd-rich-grid-media #hover-overlays, #mouseover-overlay, #hover-overlays'
      )
    ),
  isSelectedPlayer: (media) => {
    const selectedPlayer = media.closest(
      '#movie_player, ytd-player, ytd-watch-flexy, ytd-reel-video-renderer, ytd-reel-item-renderer, ytd-shorts'
    );
    return !!selectedPlayer;
  }
};

// ---------- Twitter (X) ----------

const TWITTER_STATUS_RE = /^\/([A-Za-z0-9_]+)\/status\/(\d+)/;

function extractTwitterUrl(media: MediaElement, pointerTarget: Element | null): string | null {
  const mediaArticle = media.closest('article') as HTMLElement | null;
  const pointerArticle = pointerTarget?.closest?.('article') as HTMLElement | null;
  const article = mediaArticle ?? pointerArticle;
  if (!article) {
    if (window.location.pathname.match(TWITTER_STATUS_RE)) {
      const match = window.location.pathname.match(TWITTER_STATUS_RE);
      if (match) return `${window.location.origin}/${match[1]}/status/${match[2]}`;
    }
    return null;
  }

  const anchors = article.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]');
  for (const anchor of anchors) {
    const href = anchor.getAttribute('href') ?? '';
    if (!href) continue;
    try {
      const parsed = new URL(href, window.location.origin);
      const match = parsed.pathname.match(TWITTER_STATUS_RE);
      if (!match) continue;
      return `${window.location.origin}/${match[1]}/status/${match[2]}`;
    } catch {
      /* noop */
    }
  }

  return null;
}

function parseTwitterVideoId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl, window.location.origin);
    const match = parsed.pathname.match(TWITTER_STATUS_RE);
    return match ? match[2] : null;
  } catch {
    return null;
  }
}

function extractTwitterViewCount(article: HTMLElement | null): number | null {
  // The view-count stat is the analytics link; its aria-label carries the exact
  // number ("12,345 Views") even though the visible text is abbreviated ("12.3K").
  const link = article?.querySelector('a[href$="/analytics"]') as HTMLElement | null;
  return parseViewCountText(link?.getAttribute('aria-label') ?? link?.textContent ?? null);
}

const twitterAdapter: PlatformAdapter = {
  key: 'twitter',
  displayName: 'Twitter',
  matchesHost: (host) => TWITTER_HOSTS.includes(host),
  isMainVideoPage: () => Boolean(window.location.pathname.match(TWITTER_STATUS_RE)),
  isFeedScrollPage: () => false,
  findMainVideoElement: () => {
    if (!twitterAdapter.isMainVideoPage()) return null;
    return pickLargestVisibleVideo(document.querySelectorAll('video'), (v) => {
      if (v.ended || v.readyState < 1) return false;
      const article = v.closest('article');
      return !!article;
    });
  },
  findVisibleFeedVideo: () => null,
  extractContentUrl: (media, pointerTarget) => extractTwitterUrl(media, pointerTarget),
  videoIdFromUrl: parseTwitterVideoId,
  extractMetadata: (media) => {
    const canonicalUrl = extractTwitterUrl(media, null) ?? window.location.href;
    const videoId = parseTwitterVideoId(canonicalUrl);
    if (!videoId) return null;
    const article = media.closest('article') as HTMLElement | null;
    const handleEl = article?.querySelector(
      '[data-testid="User-Name"] a[href^="/"], a[href^="/"][role="link"] span'
    ) as HTMLElement | null;
    const channelName = handleEl?.textContent?.trim() ?? null;
    const tweetTextEl = article?.querySelector('[data-testid="tweetText"]') as HTMLElement | null;
    const contentTitle = tweetTextEl?.textContent?.trim()?.slice(0, 200) ?? null;
    return {
      url: canonicalUrl,
      video_id: videoId,
      platform: 'twitter',
      duration_seconds: durationFromMedia(media),
      publish_date:
        article?.querySelector('time')?.getAttribute('datetime') ?? null,
      channel_name: channelName,
      content_title: contentTitle,
      captured_at: new Date().toISOString(),
      view_count: extractTwitterViewCount(article)
    };
  },
  getCheckButtonContainer: (media) =>
    (media.closest('article') as HTMLElement | null) ?? null,
  isHoverPreview: () => false,
  isSelectedPlayer: (media) => Boolean(media.closest('article'))
};

// ---------- TikTok ----------

const TIKTOK_VIDEO_RE = /^\/@([A-Za-z0-9._-]+)\/video\/(\d+)/;
const TIKTOK_FEED_PATHS = ['/', '/foryou', '/for-you', '/following', '/explore', '/live'];

// Stable per-element synthetic IDs for feed videos when no real ID can be found in DOM/src.
type TikTokSyntheticEntry = { id: string; srcKey: string };
const tikTokFeedSyntheticIds = new WeakMap<HTMLVideoElement, TikTokSyntheticEntry>();
let tikTokFeedNoResolvedUrlCount = 0;

function syntheticTikTokFeedUrl(videoId: string): string {
  tikTokFeedNoResolvedUrlCount += 1;
  debugLog('[ODIN][tiktok] feed video with no resolved URL', {
    count: tikTokFeedNoResolvedUrlCount,
    videoId,
    path: window.location.pathname
  });
  // @unknown is an intentional marker consumed by the history UI. Keep the
  // numeric video ID so feed scanning, seekbars, and deduplication continue.
  return `https://www.tiktok.com/@unknown/video/${videoId}`;
}

function tikTokVideoSrcKey(v: HTMLVideoElement): string {
  return v.currentSrc || v.src || '';
}

function getOrCreateTikTokFeedId(v: HTMLVideoElement): string {
  const srcKey = tikTokVideoSrcKey(v);
  const existing = tikTokFeedSyntheticIds.get(v);
  if (existing && existing.srcKey === srcKey) {
    return existing.id;
  }
  // 19-digit numeric ID so TIKTOK_VIDEO_RE (\d+) matches it.
  const id = `${Date.now()}${String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0')}`;
  tikTokFeedSyntheticIds.set(v, { id, srcKey });
  return id;
}

function parseTikTokVideoIdFromSrc(src: string): string | null {
  try {
    const url = new URL(src);
    const fromParam = url.searchParams.get('video_id') ?? url.searchParams.get('aweme_id');
    if (fromParam && /^\d{15,20}$/.test(fromParam)) return fromParam;
    for (const segment of url.pathname.split('/')) {
      if (/^\d{15,20}$/.test(segment)) return segment;
    }
  } catch {
    /* noop */
  }
  return null;
}

function findTikTokVideoUrlByProximity(media: HTMLVideoElement): string | null {
  const videoRect = media.getBoundingClientRect();
  if (videoRect.width === 0 || videoRect.height === 0) return null;
  const videoCenterX = videoRect.left + videoRect.width / 2;
  const videoCenterY = videoRect.top + videoRect.height / 2;

  const links = document.querySelectorAll<HTMLAnchorElement>('a[href*="/video/"]');
  let bestHref: string | null = null;
  let bestDist = Infinity;

  for (const link of links) {
    const href = link.getAttribute('href');
    if (!href) continue;
    try {
      const parsed = new URL(href, window.location.origin);
      if (!parsed.pathname.match(TIKTOK_VIDEO_RE)) continue;
    } catch {
      continue;
    }
    const rect = link.getBoundingClientRect();
    // Skip zero-size (hidden) elements — they have no meaningful position.
    if (rect.width === 0 && rect.height === 0) continue;
    const dist = Math.hypot(
      rect.left + rect.width / 2 - videoCenterX,
      rect.top + rect.height / 2 - videoCenterY
    );
    if (dist < bestDist) {
      bestDist = dist;
      bestHref = href;
    }
  }

  if (!bestHref) return null;
  try {
    const parsed = new URL(bestHref, window.location.origin);
    const match = parsed.pathname.match(TIKTOK_VIDEO_RE);
    if (match) return `https://www.tiktok.com/@${match[1]}/video/${match[2]}`;
  } catch {
    /* noop */
  }
  return null;
}

function extractTikTokUrl(media: MediaElement, pointerTarget: Element | null): string | null {
  const directMatch = window.location.pathname.match(TIKTOK_VIDEO_RE);
  if (directMatch) {
    return `https://www.tiktok.com/@${directMatch[1]}/video/${directMatch[2]}`;
  }

  // Pointer/media direct anchor (fast path — works when user hovers a link or video is inside one).
  const pointerAnchor = pointerTarget?.closest?.('a[href*="/video/"]') as HTMLAnchorElement | null;
  const mediaAnchor = media.closest('a[href*="/video/"]') as HTMLAnchorElement | null;
  for (const anchor of [pointerAnchor, mediaAnchor]) {
    if (!anchor) continue;
    const href = anchor.getAttribute('href');
    if (!href) continue;
    try {
      const parsed = new URL(href, window.location.origin);
      const match = parsed.pathname.match(TIKTOK_VIDEO_RE);
      if (match) return `https://www.tiktok.com/@${match[1]}/video/${match[2]}`;
    } catch { /* noop */ }
  }

  // Proximity search: TikTok feed overlays description/share links in a separate DOM subtree.
  // The link spatially nearest to the video center belongs to the same card.
  if (media instanceof HTMLVideoElement) {
    const proxUrl = findTikTokVideoUrlByProximity(media);
    if (proxUrl) return proxUrl;
  }

  // API intercept cache: match feed item_list responses (DOM or aweme_id from CDN src).
  if (media instanceof HTMLVideoElement && isTikTokFeedPath()) {
    const srcToCheck = media.currentSrc || media.src;
    const awemeIdHint = srcToCheck ? parseTikTokVideoIdFromSrc(srcToCheck) : null;
    const apiUrl = resolveTikTokFeedUrl(media, { awemeIdHint });
    if (apiUrl) return apiUrl;
  }

  // Fallback: extract video ID from CDN src URL (works when src is a direct CDN URL, not blob MSE).
  if (media instanceof HTMLVideoElement) {
    const srcToCheck = media.currentSrc || media.src;
    const videoId = srcToCheck ? parseTikTokVideoIdFromSrc(srcToCheck) : null;
    if (videoId) {
      const cached = getTikTokItemByAwemeId(videoId);
      if (cached) return cached.url;
      return syntheticTikTokFeedUrl(videoId);
    }
  }

  // Last resort on feed pages: stable synthetic ID per video element.
  // Real check_first deduplication won't work with this ID, but scan + seekbar function normally.
  if (media instanceof HTMLVideoElement && isTikTokFeedPath()) {
    return syntheticTikTokFeedUrl(getOrCreateTikTokFeedId(media));
  }

  return null;
}

function parseTikTokVideoId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl, window.location.origin);
    const match = parsed.pathname.match(TIKTOK_VIDEO_RE);
    return match ? match[2] : null;
  } catch {
    return null;
  }
}

function parseTikTokUsernameFromUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl, window.location.origin);
    const match = parsed.pathname.match(TIKTOK_VIDEO_RE);
    if (!match || match[1] === 'unknown') return null;
    return match[1];
  } catch {
    return null;
  }
}

function isTikTokFeedPath(): boolean {
  const path = window.location.pathname;
  if (TIKTOK_FEED_PATHS.includes(path)) return true;
  if (path === '' || path === '/') return true;
  return false;
}

// The video-detail page never renders a view count, but server-embeds the
// full aweme (including stats.playCount) for hydration. Cached per video ID
// since the blob doesn't change without a full page load, unlike the feed's
// intercepted responses (#171).
let tikTokRehydrationCache: { videoId: string; viewCount: number | null } | null = null;

export function parseTikTokRehydrationViewCount(videoId: string): number | null {
  if (tikTokRehydrationCache?.videoId === videoId) {
    return tikTokRehydrationCache.viewCount;
  }
  try {
    const raw = document.querySelector('#__UNIVERSAL_DATA_FOR_REHYDRATION__')?.textContent;
    if (!raw) return null;
    const data = JSON.parse(raw) as Record<string, unknown>;
    const scope = data.__DEFAULT_SCOPE__ as Record<string, unknown> | undefined;
    const detail = scope?.['webapp.video-detail'] as Record<string, unknown> | undefined;
    const itemInfo = detail?.itemInfo as Record<string, unknown> | undefined;
    const itemStruct = itemInfo?.itemStruct as Record<string, unknown> | undefined;
    if (!itemStruct || String(itemStruct.id ?? '') !== videoId) return null;
    const stats = itemStruct.stats as Record<string, unknown> | undefined;
    const count = Number(stats?.playCount);
    const viewCount = Number.isFinite(count) && count >= 0 ? count : null;
    tikTokRehydrationCache = { videoId, viewCount };
    return viewCount;
  } catch {
    return null;
  }
}

function extractTikTokViewCount(videoId: string): number | null {
  const fromFeedCache = getTikTokItemByAwemeId(videoId)?.viewCount;
  if (fromFeedCache != null) return fromFeedCache;
  return parseTikTokRehydrationViewCount(videoId);
}

const tiktokAdapter: PlatformAdapter = {
  key: 'tiktok',
  displayName: 'TikTok',
  matchesHost: (host) => TIKTOK_HOSTS.includes(host),
  isMainVideoPage: () => Boolean(window.location.pathname.match(TIKTOK_VIDEO_RE)),
  isFeedScrollPage: () => isTikTokFeedPath(),
  findMainVideoElement: () => {
    if (!tiktokAdapter.isMainVideoPage()) return null;
    return pickLargestVisibleVideo(document.querySelectorAll('video'), (v) => {
      if (v.ended || v.readyState < 1) return false;
      const container = v.closest(
        '[data-e2e="recipe-container"], [data-e2e="browse-video"], [data-e2e="feed-video"], [data-e2e="video-detail"]'
      );
      return !!container || v.getBoundingClientRect().width >= 200;
    });
  },
  findVisibleFeedVideo: () => {
    if (!tiktokAdapter.isFeedScrollPage()) return null;
    return pickLargestVisibleVideo(document.querySelectorAll('video'), (v) => {
      if (v.ended || v.readyState < 1) return false;
      const rect = v.getBoundingClientRect();
      return rect.height >= 300 && rect.width >= 150;
    });
  },
  extractContentUrl: (media, pointerTarget) => extractTikTokUrl(media, pointerTarget),
  videoIdFromUrl: parseTikTokVideoId,
  extractMetadata: (media) => {
    const canonicalUrl = extractTikTokUrl(media, null) ?? window.location.href;
    const videoId = parseTikTokVideoId(canonicalUrl);
    if (!videoId) return null;
    const container = media.closest(
      '[data-e2e="recipe-container"], [data-e2e="browse-video"], [data-e2e="feed-video"], [data-e2e="video-detail"]'
    ) as HTMLElement | null;
    const authorEl =
      (container?.querySelector('[data-e2e="video-author-uniqueid"]') as HTMLElement | null) ??
      (document.querySelector('[data-e2e="browse-username"]') as HTMLElement | null);
    const usernameFromUrl = parseTikTokUsernameFromUrl(canonicalUrl);
    const descEl =
      (container?.querySelector('[data-e2e="browse-video-desc"], [data-e2e="video-desc"]') as
        | HTMLElement
        | null) ??
      (document.querySelector('[data-e2e="browse-video-desc"], [data-e2e="video-desc"]') as
        | HTMLElement
        | null);
    return {
      url: canonicalUrl,
      video_id: videoId,
      platform: 'tiktok',
      duration_seconds: durationFromMedia(media),
      publish_date: null,
      channel_name: authorEl?.textContent?.trim()?.replace(/^@/, '') ?? usernameFromUrl ?? null,
      content_title: descEl?.textContent?.trim()?.slice(0, 200) ?? null,
      captured_at: new Date().toISOString(),
      view_count: extractTikTokViewCount(videoId)
    };
  },
  getCheckButtonContainer: (media) => {
    const strict = media.closest(
      '[data-e2e="recipe-container"], [data-e2e="browse-video"], [data-e2e="feed-video"], [data-e2e="video-detail"], article'
    ) as HTMLElement | null;
    if (strict) return strict;
    // Fallback for feed pages: walk up to find the video card boundary by size.
    if (isTikTokFeedPath()) {
      let el = media.parentElement as HTMLElement | null;
      while (el && el !== document.body) {
        const rect = el.getBoundingClientRect();
        if (rect.height >= window.innerHeight * 0.7 && rect.width >= window.innerWidth * 0.5) {
          return el;
        }
        el = el.parentElement as HTMLElement | null;
      }
    }
    return null;
  },
  isHoverPreview: () => false,
  isSelectedPlayer: () => true
};

// ---------- Registry ----------

export const ADAPTERS: readonly PlatformAdapter[] = [youtubeAdapter, twitterAdapter, tiktokAdapter];

export function getActiveAdapter(): PlatformAdapter | null {
  const host = window.location.hostname.toLowerCase();
  for (const adapter of ADAPTERS) {
    if (adapter.matchesHost(host)) return adapter;
  }
  return null;
}

export function getAdapter(platform: Platform): PlatformAdapter {
  for (const adapter of ADAPTERS) {
    if (adapter.key === platform) return adapter;
  }
  throw new Error(`No adapter for platform: ${platform}`);
}

export { buildVideoUuid } from '../shared/platform';
