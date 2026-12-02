import { describe, test, expect, beforeEach } from 'vitest';
import { openDb, type Db } from '../../src/db/db.js';
import type { RiftEvent, EventDetail, Registrant } from '../../src/domain/types.js';
import { DEFAULT_FILTERS } from '../../src/domain/types.js';
import * as ev from '../../src/db/repos/events.js';
import * as stores from '../../src/db/repos/stores.js';
import * as players from '../../src/db/repos/players.js';
import * as users from '../../src/db/repos/users.js';
import * as invites from '../../src/db/repos/invites.js';
import * as fav from '../../src/db/repos/favourites.js';
import * as watches from '../../src/db/repos/watches.js';
import * as regs from '../../src/db/repos/registrations.js';
import * as alerts from '../../src/db/repos/alerts.js';
import * as aiUsage from '../../src/db/repos/aiUsage.js';
import { getSettings, saveSettings } from '../../src/db/repos/settings.js';
import { kvGet, kvSet } from '../../src/db/repos/kv.js';
import { getUi, setUi } from '../../src/db/repos/uiState.js';

const NOW = '2026-12-02T00:00:00.000Z';
const hoursFromNow = (h: number) => new Date(Date.parse(NOW) + h * 3600_000).toISOString();

function mkEvent(id: string, over: Partial<RiftEvent> = {}): RiftEvent {
  return {
    id, regionId: 'sg', storeId: 's1', storeName: 'Store One', name: `Event ${id}`,
    startsAt: hoursFromNow(48), type: 'NEXUS_NIGHT', format: 'CONSTRUCTED', playerFormat: 'SINGLES',
    capacity: 16, waitlistCapacity: 4, registered: 3, waitlisted: 0,
    feeMinor: 1000, currency: 'SGD', pricing: 'PAID', address: null, city: 'Singapore', lat: 1.3, lng: 103.8,
    country: null, regPolicy: null, detailFetchedAt: null, ...over,
  };
}
function mkDetail(eventId: string, registrants: Registrant[], over: Partial<EventDetail> = {}): EventDetail {
  return {
    eventId, description: 'desc', regPolicy: 'OPEN', countryCode: 'SG', registrationStartAt: null, registrationEndAt: null,
    matchFormat: null, structure: null, roundCount: 3, deckSubmissionPolicy: null, status: 'SCHEDULED', endsAt: null,
    registered: registrants.length, waitlisted: 0, capacity: 16, waitlistCapacity: 4, registrants, ...over,
  };
}
const reg = (playerId: string, displayName: string, tagLine: string | null, status: 'REGISTERED' | 'WAITLISTED' = 'REGISTERED', pos: number | null = null): Registrant =>
  ({ playerId, displayName, tagLine, status, waitlistPosition: pos });

let db: Db;
beforeEach(() => { db = openDb(':memory:'); });

describe('events', () => {
  test('upsertEvents sets first_seen once and clears missing', () => {
    ev.upsertEvents(db, [mkEvent('a')], '2026-12-01T00:00:00.000Z');
    ev.markMissing(db, ['a'], '2026-12-01T01:00:00.000Z');
    expect(ev.getMissingSince(db, 'a')).toBe('2026-12-01T01:00:00.000Z');
    ev.upsertEvents(db, [mkEvent('a', { registered: 5 })], '2026-12-01T02:00:00.000Z');
    expect(ev.getMissingSince(db, 'a')).toBeNull();
    expect(ev.getEvent(db, 'a')?.registered).toBe(5);
    const row = db.prepare('SELECT first_seen_at f, last_seen_at l, raw_json r FROM events WHERE id=?').get('a') as { f: string; l: string; r: string };
    expect(row.f).toBe('2026-12-01T00:00:00.000Z');
    expect(row.l).toBe('2026-12-01T02:00:00.000Z');
    expect(JSON.parse(row.r).id).toBe('a');
  });

  test('upsert keeps detail-derived fields; missing events are not upcoming', () => {
    ev.upsertEvents(db, [mkEvent('a'), mkEvent('b', { regionId: 'my' })], NOW);
    ev.applyDetail(db, mkDetail('a', []), NOW);
    ev.upsertEvents(db, [mkEvent('a')], NOW);
    expect(ev.getEvent(db, 'a')?.regPolicy).toBe('OPEN');
    expect(ev.getEvent(db, 'a')?.country).toBe('SG');
    expect(ev.listUpcoming(db, 'sg', NOW).map(e => e.id)).toEqual(['a']);
    ev.markMissing(db, ['a'], NOW);
    expect(ev.listUpcoming(db, 'sg', NOW)).toEqual([]);
  });

  test('applyDetail replaces registrants and upserts renamed player', () => {
    ev.upsertEvents(db, [mkEvent('a')], NOW);
    ev.applyDetail(db, mkDetail('a', [reg('p1', 'OldName', '1234'), reg('p2', 'Zed', null)]), NOW);
    ev.applyDetail(db, mkDetail('a', [reg('p1', 'NewName', '1234')]), NOW);
    expect(players.searchPlayers(db, 'oldname', NOW)).toEqual([]);
    expect(players.searchPlayers(db, 'newname', NOW).map(p => p.playerId)).toEqual(['p1']);
    expect(players.registrantsFor(db, 'a').map(r => r.playerId)).toEqual(['p1']);
    const d = ev.getDetail(db, 'a')!;
    expect(d.registrants).toHaveLength(1);
    expect(d.description).toBe('desc');
    expect(ev.getEvent(db, 'a')?.detailFetchedAt).toBe(NOW);
    expect(ev.getDetail(db, 'zzz')).toBeNull();
  });

  test('sweep upsert never overwrites country once detail applied', () => {
    ev.upsertEvents(db, [mkEvent('a', { country: 'MY' })], NOW);
    expect(ev.getEvent(db, 'a')?.country).toBe('MY');
    ev.applyDetail(db, mkDetail('a', [], { countryCode: 'SG' }), NOW);
    ev.upsertEvents(db, [mkEvent('a', { country: 'MY' })], NOW);
    expect(ev.getEvent(db, 'a')?.country).toBe('SG');
  });

  test('applyDetail maps countryCode per R1', () => {
    ev.upsertEvents(db, [mkEvent('a'), mkEvent('b'), mkEvent('c')], NOW);
    ev.applyDetail(db, mkDetail('a', [], { countryCode: 'MY' }), NOW);
    ev.applyDetail(db, mkDetail('b', [], { countryCode: 'TH' }), NOW);
    ev.applyDetail(db, mkDetail('c', [], { countryCode: null }), NOW);
    expect(ev.getEvent(db, 'a')?.country).toBe('MY');
    expect(ev.getEvent(db, 'b')?.country).toBe('OTHER');
    expect(ev.getEvent(db, 'c')?.country).toBeNull();
  });

  test('eventsNeedingDetail orders never-fetched by soonest start, then stale near, then stale far', () => {
    const e = (id: string, startH: number, fetchedH: number | null) =>
      mkEvent(id, { startsAt: hoursFromNow(startH), detailFetchedAt: fetchedH === null ? null : hoursFromNow(fetchedH) });
    ev.upsertEvents(db, [
      e('never-late', 100, null), e('never-soon', 10, null),
      e('near-stale', 20, -7), e('near-fresh', 20, -1),
      e('far-stale', 400, -25), e('far-fresh', 400, -10), e('past', -5, null),
    ], NOW);
    // detail_fetched_at is set by applyDetail normally; seed directly
    for (const [id, h] of [['near-stale', -7], ['near-fresh', -1], ['far-stale', -25], ['far-fresh', -10]] as const)
      db.prepare('UPDATE events SET detail_fetched_at=? WHERE id=?').run(hoursFromNow(h), id);
    expect(ev.eventsNeedingDetail(db, NOW, 6, 24, 10)).toEqual(['never-soon', 'never-late', 'near-stale', 'far-stale']);
    expect(ev.eventsNeedingDetail(db, NOW, 6, 24, 2)).toEqual(['never-soon', 'never-late']);
  });

  test('deletePast removes old events and their registrants', () => {
    ev.upsertEvents(db, [mkEvent('old', { startsAt: hoursFromNow(-100) }), mkEvent('new')], NOW);
    ev.applyDetail(db, mkDetail('old', [reg('p1', 'A', null)]), NOW);
    expect(ev.deletePast(db, hoursFromNow(-48))).toBe(1);
    expect(ev.getEvent(db, 'old')).toBeNull();
    expect(players.registrantsFor(db, 'old')).toEqual([]);
    expect(ev.getEvent(db, 'new')).not.toBeNull();
  });
});

describe('stores', () => {
  test('upsert, list, search, get', () => {
    stores.upsertStores(db, [
      { id: 's1', regionId: 'sg', name: 'Card Haven', address: 'x', city: 'SG', lat: 1, lng: 2 },
      { id: 's2', regionId: 'sg', name: 'Dragon Games', address: null, city: null, lat: null, lng: null },
    ]);
    stores.upsertStores(db, [{ id: 's1', regionId: 'sg', name: 'Card Haven 2', address: null, city: null, lat: null, lng: null }]);
    expect(stores.listStores(db, 'sg').map(s => s.name)).toEqual(['Card Haven 2', 'Dragon Games']);
    expect(stores.searchStores(db, 'DRAGON').map(s => s.id)).toEqual(['s2']);
    expect(stores.getStore(db, 's1')?.name).toBe('Card Haven 2');
    expect(stores.getStore(db, 'nope')).toBeNull();
  });
});

describe('players', () => {
  beforeEach(() => {
    ev.upsertEvents(db, [mkEvent('a'), mkEvent('b', { startsAt: hoursFromNow(-10) })], NOW);
    ev.applyDetail(db, mkDetail('a', [reg('p1', 'Alice', 'SG1'), reg('p2', 'Alice', 'XYZ'), reg('p3', 'Bob', null, 'WAITLISTED', 2)]), NOW);
    ev.applyDetail(db, mkDetail('b', [reg('p1', 'Alice', 'SG1')]), NOW);
  });
  test('searchPlayers: partial, name#tag, case-insensitive, same name different tags', () => {
    expect(players.searchPlayers(db, 'ali', NOW).map(p => p.playerId).sort()).toEqual(['p1', 'p2']);
    expect(players.searchPlayers(db, 'ALICE#sg1', NOW).map(p => p.playerId)).toEqual(['p1']);
    expect(players.searchPlayers(db, 'bob', NOW)[0].tagLine).toBeNull();
    expect(players.searchPlayers(db, 'p%', NOW)).toEqual([]);
    expect(players.searchPlayers(db, 'alice', NOW).find(p => p.playerId === 'p1')?.upcomingCount).toBe(1);
  });
  test('eventsForPlayer lists upcoming with status', () => {
    const r = players.eventsForPlayer(db, 'p3', NOW);
    expect(r).toHaveLength(1);
    expect(r[0].event.id).toBe('a');
    expect(r[0].status).toBe('WAITLISTED');
    expect(r[0].waitlistPosition).toBe(2);
    expect(players.eventsForPlayer(db, 'p1', NOW)).toHaveLength(1);
  });
});

describe('users & invites', () => {
  test('allow / add / list', () => {
    expect(users.isAllowed(db, 5)).toBe(false);
    users.addUser(db, 5, 'Five');
    users.addUser(db, 5, 'Five again');
    expect(users.isAllowed(db, 5)).toBe(true);
    expect(users.listUsers(db)).toHaveLength(1);
  });
  test('redeemInvite is single-use and expires after 7 days', () => {
    const code = invites.createInvite(db, NOW);
    expect(code).toMatch(/^[A-Z2-7]{10}$/);
    expect(invites.redeemInvite(db, code, 7, hoursFromNow(1))).toBe(true);
    expect(users.isAllowed(db, 7)).toBe(true);
    expect(invites.redeemInvite(db, code, 8, hoursFromNow(2))).toBe(false);
    expect(users.isAllowed(db, 8)).toBe(false);
    const c2 = invites.createInvite(db, NOW);
    expect(invites.redeemInvite(db, c2, 9, hoursFromNow(24 * 7 + 1))).toBe(false);
    expect(invites.redeemInvite(db, 'NOSUCHCODE', 9, NOW)).toBe(false);
  });
  test('removeUser deletes their watches, favourites, registrations', () => {
    users.addUser(db, 1, 'a'); users.addUser(db, 2, 'b');
    ev.upsertEvents(db, [mkEvent('a')], NOW);
    for (const u of [1, 2]) {
      fav.add(db, u, 's1');
      regs.mark(db, u, 'a');
      watches.createWatch(db, { userId: u, kind: 'new_events', name: 'w', filters: DEFAULT_FILTERS, eventId: null, paused: false }, NOW);
      saveSettings(db, u, { ...getSettings(db, u), reminders: 'none' });
      aiUsage.incr(db, u, '2026-12-02');
      alerts.queueHeld(db, u, 'hi');
      setUi(db, u, { awaiting: 'text' });
    }
    users.removeUser(db, 1);
    expect(users.isAllowed(db, 1)).toBe(false);
    expect(fav.list(db, 1)).toEqual([]);
    expect(regs.listForUser(db, 1, NOW)).toEqual([]);
    expect(watches.listWatches(db, 1)).toEqual([]);
    expect(getSettings(db, 1).reminders).toBe('both');
    expect(aiUsage.get(db, 1, '2026-12-02')).toBe(0);
    expect(alerts.takeHeld(db, 1)).toEqual([]);
    expect(getUi(db, 1).awaiting).toBeNull();
    expect(db.prepare('SELECT count(*) c FROM watch_baseline').get()).toEqual({ c: 0 });
    // user 2 untouched
    expect(fav.list(db, 2)).toEqual(['s1']);
    expect(watches.listWatches(db, 2)).toHaveLength(1);
    expect(regs.listForUser(db, 2, NOW)).toHaveLength(1);
  });
});

describe('favourites, watches, registrations', () => {
  test('favourites add/remove idempotent', () => {
    fav.add(db, 1, 's1'); fav.add(db, 1, 's1'); fav.add(db, 1, 's2');
    expect(fav.list(db, 1).sort()).toEqual(['s1', 's2']);
    fav.remove(db, 1, 's1');
    expect(fav.list(db, 1)).toEqual(['s2']);
  });
  test('watches lifecycle and baseline', () => {
    const w = watches.createWatch(db, { userId: 1, kind: 'new_events', name: 'Nights', filters: { ...DEFAULT_FILTERS, types: ['NEXUS_NIGHT'] }, eventId: null, paused: false }, NOW);
    const w2 = watches.createWatch(db, { userId: 1, kind: 'spot', name: null, filters: null, eventId: 'a', paused: false }, NOW);
    expect(w.id).toBeGreaterThan(0);
    expect(w.createdAt).toBe(NOW);
    expect(w.lastFiredAt).toBeNull();
    expect(w.filters?.types).toEqual(['NEXUS_NIGHT']);
    expect(watches.countActive(db, 1)).toBe(2);
    expect(watches.setPaused(db, 1, w.id, true)).toBe(true);
    expect(watches.setPaused(db, 2, w.id, false)).toBe(false);
    expect(watches.countActive(db, 1)).toBe(1);
    expect(watches.listActiveWatches(db).map(x => x.id)).toEqual([w2.id]);
    expect(watches.listActiveWatches(db, 'new_events')).toEqual([]);
    watches.touchFired(db, w2.id, NOW);
    expect(watches.listWatches(db, 1).find(x => x.id === w2.id)?.lastFiredAt).toBe(NOW);
    watches.addBaseline(db, w.id, ['e1', 'e2']);
    watches.addBaseline(db, w.id, ['e2']);
    expect(watches.isBaseline(db, w.id, 'e1')).toBe(true);
    expect(watches.isBaseline(db, w.id, 'e9')).toBe(false);
    expect(watches.deleteWatch(db, 2, w.id)).toBe(false);
    expect(watches.deleteWatch(db, 1, w.id)).toBe(true);
    expect(watches.isBaseline(db, w.id, 'e1')).toBe(false);
  });
  test('registrations mark/unmark/list/usersRegisteredFor', () => {
    ev.upsertEvents(db, [mkEvent('a'), mkEvent('old', { startsAt: hoursFromNow(-3) })], NOW);
    regs.mark(db, 1, 'a'); regs.mark(db, 1, 'a'); regs.mark(db, 2, 'a'); regs.mark(db, 1, 'old');
    expect(regs.listForUser(db, 1, NOW).map(e => e.id)).toEqual(['a']);
    expect(regs.usersRegisteredFor(db, 'a').sort()).toEqual([1, 2]);
    regs.unmark(db, 1, 'a');
    expect(regs.usersRegisteredFor(db, 'a')).toEqual([2]);
  });
});

describe('alerts, usage, settings, kv, ui', () => {
  test('alerts sent + held', () => {
    expect(alerts.wasSent(db, 'k')).toBe(false);
    alerts.recordSent(db, 'k', NOW); alerts.recordSent(db, 'k', NOW);
    expect(alerts.wasSent(db, 'k')).toBe(true);
    alerts.queueHeld(db, 1, 'one'); alerts.queueHeld(db, 1, 'two');
    expect(alerts.takeHeld(db, 1)).toEqual(['one', 'two']);
    expect(alerts.takeHeld(db, 1)).toEqual([]);
  });
  test('aiUsage incr/get per day', () => {
    expect(aiUsage.get(db, 1, 'd1')).toBe(0);
    expect(aiUsage.incr(db, 1, 'd1')).toBe(1);
    expect(aiUsage.incr(db, 1, 'd1')).toBe(2);
    expect(aiUsage.get(db, 1, 'd2')).toBe(0);
  });
  test('getSettings returns defaults for new user', () => {
    const s = getSettings(db, 1);
    expect(s.reminders).toBe('both');
    expect(s.quiet).toEqual({ enabled: false, start: '23:00', end: '08:00' });
    expect(s.defaultArea).toBe('SG');
    expect(s.defaultFilters).toBeNull();
    expect(s.alertsPaused).toBe(false);
    saveSettings(db, 1, { ...s, reminders: '2h', quiet: { ...s.quiet, enabled: true } });
    expect(getSettings(db, 1).reminders).toBe('2h');
    expect(getSettings(db, 1).quiet.enabled).toBe(true);
  });
  test('kv', () => {
    expect(kvGet(db, 'x')).toBeNull();
    kvSet(db, 'x', '1'); kvSet(db, 'x', '2');
    expect(kvGet(db, 'x')).toBe('2');
  });
  test('uiState defaults and patching', () => {
    const u = getUi(db, 1);
    expect(u.draft).toEqual(DEFAULT_FILTERS);
    expect(u.awaiting).toBeNull();
    setUi(db, 1, { awaiting: 'player', page: 2 });
    setUi(db, 1, { page: undefined });
    const u2 = getUi(db, 1);
    expect(u2.awaiting).toBe('player');
    expect(u2.page).toBeUndefined();
  });
});
