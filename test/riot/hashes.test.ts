import { describe, test, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { openDb } from '../../src/db/db.js';
import { kvGet } from '../../src/db/repos/kv.js';
vi.mock('../../src/log.js', () => ({ log: { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} } }));
import { discoverHashes, HashStore, makeOnHashRejected, DEFAULT_HASHES, EVENTS_PAGE } from '../../src/riot/hashes.js';

const fx = (n: string) => readFileSync(new URL(`../fixtures/hash/${n}`, import.meta.url), 'utf8');
const FILES: Record<string, string> = {
  [EVENTS_PAGE]: fx('page.html'),
  'https://events.playriftbound.com/_next/static/chunks/chunk-a.js': fx('chunk-a.js'),
  'https://events.playriftbound.com/_next/static/chunks/manifest-chunk-b.js': fx('chunk-b.js'),
};
const fakeFetch = vi.fn(async (url: string) => {
  const t = FILES[url];
  if (t === undefined) throw new Error(`404 ${url}`);
  return t;
});
const SEARCH = '1f'.repeat(32);
const DETAIL = '2e'.repeat(32);

describe('discoverHashes', () => {
  test('finds manifest through a nested chunk reference', async () => {
    const h = await discoverHashes(fakeFetch);
    expect(h.CompeteTournamentSearch).toBe(SEARCH);
    expect(h.GetCompeteTournamentForRiftboundPlayer).toBe(DETAIL);
  });

  test('stops after maxChunks and returns {}', async () => {
    const f = vi.fn(fakeFetch);
    const h = await discoverHashes(f, { maxChunks: 1 });
    expect(h).toEqual({});
    // page + at most one chunk
    expect(f).toHaveBeenCalledTimes(2);
  });

  test('returns {} when no chunk holds the manifest', async () => {
    const f = async (u: string) => (u === EVENTS_PAGE ? '<html></html>' : '');
    expect(await discoverHashes(f)).toEqual({});
  });
});

describe('HashStore', () => {
  test('falls back to bundled defaults, prefers stored values', () => {
    const db = openDb(':memory:');
    const s = new HashStore(db);
    expect(s.get('CompeteTournamentSearch')).toBe(DEFAULT_HASHES.CompeteTournamentSearch);
    s.set('CompeteTournamentSearch', SEARCH);
    expect(s.get('CompeteTournamentSearch')).toBe(SEARCH);
    expect(kvGet(db, 'hash:CompeteTournamentSearch')).toBe(SEARCH);
    expect(s.get('GetCompeteTournamentForRiftboundPlayer')).toBe(DEFAULT_HASHES.GetCompeteTournamentForRiftboundPlayer);
  });
});

describe('makeOnHashRejected', () => {
  test('recovers, saves both hashes, notifies, and throttles to once per 10 minutes', async () => {
    const db = openDb(':memory:');
    let now = 1_000_000;
    const f = vi.fn(fakeFetch);
    const notify = vi.fn(async () => {});
    const h = makeOnHashRejected(db, { fetchText: f }, notify, () => now);

    expect(await h('CompeteTournamentSearch')).toBe(SEARCH);
    expect(kvGet(db, 'hash:GetCompeteTournamentForRiftboundPlayer')).toBe(DETAIL);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toContain('hash rotated, recovered');
    const calls = f.mock.calls.length;

    // Within the window: no new crawl; other op gets its already-discovered hash, once.
    now += 60_000;
    expect(await h('GetCompeteTournamentForRiftboundPlayer')).toBe(DETAIL);
    expect(await h('CompeteTournamentSearch')).toBeNull();
    expect(f.mock.calls.length).toBe(calls);

    now += 10 * 60_000;
    await h('CompeteTournamentSearch');
    expect(f.mock.calls.length).toBeGreaterThan(calls);
  });

  test('notifies on failure and returns null', async () => {
    const db = openDb(':memory:');
    const notify = vi.fn(async () => {});
    const h = makeOnHashRejected(db, { fetchText: async () => { throw new Error('boom'); } }, notify, () => 5);
    expect(await h('CompeteTournamentSearch')).toBeNull();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toContain('hash rotation: recovery failed');
  });
});
