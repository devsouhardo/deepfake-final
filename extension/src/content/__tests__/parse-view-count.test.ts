import { describe, expect, it } from 'vitest';
import { parseViewCountText } from '../platforms';

describe('parseViewCountText (#171)', () => {
  it('parses plain and comma-grouped digits', () => {
    expect(parseViewCountText('123456')).toBe(123456);
    expect(parseViewCountText('12,345 views')).toBe(12345);
  });

  it('parses abbreviated counts', () => {
    expect(parseViewCountText('1.2M views')).toBe(1_200_000);
    expect(parseViewCountText('500K')).toBe(500_000);
    expect(parseViewCountText('2.5B')).toBe(2_500_000_000);
  });

  it('returns null for missing or unparseable text', () => {
    expect(parseViewCountText(null)).toBeNull();
    expect(parseViewCountText(undefined)).toBeNull();
    expect(parseViewCountText('')).toBeNull();
    expect(parseViewCountText('no count here')).toBeNull();
  });
});
