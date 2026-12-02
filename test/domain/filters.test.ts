import { describe, test, expect } from 'vitest';
import { matchesFilters, resolveWhen, badges, summarizeFilters } from '../../src/domain/filters.js';
import { playerMatches } from '../../src/domain/players.js';
import { DEFAULT_FILTERS, type Filters, type RiftEvent } from '../../src/domain/types.js';

const NOW = '2026-12-02T04:00:00Z'; // Wed 12:00 SGT
const ev = (o: Partial<RiftEvent> = {}): RiftEvent => ({
  id: 'e1', regionId: 'sg', storeId: 's1', storeName: 'Abyss Collectibles', name: 'ABYSS SKIRMISH 2',
  startsAt: '2026-12-05T06:00:00Z', type: 'SUMMONER_SKIRMISH', format: 'CONSTRUCTED', playerFormat: 'ONE_V_ONE',
  capacity: 16, waitlistCapacity: 0, registered: 8, waitlisted: 0, feeMinor: 1500, currency: 'SGD', pricing: 'PAID',
  address: '1 Orchard Rd, Singapore', city: 'Singapore', lat: 1.3, lng: 103.8, country: 'SG',
  regPolicy: 'OPEN', detailFetchedAt: null, ...o,
});
const f = (o: Partial<Filters> = {}): Filters => ({ ...DEFAULT_FILTERS, ...o });
const m = (e: RiftEvent, o: Partial<Filters>, ctx = {}) => matchesFilters(e, f(o), NOW, ctx);

test.each([
  ['OPEN', 10, 16, { reg: 'open', spots: 'has' }, true],
  ['CLOSED', 10, 16, { reg: 'closed', spots: 'has' }, true],
  ['OPEN', 16, 16, { reg: 'open', spots: 'full' }, true],
  ['CLOSED', 16, 16, { reg: 'closed', spots: 'full' }, true],
  [null, 3, 16, { reg: 'open', spots: 'has' }, true],
  ['CLOSED', 3, 16, { reg: 'open', spots: 'any' }, false],
  ['OPEN', 16, 16, { reg: 'any', spots: 'has' }, false],
] as const)('reg × spots: %s %d/%d', (regPolicy, registered, capacity, filt, expected) => {
  expect(m(ev({ regPolicy, registered, capacity }), filt)).toBe(expected);
});

test('capacity 0 is not full and has no spots', () => {
  expect(m(ev({ capacity: 0, registered: 0 }), { spots: 'full' })).toBe(false);
  expect(m(ev({ capacity: 0, registered: 0 }), { spots: 'has' })).toBe(false);
  expect(badges(ev({ capacity: 0, registered: 0 }))).toBe('🟢 open');
});

describe('badges', () => {
  test('shows closed and full together', () =>
    expect(badges(ev({ regPolicy: 'CLOSED', registered: 16, capacity: 16 }))).toBe('🔒 closed · ⛔ full'));
  test('open, unknown policy, open+full', () => {
    expect(badges(ev())).toBe('🟢 open');
    expect(badges(ev({ regPolicy: null }))).toBe('🟢 open');
    expect(badges(ev({ registered: 16 }))).toBe('🟢 open · ⛔ full');
    expect(badges(ev({ regPolicy: 'CLOSED' }))).toBe('🔒 closed');
  });
});

describe('resolveWhen', () => {
  test('uses SGT boundaries', () => {
    const r = resolveWhen({ preset: 'today' }, '2026-12-04T16:30:00Z'); // Sat 00:30 SGT
    expect(r.from).toBe('2026-12-04T16:30:00.000Z');
    expect(r.to).toBe('2026-12-05T15:59:59.999Z');
  });
  test('weekend from a weekday: upcoming Sat 00:00 SGT to Sun 23:59:59.999 SGT', () => {
    expect(resolveWhen({ preset: 'weekend' }, NOW)).toEqual({ from: '2026-12-04T16:00:00.000Z', to: '2026-12-06T15:59:59.999Z' });
  });
  test('weekend on Sunday is the current weekend, starting now', () => {
    const now = '2026-12-06T02:00:00Z'; // Sun 10:00 SGT
    expect(resolveWhen({ preset: 'weekend' }, now)).toEqual({ from: now.replace('Z', '.000Z'), to: '2026-12-06T15:59:59.999Z' });
  });
  test('weekend on Saturday SGT (Friday UTC) ends the same Sunday', () => {
    expect(resolveWhen({ preset: 'weekend' }, '2026-12-04T16:30:00Z').to).toBe('2026-12-06T15:59:59.999Z');
  });
  test('7d, 14d, all and explicit range', () => {
    expect(resolveWhen({ preset: '7d' }, NOW).to).toBe('2026-12-09T04:00:00.000Z');
    expect(resolveWhen({ preset: '14d' }, NOW).to).toBe('2026-12-16T04:00:00.000Z');
    expect(resolveWhen({ preset: 'all' }, NOW).to).toBe('2027-05-31T04:00:00.000Z');
    expect(resolveWhen({ from: 'a', to: 'b' }, NOW)).toEqual({ from: 'a', to: 'b' });
  });
  test('event at 01:00 SGT Saturday (Fri 17:00 UTC) is in the weekend, not before it', () => {
    const e = ev({ startsAt: '2026-12-04T17:00:00Z' });
    expect(m(e, { when: { preset: 'weekend' } })).toBe(true);
    expect(m(ev({ startsAt: '2026-12-04T15:59:00Z' }), { when: { preset: 'weekend' } })).toBe(false);
  });
});

describe('matchesFilters', () => {
  test('when window excludes past and far events', () => {
    expect(m(ev({ startsAt: '2026-12-01T00:00:00Z' }), {})).toBe(false);
    expect(m(ev({ startsAt: '2027-02-01T00:00:00Z' }), {})).toBe(false);
  });
  test('area: MY only with SG_MY, ID never', () => {
    expect(m(ev({ country: 'MY' }), {})).toBe(false);
    expect(m(ev({ country: 'MY' }), { area: 'SG_MY' })).toBe(true);
    expect(m(ev({ country: 'ID' }), { area: 'SG_MY' })).toBe(false);
  });
  test('types, formats, playerFormats', () => {
    expect(m(ev(), { types: ['SUMMONER_SKIRMISH'] })).toBe(true);
    expect(m(ev(), { types: ['NEXUS_NIGHT'] })).toBe(false);
    expect(m(ev(), { formats: ['SEALED'] })).toBe(false);
    expect(m(ev(), { playerFormats: ['ONE_V_ONE'] })).toBe(true);
    expect(m(ev(), { playerFormats: ['TWO_V_TWO'] })).toBe(false);
  });
  test('waitlistOnly', () => {
    expect(m(ev(), { waitlistOnly: true })).toBe(false);
    expect(m(ev({ waitlistCapacity: 8 }), { waitlistOnly: true })).toBe(true);
    expect(m(ev({ waitlisted: 1 }), { waitlistOnly: true })).toBe(true);
  });
  test('maxRegistered (inclusive), minSpotsLeft', () => {
    expect(m(ev({ registered: 8 }), { maxRegistered: 8 })).toBe(true);
    expect(m(ev({ registered: 9 }), { maxRegistered: 8 })).toBe(false);
    expect(m(ev({ registered: 10 }), { minSpotsLeft: 6 })).toBe(true);
    expect(m(ev({ registered: 11 }), { minSpotsLeft: 6 })).toBe(false);
  });
  test('freeOnly and maxFeeMinor treat null fee, 0 and FREE as free', () => {
    expect(m(ev(), { freeOnly: true })).toBe(false);
    expect(m(ev({ feeMinor: null, pricing: null }), { freeOnly: true })).toBe(true);
    expect(m(ev({ feeMinor: 0 }), { freeOnly: true })).toBe(true);
    expect(m(ev({ pricing: 'FREE' }), { freeOnly: true })).toBe(true);
    expect(m(ev({ feeMinor: 1500 }), { maxFeeMinor: 1500 })).toBe(true);
    expect(m(ev({ feeMinor: 1501 }), { maxFeeMinor: 1500 })).toBe(false);
    expect(m(ev({ feeMinor: null }), { maxFeeMinor: 1500 })).toBe(true);
  });
  test('storeIds', () => {
    expect(m(ev(), { storeIds: ['s1', 's2'] })).toBe(true);
    expect(m(ev(), { storeIds: ['s2'] })).toBe(false);
  });
  test('text matches name, store, address case-insensitively', () => {
    expect(m(ev(), { text: 'skirmish 2' })).toBe(true);
    expect(m(ev(), { text: 'COLLECTIBLES' })).toBe(true);
    expect(m(ev(), { text: 'orchard' })).toBe(true);
    expect(m(ev({ address: null }), { text: 'orchard' })).toBe(false);
    expect(m(ev(), { text: 'zzz' })).toBe(false);
  });
  test('playerId requires membership in ctx.playerEventIds', () => {
    expect(m(ev(), { playerId: 'p1' }, { playerEventIds: new Set(['e1']) })).toBe(true);
    expect(m(ev(), { playerId: 'p1' }, { playerEventIds: new Set(['e2']) })).toBe(false);
    expect(m(ev(), { playerId: 'p1' }, {})).toBe(false);
  });
});

describe('summarizeFilters', () => {
  test('example from the spec', () => {
    const names = new Map([['s1', 'Abyss Collectibles']]);
    expect(summarizeFilters(f({ types: ['SUMMONER_SKIRMISH'], storeIds: ['s1'], reg: 'open', spots: 'has' }), names))
      .toBe('Skirmish · Abyss Collectibles · open · has spots');
  });
  test('defaults and extras', () => {
    expect(summarizeFilters(f(), new Map())).toBe('Any event');
    expect(summarizeFilters(f({ freeOnly: true, text: 'abyss', area: 'SG_MY' }), new Map())).toBe('free · "abyss" · + Johor');
  });
  test('never shows a date window (watch summaries cover all dates)', () => {
    expect(summarizeFilters(f({ when: { preset: 'weekend' } }), new Map())).toBe('Any event');
    expect(summarizeFilters(f({ when: { from: '2026-12-04T16:00:00.000Z', to: '2026-12-07T15:59:59.999Z' } }), new Map())).toBe('Any event');
  });
});

describe('playerMatches', () => {
  test('case-insensitive substring of displayName#tagLine', () => {
    expect(playerMatches('ruby', 'RubyRose', 'SG1')).toBe(true);
    expect(playerMatches('rose#sg', 'RubyRose', 'SG1')).toBe(true);
    expect(playerMatches('bob', 'RubyRose', 'SG1')).toBe(false);
  });
  test('null tag behaves like the DB (name#)', () => {
    expect(playerMatches('ruby#', 'RubyRose', null)).toBe(false);
    expect(playerMatches('rose#', 'RubyRose', null)).toBe(true);
    expect(playerMatches('rubyrose', 'RubyRose', null)).toBe(true);
  });
});
