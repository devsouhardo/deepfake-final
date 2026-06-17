import type { Platform } from '../shared/types';
import { getActiveAdapter } from './platforms';
import { contentStore } from './content-state';
import type { MediaElement } from './content-types';

export function hasChromeStorageApi(): boolean {
  return (
    typeof chrome !== 'undefined' &&
    typeof chrome.storage !== 'undefined' &&
    typeof chrome.storage.sync?.get === 'function' &&
    typeof chrome.storage.local?.get === 'function' &&
    typeof chrome.storage.onChanged !== 'undefined'
  );
}

export function hasChromeRuntimeApi(): boolean {
  return (
    typeof chrome !== 'undefined' &&
    typeof chrome.runtime !== 'undefined' &&
    typeof chrome.runtime.id === 'string'
  );
}

export function isMediaVisible(media: MediaElement): boolean {
  return media.isConnected && isCandidate(media) && isOnScreen(media);
}

export function isCandidate(media: MediaElement): boolean {
  const rect = media.getBoundingClientRect();
  return rect.width >= 48 && rect.height >= 48;
}

export function isOnScreen(media: MediaElement): boolean {
  const rect = media.getBoundingClientRect();
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.bottom > 0 &&
    rect.right > 0 &&
    rect.top < window.innerHeight &&
    rect.left < window.innerWidth
  );
}

export function getMediaUrl(media: MediaElement): string | null {
  const activeUrl = media.currentSrc || media.src;

  if (media instanceof HTMLVideoElement) {
    if (!activeUrl) {
      const sourceTag = media.querySelector('source');
      return sourceTag?.src || media.poster || null;
    }
  }

  return activeUrl || null;
}

export function getMediaContentIdentity(media: MediaElement): string {
  const mediaUrl = normalizeUrl(getMediaUrl(media) ?? '');
  const extracted = extractContentData(media)?.url ?? '';
  const pageUrl = normalizeUrl(window.location.href);
  return `${media.tagName.toLowerCase()}|${mediaUrl}|${extracted}|${pageUrl}`;
}

export function isFeedScrollPage(): boolean {
  return getActiveAdapter()?.isFeedScrollPage() ?? false;
}

export function isMainVideoPage(): boolean {
  return getActiveAdapter()?.isMainVideoPage() ?? false;
}

export function findMainPlayerVideoElement(): HTMLVideoElement | null {
  return getActiveAdapter()?.findMainVideoElement() ?? null;
}

export function isFeedScrollVideo(media: MediaElement): media is HTMLVideoElement {
  if (!(media instanceof HTMLVideoElement)) return false;
  const adapter = getActiveAdapter();
  if (!adapter || !adapter.isFeedScrollPage()) return false;
  const extracted = extractContentData(media);
  return extracted?.platform === adapter.key;
}

export function currentPageVideoId(): string | null {
  return getActiveAdapter()?.videoIdFromUrl(window.location.href) ?? null;
}

export function isPrimaryFeedVideo(media: MediaElement): boolean {
  const adapter = getActiveAdapter();
  if (!adapter?.isFeedScrollPage()) {
    return true;
  }
  if (!(media instanceof HTMLVideoElement)) {
    return false;
  }
  return adapter.findVisibleFeedVideo() === media;
}

/** Seekbar markers follow the visible feed video, not stale capture session state. */
export function resolveSeekbarVideoId(): string | null {
  const adapter = getActiveAdapter();
  if (!adapter) {
    return null;
  }

  const pageId = currentPageVideoId();
  if (pageId) {
    return pageId;
  }

  if (adapter.isFeedScrollPage()) {
    const visible = adapter.findVisibleFeedVideo();
    if (!visible) {
      return null;
    }
    return adapter.extractMetadata(visible)?.video_id ?? null;
  }

  return null;
}

export function normalizeUrl(raw: string): string {
  try {
    const u = new URL(raw, window.location.href);
    u.hash = '';
    return u.toString();
  } catch {
    return raw;
  }
}

export function extractContentData(
  media: MediaElement,
  pointerTarget: Element | null = contentStore.lastPointerTarget
): { url: string; platform: Platform } | null {
  const adapter = getActiveAdapter();
  if (!adapter) {
    return null;
  }
  const url = adapter.extractContentUrl(media, pointerTarget);
  if (!url) {
    return null;
  }
  return { url, platform: adapter.key };
}
