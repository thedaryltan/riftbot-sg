import { describe, test, expect } from 'vitest';
import {
  alertKey, dueReminders, holdable, inQuietHours, newEventAlerts, regOpenAlert, spotAlert,
} from '../../src/domain/alerts.js';
import { DEFAULT_FILTERS, type Alert, type AlertKind, type RiftEvent, type UserSettings, type Watch } from '../../src/domain/types.js';

const w = (o: Partial<Watch> = {}): Watch => ({
  id: 1, userId: 7, kind: 'new_events', name: null, filters: DEFAULT_FILTERS, eventId: null,
  paused: false, createdAt: '2026-12-01T00:00:00Z', lastFiredAt: null, ...o,
});
const ev = (id: string, o: Partial<RiftEvent> = {}): RiftEvent => ({
  id, regionId: 'sg', storeId: 's1', storeName: 'Abyss', name: id, startsAt: '2026-12-05T06:00:00Z',
  type: 'SUMMONER_SKIRMISH', format: 'CONSTRUCTED', playerFormat: 'ONE_V_ONE', capacity: 16, waitlistCapacity: 0,
  registered: 4, waitlisted: 0, feeMinor: null, currency: null, pricing: null, address: null, city: null,
  lat: null, lng: null, country: 'SG', regPolicy: 'OPEN', detailFetchedAt: null, ...o,
});
const settings = (o: Partial<UserSettings> = {}): UserSettings => ({
  reminders: 'both', quiet: { enabled: false, start: '23:00', end: '08:00' }, defaultArea: 'SG',
  defaultFilters: null, alertsPaused: false, ...o,
});

test('new-event watch skips baseline events and non-matching', () => {
  const added = [ev('a'), ev('b'), ev('c')];
  const out = newEventAlerts(
    [w(), w({ id: 2, paused: true }), w({ id: 3, kind: 'spot', eventId: 'a' }), w({ id: 4, filters: null })],
    added,
    (wid, eid) => wid === 1 && eid === 'a',
    (e) => e.id !== 'c',
  );
  expect(out).toEqual([{ userId: 7, kind: 'new_event', eventId: 'b', watchId: 1 }]);
});

describe('spotAlert', () => {
  const sw = (o: Partial<Watch> = {}) => w({ kind: 'spot', eventId: 'e1', ...o });
  const full = { registered: 16, capacity: 16 };
  const free = { registered: 15, capacity: 16 };
  const NOW = '2026-12-02T04:00:00Z';
  test('fires on full to spots, throttles re-arm to 30 min', () => {
    const a = spotAlert(sw(), full, free, NOW);
    expect(a).toMatchObject({ userId: 7, kind: 'spot_open', eventId: 'e1', watchId: 1, payload: { at: NOW } });
    expect(spotAlert(sw({ lastFiredAt: '2026-12-02T03:45:00Z' }), full, free, NOW)).toBeNull();
    expect(spotAlert(sw({ lastFiredAt: '2026-12-02T03:30:00Z' }), full, free, NOW)).not.toBeNull();
    expect(spotAlert(sw({ lastFiredAt: '2026-12-02T01:00:00Z' }), full, free, NOW)).not.toBeNull();
  });
  test('does not fire without a full to spots transition', () => {
    expect(spotAlert(sw(), free, free, NOW)).toBeNull();
    expect(spotAlert(sw(), full, full, NOW)).toBeNull();
    expect(spotAlert(sw(), { registered: 0, capacity: 0 }, free, NOW)).toBeNull();
    expect(spotAlert(sw({ paused: true }), full, free, NOW)).toBeNull();
  });
});

test('regOpen fires only CLOSED→OPEN', () => {
  const rw = w({ kind: 'reg_open', eventId: 'e1' });
  expect(regOpenAlert(rw, 'CLOSED', 'OPEN')).toEqual({ userId: 7, kind: 'reg_open', eventId: 'e1', watchId: 1 });
  expect(regOpenAlert(rw, 'OPEN', 'OPEN')).toBeNull();
  expect(regOpenAlert(rw, 'OPEN', 'CLOSED')).toBeNull();
  expect(regOpenAlert(rw, null, 'OPEN')).toBeNull();
  expect(regOpenAlert(rw, 'CLOSED', 'CLOSED')).toBeNull();
  expect(regOpenAlert(w({ kind: 'reg_open', eventId: 'e1', paused: true }), 'CLOSED', 'OPEN')).toBeNull();
});

describe('dueReminders', () => {
  // Event Sat 2026-12-05 14:00 SGT (06:00Z). Day reminder due from Fri 2026-12-04 20:00 SGT = 12:00Z.
  const reg = (reminders: UserSettings['reminders'], event = ev('e1')) => [{ userId: 7, event, settings: settings({ reminders }) }];
  const kinds = (r: ReturnType<typeof reg>, now: string) => dueReminders(r, now).map((a) => a.kind);
  test('20:00 SGT previous day boundary', () => {
    expect(kinds(reg('day'), '2026-12-04T11:59:00Z')).toEqual([]);
    expect(kinds(reg('day'), '2026-12-04T12:00:00Z')).toEqual(['reminder_day']);
  });
  test('2h boundary', () => {
    expect(kinds(reg('2h'), '2026-12-05T03:59:00Z')).toEqual([]);
    expect(kinds(reg('2h'), '2026-12-05T04:00:00Z')).toEqual(['reminder_2h']);
  });
  test('both, none and the event having started', () => {
    expect(kinds(reg('both'), '2026-12-05T04:30:00Z')).toEqual(['reminder_2h']);
    expect(kinds(reg('none'), '2026-12-05T04:30:00Z')).toEqual([]);
    expect(kinds(reg('both'), '2026-12-05T06:00:00Z')).toEqual([]);
    expect(kinds(reg('day'), '2026-12-05T07:00:00Z')).toEqual([]);
  });
  test('early-morning event uses the SGT previous day, not UTC', () => {
    // 01:00 SGT Sat = Fri 17:00Z. Day reminder: Fri 20:00 SGT = Fri 12:00Z (UTC-day logic would say Thu).
    const early = ev('e1', { startsAt: '2026-12-04T17:00:00Z' });
    expect(kinds(reg('day', early), '2026-12-04T11:59:00Z')).toEqual([]);
    expect(kinds(reg('day', early), '2026-12-04T12:00:00Z')).toEqual(['reminder_day']);
  });
  test('re-emits while due and carries user, event, no watch', () => {
    const r = reg('day');
    expect(dueReminders(r, '2026-12-04T13:00:00Z')).toEqual(dueReminders(r, '2026-12-04T14:00:00Z'));
    expect(dueReminders(r, '2026-12-04T13:00:00Z')[0]).toEqual({ userId: 7, kind: 'reminder_day', eventId: 'e1', watchId: null });
  });
  test('day reminder stops being due at 00:00 SGT on the event day', () => {
    expect(kinds(reg('day'), '2026-12-04T15:59:00Z')).toEqual(['reminder_day']); // Fri 23:59 SGT
    expect(kinds(reg('day'), '2026-12-04T16:00:00Z')).toEqual([]); // Sat 00:00 SGT, the event day
    expect(kinds(reg('day'), '2026-12-05T01:00:00Z')).toEqual([]);
    const early = ev('e1', { startsAt: '2026-12-04T17:00:00Z' }); // Sat 01:00 SGT
    expect(kinds(reg('day', early), '2026-12-04T16:30:00Z')).toEqual([]);
  });
});

describe('alertKey', () => {
  const base: Alert = { userId: 7, kind: 'new_event', eventId: 'e1', watchId: 3 };
  test('plain keys', () => {
    expect(alertKey(base)).toBe('7:3:e1:new_event');
    expect(alertKey({ ...base, kind: 'reminder_day', watchId: null })).toBe('7:-:e1:reminder_day');
  });
  test('spot keys use a 30 min bucket from payload.at, else nowIso', () => {
    const spot = (at: string): Alert => ({ ...base, kind: 'spot_open', payload: { at } });
    const k1 = alertKey(spot('2026-12-02T04:00:00Z'));
    expect(k1).toBe(`7:3:e1:spot_open:${Math.floor(Date.parse('2026-12-02T04:00:00Z') / 1_800_000)}`);
    expect(alertKey(spot('2026-12-02T04:29:59Z'))).toBe(k1);
    expect(alertKey(spot('2026-12-02T04:30:00Z'))).not.toBe(k1);
    const noAt: Alert = { ...base, kind: 'spot_open' };
    expect(alertKey(noAt, '2026-12-02T04:10:00Z')).toBe(k1);
  });
});

describe('inQuietHours', () => {
  const q = (start: string, end: string, enabled = true) => settings({ quiet: { enabled, start, end } });
  // SGT = UTC+8
  test('handles 23:00–08:00 across midnight', () => {
    const at = (utc: string) => inQuietHours(q('23:00', '08:00'), `2026-12-02T${utc}:00Z`);
    expect(at('14:59')).toBe(false); // 22:59 SGT
    expect(at('15:00')).toBe(true); // 23:00
    expect(at('20:00')).toBe(true); // 04:00
    expect(at('23:59')).toBe(true); // 07:59
    expect(at('00:00')).toBe(false); // 08:00
    expect(at('06:00')).toBe(false); // 14:00
  });
  test('same-day window, disabled, and empty window', () => {
    expect(inQuietHours(q('13:00', '15:00'), '2026-12-02T06:00:00Z')).toBe(true); // 14:00
    expect(inQuietHours(q('13:00', '15:00'), '2026-12-02T07:00:00Z')).toBe(false); // 15:00
    expect(inQuietHours(q('23:00', '08:00', false), '2026-12-02T20:00:00Z')).toBe(false);
    expect(inQuietHours(q('08:00', '08:00'), '2026-12-02T20:00:00Z')).toBe(false);
  });
});

test('holdable: everything except reminder_2h and register_followup', () => {
  const kinds: AlertKind[] = ['new_event', 'spot_open', 'reg_open', 'event_changed', 'event_missing', 'reminder_day', 'reminder_2h', 'register_followup'];
  expect(kinds.filter((k) => !holdable(k))).toEqual(['reminder_2h', 'register_followup']);
});
