import { test, expect } from 'vitest';
import { sgtDayKey, formatSgt, toSgt, SGT } from '../src/time.js';

test('sgtDayKey crosses UTC midnight correctly', () => {
  expect(sgtDayKey('2026-12-04T17:00:00Z')).toBe('2026-12-05');
  expect(formatSgt('2026-12-02T11:30:00Z')).toBe('Wed 2 Dec 7:30PM');
});

test('toSgt returns a DateTime in Asia/Singapore', () => {
  expect(SGT).toBe('Asia/Singapore');
  expect(toSgt('2026-12-02T16:00:00Z').hour).toBe(0);
  expect(formatSgt('2026-12-02T11:30:00Z', 'HH:mm')).toBe('19:30');
});
