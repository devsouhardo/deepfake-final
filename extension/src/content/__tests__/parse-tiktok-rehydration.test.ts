import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseTikTokRehydrationViewCount } from '../platforms';

function stubRehydrationScript(json: unknown): void {
  vi.stubGlobal('document', {
    querySelector: vi.fn((selector: string) =>
      selector === '#__UNIVERSAL_DATA_FOR_REHYDRATION__'
        ? { textContent: JSON.stringify(json) }
        : null
    )
  });
}

describe('parseTikTokRehydrationViewCount (#171)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads stats.playCount for the matching video id', () => {
    stubRehydrationScript({
      __DEFAULT_SCOPE__: {
        'webapp.video-detail': {
          itemInfo: { itemStruct: { id: 'video-1', stats: { playCount: 250000 } } }
        }
      }
    });

    expect(parseTikTokRehydrationViewCount('video-1')).toBe(250000);
  });

  it('returns null when the blob is for a different video id', () => {
    stubRehydrationScript({
      __DEFAULT_SCOPE__: {
        'webapp.video-detail': {
          itemInfo: { itemStruct: { id: 'video-2', stats: { playCount: 999 } } }
        }
      }
    });

    expect(parseTikTokRehydrationViewCount('video-other')).toBeNull();
  });

  it('returns null when the script tag or JSON is missing/malformed', () => {
    vi.stubGlobal('document', { querySelector: vi.fn(() => null) });
    expect(parseTikTokRehydrationViewCount('video-3')).toBeNull();

    vi.stubGlobal('document', {
      querySelector: vi.fn(() => ({ textContent: 'not json' }))
    });
    expect(parseTikTokRehydrationViewCount('video-4')).toBeNull();
  });
});
