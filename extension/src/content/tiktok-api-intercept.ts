export type TikTokFeedItem = {
  awemeId: string;
  uniqueId: string;
  desc: string;
  durationSec: number;
  url: string;
  viewCount: number | null;
};

export const TIKTOK_CACHE_UPDATED_EVENT = 'odin-tiktok-cache-updated';

const MESSAGE_SOURCE = 'odin-tiktok-intercept';
const MESSAGE_TYPE = 'ODIN_TIKTOK_ITEMS';
export const TIKTOK_BRIDGE_NONCE_EVENT = 'odin-tiktok-bridge-nonce';
export const TIKTOK_BRIDGE_NONCE_REQUEST_EVENT = 'odin-tiktok-bridge-nonce-request';
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_CAP = 100;
const DESC_PREFIX_LEN = 40;
const DURATION_TOLERANCE_SEC = 1;

type CacheEntry = { item: TikTokFeedItem; expiresAt: number };

const cacheByAwemeId = new Map<string, CacheEntry>();
let messageListenerAttached = false;
let bridgeNonce: string | null = null;

function generateBridgeNonce(): string {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }

  if (typeof cryptoApi?.getRandomValues === 'function') {
    const bytes = new Uint8Array(32);
    cryptoApi.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  // Browsers expose Web Crypto, but retain a best-effort fallback for unusual
  // test/embedded environments where it is absent.
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function tiktokDebugEnabled(): boolean {
  try {
    return localStorage.getItem('odin_tiktok_debug') === '1';
  } catch {
    return false;
  }
}

function debugLog(...args: unknown[]): void {
  if (tiktokDebugEnabled()) {
    console.debug('[ODIN][tiktok]', ...args);
  }
}

function normalizeUsername(value: string): string {
  return value.trim().replace(/^@/, '').toLowerCase();
}

export function parseAuthorHandleFromHref(href: string): string | null {
  const relative = href.match(/^\/@([A-Za-z0-9._-]+)/);
  if (relative) return relative[1];
  try {
    const parsed = new URL(href);
    const match = parsed.pathname.match(/^\/@([A-Za-z0-9._-]+)/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function normalizeDescPrefix(desc: string): string {
  return desc.trim().slice(0, DESC_PREFIX_LEN).toLowerCase();
}

function descPrefixesMatch(a: string, b: string): boolean {
  const left = normalizeDescPrefix(a);
  const right = normalizeDescPrefix(b);
  if (!left || !right) return true;
  const minLen = Math.min(left.length, right.length, 20);
  if (minLen === 0) return true;
  return left.slice(0, minLen) === right.slice(0, minLen);
}

function isHandleShaped(value: string): boolean {
  return /^[A-Za-z0-9._-]{2,}$/.test(value.trim());
}

function parseDurationSec(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return 0;
  }
  const seconds = raw > 1000 ? raw / 1000 : raw;
  return Math.round(seconds * 10) / 10;
}

function readAuthorUniqueId(author: unknown): string {
  if (!author || typeof author !== 'object') return '';
  const record = author as Record<string, unknown>;
  const uniqueId = String(record.uniqueId ?? record.unique_id ?? '').trim();
  if (uniqueId) return uniqueId;
  const nickname = String(record.nickname ?? '').trim();
  return isHandleShaped(nickname) ? nickname : '';
}

function readAwemeId(item: Record<string, unknown>): string {
  const raw = item.aweme_id ?? item.awemeId ?? item.id;
  const awemeId = String(raw ?? '').trim();
  return /^\d{10,25}$/.test(awemeId) ? awemeId : '';
}

// The UI never shows this, but the item's own stats block carries it
// regardless (#171) -- 'stats'/'playCount' on the current web app, with a
// 'statistics'/'play_count' fallback for older API shapes.
function readViewCount(item: Record<string, unknown>): number | null {
  const stats =
    (item.stats as Record<string, unknown> | undefined) ??
    (item.statistics as Record<string, unknown> | undefined);
  const raw = stats?.playCount ?? stats?.play_count;
  const count = Number(raw);
  return Number.isFinite(count) && count >= 0 ? count : null;
}

function readItemArray(json: Record<string, unknown>): unknown[] {
  if (Array.isArray(json.itemList)) return json.itemList;
  if (Array.isArray(json.item_list)) return json.item_list;
  if (Array.isArray(json.items)) return json.items;
  return [];
}

export function parseTikTokApiItems(json: unknown): TikTokFeedItem[] {
  if (!json || typeof json !== 'object') return [];

  const root = json as Record<string, unknown>;
  const rawList = readItemArray(root);
  const results: TikTokFeedItem[] = [];

  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;

    const awemeId = readAwemeId(item);
    if (!awemeId) continue;

    const uniqueId = readAuthorUniqueId(item.author);
    if (!uniqueId) continue;

    const desc = String(item.desc ?? item.description ?? '').trim();
    const video =
      item.video && typeof item.video === 'object'
        ? (item.video as Record<string, unknown>)
        : null;
    const durationSec = parseDurationSec(video?.duration ?? item.duration);

    results.push({
      awemeId,
      uniqueId,
      desc,
      durationSec,
      url: `https://www.tiktok.com/@${uniqueId}/video/${awemeId}`,
      viewCount: readViewCount(item)
    });
  }

  return results;
}

function pruneCache(now = Date.now()): void {
  for (const [key, entry] of cacheByAwemeId) {
    if (entry.expiresAt <= now) {
      cacheByAwemeId.delete(key);
    }
  }

  while (cacheByAwemeId.size > CACHE_CAP) {
    const oldestKey = cacheByAwemeId.keys().next().value;
    if (!oldestKey) break;
    cacheByAwemeId.delete(oldestKey);
  }
}

export function seedTikTokFeedCache(items: TikTokFeedItem[]): void {
  const expiresAt = Date.now() + CACHE_TTL_MS;
  for (const item of items) {
    cacheByAwemeId.set(item.awemeId, { item, expiresAt });
  }
  pruneCache();
}

function upsertItems(items: TikTokFeedItem[]): void {
  if (items.length === 0) return;
  seedTikTokFeedCache(items);
  debugLog('cached items', items.length, 'total', cacheByAwemeId.size, 'first', items[0]?.awemeId);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(TIKTOK_CACHE_UPDATED_EVENT));
  }
}

function getVideoCardContainer(media: HTMLVideoElement): HTMLElement | null {
  const strict = media.closest(
    '[data-e2e="recipe-container"], [data-e2e="browse-video"], [data-e2e="feed-video"], [data-e2e="video-detail"], article'
  ) as HTMLElement | null;
  if (strict) return strict;

  let el = media.parentElement as HTMLElement | null;
  while (el && el !== document.body) {
    const rect = el.getBoundingClientRect();
    if (rect.height >= window.innerHeight * 0.7 && rect.width >= window.innerWidth * 0.5) {
      return el;
    }
    el = el.parentElement as HTMLElement | null;
  }
  return null;
}

function readAuthorFromContainer(container: HTMLElement | null): string {
  const authorLink = container?.querySelector('a[href^="/@"]') as HTMLAnchorElement | null;
  const fromHref = authorLink?.getAttribute('href')
    ? parseAuthorHandleFromHref(authorLink.getAttribute('href')!)
    : null;
  if (fromHref) return fromHref;

  const authorEl =
    (container?.querySelector('[data-e2e="video-author-uniqueid"]') as HTMLElement | null) ??
    (container?.querySelector('[data-e2e="browse-username"]') as HTMLElement | null);
  return authorEl?.textContent?.trim() ?? '';
}

function readDescFromContainer(container: HTMLElement | null): string {
  const descEl = container?.querySelector(
    '[data-e2e="browse-video-desc"], [data-e2e="video-desc"]'
  ) as HTMLElement | null;
  return descEl?.textContent?.trim() ?? '';
}

function pickSingleCandidate(
  candidates: TikTokFeedItem[],
  media: HTMLVideoElement,
  descPrefix: string
): string | null {
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0].url;

  const mediaDuration = Number.isFinite(media.duration) ? media.duration : null;
  if (mediaDuration !== null) {
    const durationMatches = candidates.filter(
      (item) => Math.abs(item.durationSec - mediaDuration) <= DURATION_TOLERANCE_SEC
    );
    if (durationMatches.length === 1) return durationMatches[0].url;
  }

  if (descPrefix) {
    const exactDescMatches = candidates.filter(
      (item) => normalizeDescPrefix(item.desc) === normalizeDescPrefix(descPrefix)
    );
    if (exactDescMatches.length === 1) return exactDescMatches[0].url;
  }

  return null;
}

function handleInterceptMessage(event: MessageEvent): void {
  if (event.source !== window) return;
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  const message = data as {
    source?: unknown;
    type?: unknown;
    nonce?: unknown;
    payload?: unknown;
  };
  if (
    message.source !== MESSAGE_SOURCE ||
    message.type !== MESSAGE_TYPE ||
    message.nonce !== bridgeNonce
  ) {
    return;
  }

  const items = parseTikTokApiItems(message.payload);
  upsertItems(items);
}

export function initTikTokApiIntercept(): void {
  if (messageListenerAttached) return;
  messageListenerAttached = true;
  bridgeNonce = generateBridgeNonce();
  window.addEventListener('message', handleInterceptMessage);

  const respondToNonceRequest = (): void => {
    window.dispatchEvent(new CustomEvent(TIKTOK_BRIDGE_NONCE_EVENT, { detail: bridgeNonce }));
  };
  window.addEventListener(TIKTOK_BRIDGE_NONCE_REQUEST_EVENT, respondToNonceRequest);
  // The MAIN-world hook may load before or after this isolated script. The
  // request/response event handles either order; this initial announcement
  // covers the usual case without delaying interception.
  respondToNonceRequest();
  debugLog('message listener attached (isolated world)');
}

export function getTikTokItemByAwemeId(awemeId: string): TikTokFeedItem | null {
  pruneCache();
  const entry = cacheByAwemeId.get(awemeId);
  if (!entry || entry.expiresAt <= Date.now()) return null;
  return entry.item;
}

export function resolveTikTokFeedUrl(
  media: HTMLVideoElement,
  options?: { awemeIdHint?: string | null }
): string | null {
  pruneCache();
  debugLog('resolve feed url, cache size', cacheByAwemeId.size);

  const awemeIdHint = options?.awemeIdHint?.trim();
  if (awemeIdHint) {
    const direct = getTikTokItemByAwemeId(awemeIdHint);
    if (direct) {
      debugLog('resolved via aweme_id hint', awemeIdHint);
      return direct.url;
    }
  }

  const container = getVideoCardContainer(media);
  const author = readAuthorFromContainer(container);
  const descPrefix = readDescFromContainer(container);

  const now = Date.now();
  const authorCandidates: TikTokFeedItem[] = [];
  const descCandidates: TikTokFeedItem[] = [];

  for (const entry of cacheByAwemeId.values()) {
    if (entry.expiresAt <= now) continue;
    const item = entry.item;
    if (author && normalizeUsername(item.uniqueId) === normalizeUsername(author)) {
      if (!descPrefix || descPrefixesMatch(descPrefix, item.desc)) {
        authorCandidates.push(item);
      }
    }
    if (descPrefix && descPrefixesMatch(descPrefix, item.desc)) {
      descCandidates.push(item);
    }
  }

  const authorMatch = pickSingleCandidate(authorCandidates, media, descPrefix);
  if (authorMatch) {
    debugLog('resolved via author match', author);
    return authorMatch;
  }

  if (descPrefix) {
    const descMatch = pickSingleCandidate(descCandidates, media, descPrefix);
    if (descMatch) {
      debugLog('resolved via desc-only match');
      return descMatch;
    }
  }

  debugLog('no feed url match', { author, descPrefix: descPrefix.slice(0, 40) });
  return null;
}
