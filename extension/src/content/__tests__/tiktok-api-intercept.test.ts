import { describe, expect, it, vi } from 'vitest';
import {
  getTikTokItemByAwemeId,
  initTikTokApiIntercept,
  parseAuthorHandleFromHref,
  parseTikTokApiItems,
  seedTikTokFeedCache,
  TIKTOK_BRIDGE_NONCE_EVENT
} from '../tiktok-api-intercept';

describe('parseTikTokApiItems', () => {
  it('parses camelCase itemList payloads', () => {
    const items = parseTikTokApiItems({
      itemList: [
        {
          aweme_id: '7123456789012345678',
          desc: 'Dancing in the kitchen tonight',
          author: { uniqueId: 'chef_dance' },
          video: { duration: 15200 }
        }
      ]
    });

    expect(items).toEqual([
      {
        awemeId: '7123456789012345678',
        uniqueId: 'chef_dance',
        desc: 'Dancing in the kitchen tonight',
        durationSec: 15.2,
        url: 'https://www.tiktok.com/@chef_dance/video/7123456789012345678'
      }
    ]);
  });

  it('parses snake_case item_list payloads', () => {
    const items = parseTikTokApiItems({
      item_list: [
        {
          id: '7987654321098765432',
          description: 'Late night coding session',
          author: { unique_id: 'dev_life' },
          duration: 42
        }
      ]
    });

    expect(items).toEqual([
      {
        awemeId: '7987654321098765432',
        uniqueId: 'dev_life',
        desc: 'Late night coding session',
        durationSec: 42,
        url: 'https://www.tiktok.com/@dev_life/video/7987654321098765432'
      }
    ]);
  });

  it('parses mixed field names and skips invalid entries', () => {
    const items = parseTikTokApiItems({
      items: [
        {
          awemeId: '7000000000000000001',
          desc: 'Valid clip',
          author: { uniqueId: 'valid_user' },
          video: { duration: 8 }
        },
        {
          aweme_id: 'not-a-number',
          desc: 'Broken id',
          author: { uniqueId: 'broken' }
        },
        {
          aweme_id: '7000000000000000002',
          desc: 'Missing author'
        },
        'not-an-object'
      ]
    });

    expect(items).toEqual([
      {
        awemeId: '7000000000000000001',
        uniqueId: 'valid_user',
        desc: 'Valid clip',
        durationSec: 8,
        url: 'https://www.tiktok.com/@valid_user/video/7000000000000000001'
      }
    ]);
  });

  it('returns an empty array for non-object payloads', () => {
    expect(parseTikTokApiItems(null)).toEqual([]);
    expect(parseTikTokApiItems('bad')).toEqual([]);
    expect(parseTikTokApiItems({})).toEqual([]);
  });
});

describe('parseAuthorHandleFromHref', () => {
  it('extracts handle from profile links', () => {
    expect(parseAuthorHandleFromHref('/@chef_dance')).toBe('chef_dance');
    expect(parseAuthorHandleFromHref('https://www.tiktok.com/@dev.life')).toBe('dev.life');
  });

  it('returns null for non-profile links', () => {
    expect(parseAuthorHandleFromHref('/foryou')).toBeNull();
    expect(parseAuthorHandleFromHref('')).toBeNull();
  });
});

describe('getTikTokItemByAwemeId', () => {
  it('returns cached item after seeding feed cache', () => {
    const items = parseTikTokApiItems({
      item_list: [
        {
          aweme_id: '7123456789012345678',
          desc: 'Cached clip',
          author: { unique_id: 'cached_user' },
          video: { duration: 10 }
        }
      ]
    });

    seedTikTokFeedCache(items);

    const item = getTikTokItemByAwemeId('7123456789012345678');
    expect(item?.url).toBe('https://www.tiktok.com/@cached_user/video/7123456789012345678');
    expect(item?.uniqueId).toBe('cached_user');
  });
});

describe('TikTok MAIN-world bridge authentication', () => {
  it('ignores a postMessage without the per-page nonce', () => {
    const pageWindow = new EventTarget();
    let nonce = '';
    pageWindow.addEventListener(TIKTOK_BRIDGE_NONCE_EVENT, (event) => {
      nonce = (event as CustomEvent<string>).detail;
    });
    vi.stubGlobal('window', pageWindow);

    initTikTokApiIntercept();

    const message = new Event('message') as MessageEvent;
    Object.defineProperties(message, {
      source: { value: pageWindow },
      data: {
        value: {
          source: 'odin-tiktok-intercept',
          type: 'ODIN_TIKTOK_ITEMS',
          payload: {
            itemList: [
              {
                aweme_id: '7999999999999999999',
                desc: 'Unauthenticated payload',
                author: { uniqueId: 'attacker' }
              }
            ]
          }
        }
      }
    });
    pageWindow.dispatchEvent(message);

    expect(nonce).toBeTruthy();
    expect(getTikTokItemByAwemeId('7999999999999999999')).toBeNull();

    vi.unstubAllGlobals();
  });
});
