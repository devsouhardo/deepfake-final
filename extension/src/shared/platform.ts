import type { Platform } from './types';

export const PLATFORM_MATCHES: string[] = [
  'https://x.com/*',
  'https://twitter.com/*',
  'https://www.youtube.com/*',
  'https://youtube.com/*',
  'https://m.youtube.com/*',
  'https://www.tiktok.com/*',
  'https://tiktok.com/*',
  'https://m.tiktok.com/*'
];

// The one host list. Adding a host means adding a line here and nothing else.
const HOST_PLATFORM: Record<string, Platform> = {
  'x.com': 'twitter',
  'www.x.com': 'twitter',
  'twitter.com': 'twitter',
  'www.twitter.com': 'twitter',
  'youtube.com': 'youtube',
  'www.youtube.com': 'youtube',
  'm.youtube.com': 'youtube',
  'youtu.be': 'youtube',
  'tiktok.com': 'tiktok',
  'www.tiktok.com': 'tiktok',
  'm.tiktok.com': 'tiktok'
};

const PLATFORM_LABEL: Record<string, string> = {
  youtube: 'YouTube',
  twitter: 'Twitter / X',
  tiktok: 'TikTok'
};

export function buildVideoUuid(platform: Platform, videoId: string): string {
  return `${platform}:${videoId}`;
}

export function isSupportedVideoHost(hostname: string): boolean {
  return hostname.toLowerCase() in HOST_PLATFORM;
}

export function isSupportedVideoPageUrl(raw: string): boolean {
  try {
    return isSupportedVideoHost(new URL(raw).hostname);
  } catch {
    return false;
  }
}

export function platformDisplayName(platform: Platform): string {
  return PLATFORM_LABEL[platform] ?? platform;
}

export function platformLabelFromUuid(videoUuid: string, platformName: string | null): string {
  if (platformName) {
    return platformName;
  }
  const prefix = videoUuid.split(':')[0]?.toLowerCase();
  return PLATFORM_LABEL[prefix ?? ''] ?? prefix ?? 'Video';
}
