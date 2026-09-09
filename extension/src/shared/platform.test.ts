import { describe, expect, it } from 'vitest';
import {
  isSupportedVideoHost,
  isSupportedVideoPageUrl,
  platformDisplayName,
  platformLabelFromUuid
} from './platform';

const HOSTS = [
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
];

describe('platform', () => {
  it('accepts every supported host, case-insensitively', () => {
    for (const host of HOSTS) {
      expect(isSupportedVideoHost(host)).toBe(true);
      expect(isSupportedVideoHost(host.toUpperCase())).toBe(true);
      expect(isSupportedVideoPageUrl(`https://${host}/watch?v=abc`)).toBe(true);
    }
  });

  it('rejects unsupported hosts and unparseable urls', () => {
    expect(isSupportedVideoHost('m.twitter.com')).toBe(false);
    expect(isSupportedVideoHost('example.com')).toBe(false);
    expect(isSupportedVideoPageUrl('not a url')).toBe(false);
  });

  it('labels each platform', () => {
    expect(platformDisplayName('youtube')).toBe('YouTube');
    expect(platformDisplayName('twitter')).toBe('Twitter / X');
    expect(platformDisplayName('tiktok')).toBe('TikTok');
  });

  it('derives a label from a uuid prefix, preferring an explicit name', () => {
    expect(platformLabelFromUuid('youtube:abc', null)).toBe('YouTube');
    expect(platformLabelFromUuid('TWITTER:abc', null)).toBe('Twitter / X');
    expect(platformLabelFromUuid('tiktok:abc', null)).toBe('TikTok');
    expect(platformLabelFromUuid('youtube:abc', 'Custom')).toBe('Custom');
    expect(platformLabelFromUuid('vimeo:abc', null)).toBe('vimeo');
    expect(platformLabelFromUuid('', null)).toBe('');
  });
});
