import { describe, test, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { openDb } from '../../src/db/db.js';
import { RiotError, type RiotClient } from '../../src/riot/client.js';
import { loadConfig } from '../../src/config.js';
import { DEFAULT_FILTERS, type RiftEvent, type Registrant } from '../../src/domain/types.js';
import * as eventsRepo from '../../src/db/repos/events.js';
import * as storesRepo from '../../src/db/repos/stores.js';
import * as userRepo from '../../src/db/repos/users.js';
import { searchEvents, getEventFresh, findPlayers, playerEvents, type Ctx } from '../../src/services/events.js';
import { createWatch, pauseWatch, resumeWatch, deleteWatch, listWatches } from '../../src/services/watches.js';
import { markRegistered, unmarkRegistered, myEvents } from '../../src/services/registrations.js';
import { addFavourite, removeFavourite, listFavourites } from '../../src/services/favourites.js';
import { getSettings, updateSettings } from '../../src/services/settings.js';
import { invite, redeem, removeUser, listUsers } from '../../src/services/users.js';

vi.mock('../../src/log.js', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

const NOW = '2026-12-02T00:00:00.000Z';
const hrs = (h: number) => new Date(Date.parse(NOW) + h * 3600_000).toISOString();
const fixture = (n: string) => JSON.parse(readFileSync(new URL(`../fixtures/${n}.json`, import.meta.url), 'utf8')).data.competeTournaments[0];
const DETAIL_ID = '117670305495672479';

function mkEvent(id: string, over: Partial<RiftEvent> = {}): RiftEvent {
  return {
    id, regionId: 'sg', storeId: 's1', storeName: 'Store One', name: `Event ${id}`, startsAt: hrs(48),
    type: 'NEXUS_NIGHT', format: 'CONSTRUCTED', playerFormat: 'SINGLES', capacity: 16, waitlistCapacity: 4,
    registered: 3, waitlisted: 0, feeMinor: 1000, currency: 'SGD', pricing: 'PAID', address: null, city: 'Singapore',
    lat: 1.3, lng: 103.8, country: 'SG', regPolicy: null, detailFetchedAt: null, ...over,
  };
}

let now = NOW;
let detailFn: ReturnType<typeof vi.fn>;
let ctx: Ctx;

beforeEach(() => {
  now = NOW;
  detailFn = vi.fn(async () => fixture('detail-closed'));
  const config = loadConfig({ TELEGRAM_BOT_TOKEN: 't', ADMIN_TELEGRAM_ID: '1' } as NodeJS.ProcessEnv);
  const db = openDb(':memory:');
  ctx = { db, riot: { detail: detailFn } as unknown as RiotClient, config, now: () => now };
  storesRepo.upsertStores(db, [{ id: 's1', regionId: 'sg', name: 'Store One', address: null, city: null, lat: null, lng: null }]);
  userRepo.addUser(db, 7, 'u7');
});
const seed = (...es: RiftEvent[]) => eventsRepo.upsertEvents(ctx.db, es, NOW);

describe('watches', () => {
  test('createWatch enforces 25-watch limit', () => {
    for (let i = 0; i < 25; i++) expect(createWatch(ctx, 7, { kind: 'new_events' }).ok).toBe(true);
    expect(createWatch(ctx, 7, { kind: 'new_events' })).toEqual({ ok: false, reason: 'limit' });
  });
  test('resumeWatch enforces the limit, paused watches do not count', () => {
    const ids: number[] = [];
    for (let i = 0; i < 25; i++) { const r = createWatch(ctx, 7, { kind: 'new_events' }); if (r.ok) ids.push(r.watch.id); }
    expect(pauseWatch(ctx, 7, ids[0])).toBe(true);
    expect(createWatch(ctx, 7, { kind: 'new_events' }).ok).toBe(true);
    expect(resumeWatch(ctx, 7, ids[0])).toEqual({ ok: false, reason: 'limit' });
    expect(deleteWatch(ctx, 7, ids[1])).toBe(true);
    expect(resumeWatch(ctx, 7, ids[0])).toEqual({ ok: true });
    expect(resumeWatch(ctx, 7, 9999)).toEqual({ ok: false, reason: 'not_found' });
    expect(listWatches(ctx, 7).find((w) => w.id === ids[0])!.paused).toBe(false);
  });
  test('createWatch(new_events) baselines existing events', () => {
    seed(mkEvent('a'), mkEvent('b'));
    const r = createWatch(ctx, 7, { kind: 'new_events', filters: DEFAULT_FILTERS });
    if (!r.ok) throw new Error('expected ok');
    const base = ctx.db.prepare('SELECT event_id FROM watch_baseline WHERE watch_id = ? ORDER BY event_id').all(r.watch.id);
    expect(base).toEqual([{ event_id: 'a' }, { event_id: 'b' }]);
  });
  test('createWatch(new_events) ignores the search window: watches cover all upcoming dates', () => {
    for (const when of [{ preset: '14d' as const }, { preset: 'weekend' as const }, { from: hrs(0), to: hrs(24) }]) {
      const r = createWatch(ctx, 7, { kind: 'new_events', filters: { ...DEFAULT_FILTERS, reg: 'open', when } });
      if (!r.ok) throw new Error('expected ok');
      expect(r.watch.filters).toEqual({ ...DEFAULT_FILTERS, reg: 'open', when: { preset: 'all' } });
    }
    const d = createWatch(ctx, 7, { kind: 'new_events' });
    if (!d.ok) throw new Error('expected ok');
    expect(d.watch.filters!.when).toEqual({ preset: 'all' });
  });
  test('createWatch(new_events) rejects a player filter (player watches are out of scope)', () => {
    expect(createWatch(ctx, 7, { kind: 'new_events', filters: { ...DEFAULT_FILTERS, playerId: 'p1' } })).toEqual({ ok: false, reason: 'invalid' });
    expect(listWatches(ctx, 7)).toEqual([]);
  });
  test('createWatch(spot) rejects non-full event, accepts full', () => {
    seed(mkEvent('open'), mkEvent('full', { registered: 16 }));
    expect(createWatch(ctx, 7, { kind: 'spot', eventId: 'open' })).toEqual({ ok: false, reason: 'invalid' });
    expect(createWatch(ctx, 7, { kind: 'spot', eventId: 'nope' })).toEqual({ ok: false, reason: 'invalid' });
    expect(createWatch(ctx, 7, { kind: 'spot', eventId: 'full' }).ok).toBe(true);
  });
  test('createWatch(reg_open) requires CLOSED registration', () => {
    seed(mkEvent('o', { regPolicy: 'OPEN' }), mkEvent('c', { regPolicy: 'CLOSED' }));
    expect(createWatch(ctx, 7, { kind: 'reg_open', eventId: 'o' })).toEqual({ ok: false, reason: 'invalid' });
    expect(createWatch(ctx, 7, { kind: 'reg_open', eventId: 'c' }).ok).toBe(true);
  });
});

describe('registrations', () => {
  test('markRegistered removes the spot watch for that event', () => {
    seed(mkEvent('full', { registered: 16 }), mkEvent('other', { registered: 16 }));
    createWatch(ctx, 7, { kind: 'spot', eventId: 'full' });
    createWatch(ctx, 7, { kind: 'spot', eventId: 'other' });
    expect(markRegistered(ctx, 7, 'full')).toBe(true);
    expect(listWatches(ctx, 7).map((w) => w.eventId)).toEqual(['other']);
    expect(myEvents(ctx, 7).map((e) => e.id)).toEqual(['full']);
    unmarkRegistered(ctx, 7, 'full');
    expect(myEvents(ctx, 7)).toEqual([]);
    expect(markRegistered(ctx, 7, 'ghost')).toBe(false);
  });
  test('myEvents hides events that started more than 6h ago', () => {
    seed(mkEvent('recent', { startsAt: hrs(-5) }), mkEvent('old', { startsAt: hrs(-7) }));
    markRegistered(ctx, 7, 'recent'); markRegistered(ctx, 7, 'old');
    expect(myEvents(ctx, 7).map((e) => e.id)).toEqual(['recent']);
  });
});

describe('events', () => {
  test('getEventFresh refreshes when older than 5 min and falls back on Riot error', async () => {
    seed(mkEvent(DETAIL_ID));
    const first = await getEventFresh(ctx, DETAIL_ID);
    expect(detailFn).toHaveBeenCalledTimes(1);
    expect(first!.detail).not.toBeNull();
    expect(first!.asOf).toBe(NOW);
    expect(first!.event.regPolicy).toBe('CLOSED');

    now = hrs(0.05); // 3 min later: fresh
    await getEventFresh(ctx, DETAIL_ID);
    expect(detailFn).toHaveBeenCalledTimes(1);

    now = hrs(0.1); // 6 min later: stale, Riot fails
    detailFn.mockRejectedValueOnce(new RiotError('network', 'boom'));
    const stale = await getEventFresh(ctx, DETAIL_ID);
    expect(detailFn).toHaveBeenCalledTimes(2);
    expect(stale!.asOf).toBe(NOW);
    expect(stale!.detail).not.toBeNull();

    detailFn.mockResolvedValueOnce(fixture('detail-closed'));
    const refreshed = await getEventFresh(ctx, DETAIL_ID);
    expect(refreshed!.asOf).toBe(now);
  });
  test('getEventFresh returns null for unknown id and survives Riot failure with no stored detail', async () => {
    expect(await getEventFresh(ctx, 'nope')).toBeNull();
    seed(mkEvent('x'));
    detailFn.mockRejectedValueOnce(new RiotError('http', 'HTTP 500', 500));
    const r = await getEventFresh(ctx, 'x');
    expect(r).toMatchObject({ detail: null, asOf: null });
  });
  test('getEventFresh serves stored data after 6 s; the slow refresh still lands in the DB', async () => {
    vi.useFakeTimers();
    try {
      seed(mkEvent(DETAIL_ID));
      let resolve!: (v: unknown) => void;
      detailFn.mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
      const p = getEventFresh(ctx, DETAIL_ID);
      let done = false;
      void p.then(() => { done = true; });
      await vi.advanceTimersByTimeAsync(5_999);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const r = await p;
      expect(r).toMatchObject({ detail: null, asOf: null });
      expect(r!.event.regPolicy).toBeNull();
      resolve(fixture('detail-closed'));
      await vi.advanceTimersByTimeAsync(0);
      expect(eventsRepo.getEvent(ctx.db, DETAIL_ID)!.regPolicy).toBe('CLOSED');
    } finally {
      vi.useRealTimers();
    }
  });
  test("searchEvents with playerId returns only that player's events", async () => {
    seed(mkEvent(DETAIL_ID, { startsAt: hrs(30) }), mkEvent('b', { startsAt: hrs(24) }), mkEvent('c', { startsAt: hrs(10) }));
    await getEventFresh(ctx, DETAIL_ID);
    const reg = ctx.db.prepare('SELECT player_id FROM event_registrants WHERE event_id = ? LIMIT 1').get(DETAIL_ID) as { player_id: string };
    expect(searchEvents(ctx, DEFAULT_FILTERS).map((e) => e.id)).toEqual(['c', 'b', DETAIL_ID]);
    expect(searchEvents(ctx, { ...DEFAULT_FILTERS, playerId: reg.player_id }).map((e) => e.id)).toEqual([DETAIL_ID]);
    const p = ctx.db.prepare('SELECT display_name n FROM players WHERE id = ?').get(reg.player_id) as { n: string };
    expect(findPlayers(ctx, p.n).some((h) => h.playerId === reg.player_id)).toBe(true);
    expect(playerEvents(ctx, reg.player_id).map((r) => r.event.id)).toEqual([DETAIL_ID]);
  });
});

describe('favourites, settings, users', () => {
  test('favourites', () => {
    addFavourite(ctx, 7, 's1'); addFavourite(ctx, 7, 's1');
    expect(listFavourites(ctx, 7)).toEqual(['s1']);
    removeFavourite(ctx, 7, 's1');
    expect(listFavourites(ctx, 7)).toEqual([]);
  });
  test('updateSettings merges quiet hours', () => {
    expect(getSettings(ctx, 7).reminders).toBe('both');
    updateSettings(ctx, 7, { reminders: 'day', quiet: { enabled: true } as never });
    expect(getSettings(ctx, 7)).toMatchObject({ reminders: 'day', quiet: { enabled: true, start: '23:00', end: '08:00' } });
  });
  test('invite / redeem / remove', () => {
    const code = invite(ctx);
    expect(redeem(ctx, code, 99, 'Alice')).toBe(true);
    expect(redeem(ctx, code, 100, 'Bob')).toBe(false);
    expect(listUsers(ctx).find((u) => u.tgId === 99)?.name).toBe('Alice');
    removeUser(ctx, 99);
    expect(listUsers(ctx).some((u) => u.tgId === 99)).toBe(false);
  });
});
