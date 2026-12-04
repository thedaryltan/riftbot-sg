import { describe, test, expect } from 'vitest';
import { clip, truncateSafe } from '../src/text.js';

const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe('truncateSafe', () => {
  test('never ends on half a surrogate pair, and stays within maxUnits', () => {
    const s = 'ab😀cd';
    expect(truncateSafe(s, 3)).toBe('ab'); // the cut lands inside 😀: drop the whole emoji
    expect(truncateSafe(s, 4)).toBe('ab😀');
    expect(truncateSafe(s, 99)).toBe(s);
    expect(truncateSafe(s, 0)).toBe('');
  });
  test('every cut of an emoji-heavy string is valid', () => {
    const s = '😀a🎉🃏b'.repeat(20);
    for (let n = 0; n <= s.length; n++) {
      const t = truncateSafe(s, n);
      expect(t.length).toBeLessThanOrEqual(n);
      expect(t).not.toMatch(LONE);
    }
  });
});

describe('clip', () => {
  test('counts UTF-16 units (Telegram limits), adds an ellipsis, and never splits an emoji', () => {
    expect(clip('abc', 3)).toBe('abc');
    expect(clip('abcd', 3)).toBe('ab…');
    expect(clip('a😀bc', 3)).toBe('a…');
    const s = '🎉'.repeat(3000); // 6000 units
    const c = clip(s, 4096);
    expect(c.length).toBeLessThanOrEqual(4096);
    expect(c).not.toMatch(LONE);
    expect(c.endsWith('…')).toBe(true);
  });
});
