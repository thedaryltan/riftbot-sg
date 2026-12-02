import { describe, expect, test } from 'vitest';
import { encodeCb, decodeCb } from '../../src/bot/callbacks.js';

describe('callbacks', () => {
  test('all callback data ≤ 64 bytes', () => {
    expect(Buffer.byteLength(encodeCb('pl', '019ffd01-5760-75a4-8ddb-bb3705490b5b', 99))).toBeLessThanOrEqual(64);
    expect(Buffer.byteLength(encodeCb('wa', 'del', 99999))).toBeLessThanOrEqual(64);
    expect(() => encodeCb('x', 'a'.repeat(70))).toThrow();
  });
  test('round trips', () => {
    expect(decodeCb(encodeCb('r', 'abc', 2))).toEqual({ route: 'r', args: ['abc', '2'] });
    expect(decodeCb('home')).toEqual({ route: 'home', args: [] });
  });
  test('rejects ":" inside an element', () => {
    expect(() => encodeCb('e', 'a:b')).toThrow();
  });
});
