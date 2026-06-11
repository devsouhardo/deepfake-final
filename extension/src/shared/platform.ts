import type { Platform } from './types';

const SUPPORTED_VIDEO_HOSTS = new Set([
  'x.com',
  'www.x.com',
  'twitter.com',
  'www.twitter.com',
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtu.be',
  'tiktok.com',
  'www.tiktok.com',
  'm.tiktok.com'
]);

export function buildVideoUuid(platform: Platform, videoId: string): string {
  return `${platform}:${videoId}`;
}

export function isSupportedVideoHost(hostname: string): boolean {
  return SUPPORTED_VIDEO_HOSTS.has(hostname.toLowerCase());
}

export function isSupportedVideoPageUrl(raw: string): boolean {
  try {
    return isSupportedVideoHost(new URL(raw).hostname);
  } catch {
    return false;
  }
}

export function inferPlatformFromUrls(...candidateUrls: string[]): Platform {
  for (const raw of candidateUrls) {
    try {
      const host = new URL(raw).hostname.toLowerCase();
      if (host === 'x.com' || host === 'www.x.com' || host === 'twitter.com' || host === 'www.twitter.com') {
        return 'twitter';
      }
      if (host === 'tiktok.com' || host === 'www.tiktok.com' || host === 'm.tiktok.com') {
        return 'tiktok';
      }
      if (
        host === 'youtube.com' ||
        host === 'www.youtube.com' ||
        host === 'm.youtube.com' ||
        host === 'youtu.be'
      ) {
        return 'youtube';
      }
    } catch {
      // Ignore invalid URLs.
    }
  }
  return 'youtube';
}

export function platformDisplayName(platform: Platform): string {
  if (platform === 'youtube') return 'YouTube';
  if (platform === 'twitter') return 'Twitter / X';
  return 'TikTok';
}

export function platformLabelFromUuid(videoUuid: string, platformName: string | null): string {
  if (platformName) {
    return platformName;
  }
  const prefix = videoUuid.split(':')[0]?.toLowerCase();
  if (prefix === 'youtube') return 'YouTube';
  if (prefix === 'twitter') return 'Twitter / X';
  if (prefix === 'tiktok') return 'TikTok';
  return prefix ?? 'Video';
}
