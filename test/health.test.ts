import { describe, it, expect } from 'vitest';
import { openDb } from '../src/db/db.js';
import { kvSet } from '../src/db/repos/kv.js';
import { checkHealth } from '../src/health.js';

const NOW = '2026-12-02T10:00:00.000Z';
const minsAgo = (m: number) => new Date(Date.parse(NOW) - m * 60_000).toISOString();

describe('checkHealth', () => {
  it('is healthy when the last success was 10 minutes ago', () => {
    const db = openDb(':memory:');
    kvSet(db, 'process:startedAt', minsAgo(300));
    kvSet(db, 'sweep:lastSuccessAt', minsAgo(10));
    expect(checkHealth(db, NOW)).toBe(true);
  });
  it('is unhealthy when the last success was 50 minutes ago', () => {
    const db = openDb(':memory:');
    kvSet(db, 'process:startedAt', minsAgo(300));
    kvSet(db, 'sweep:lastSuccessAt', minsAgo(50));
    expect(checkHealth(db, NOW)).toBe(false);
  });
  it('is healthy in the startup grace period with no success yet', () => {
    const db = openDb(':memory:');
    kvSet(db, 'process:startedAt', minsAgo(5));
    expect(checkHealth(db, NOW)).toBe(true);
  });
  it('is unhealthy with no success once the grace period is over', () => {
    const db = openDb(':memory:');
    kvSet(db, 'process:startedAt', minsAgo(30));
    expect(checkHealth(db, NOW)).toBe(false);
  });
  it('is unhealthy with neither a success nor a start time', () => {
    expect(checkHealth(openDb(':memory:'), NOW)).toBe(false);
  });
});
