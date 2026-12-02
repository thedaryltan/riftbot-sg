import { describe, test, expect } from 'vitest';
import { diffSweep } from '../../src/domain/diff.js';
import type { RiftEvent } from '../../src/domain/types.js';

const NOW = '2026-12-02T04:00:00Z';
const ev = (id: string, o: Partial<RiftEvent> = {}): RiftEvent => ({
  id, regionId: 'sg', storeId: 's1', storeName: 'Abyss', name: id, startsAt: '2026-12-05T06:00:00Z',
  type: 'SUMMONER_SKIRMISH', format: 'CONSTRUCTED', playerFormat: 'ONE_V_ONE', capacity: 16, waitlistCapacity: 0,
  registered: 4, waitlisted: 0, feeMinor: null, currency: null, pricing: null, address: '1 Orchard Rd', city: 'Singapore',
  lat: null, lng: null, country: 'SG', regPolicy: 'OPEN', detailFetchedAt: null, ...o,
});
const e1 = ev('e1'), e2 = ev('e2'), e3 = ev('e3');
const prev3 = new Map([e1, e2, e3].map((e) => [e.id, e]));
const d = (next: RiftEvent[], complete: boolean, pm = new Map<string, string>(), p = prev3) =>
  diffSweep(p, next, complete, pm, NOW);

describe('diffSweep', () => {
  test('ignores incomplete sweeps', () => {
    const r = d([e1], false, new Map([['e2', 'x']]));
    expect(r.newlyMissing).toEqual([]);
    expect(r.confirmedMissing).toEqual([]);
  });
  test('incomplete sweep still reports added and changed', () => {
    const e4 = ev('e4');
    const r = d([ev('e1', { address: 'elsewhere' }), e4], false);
    expect(r.added).toEqual([e4]);
    expect(r.changed.map((c) => c.after.id)).toEqual(['e1']);
  });
  test('missing confirmed only on second consecutive complete sweep', () => {
    const first = d([e1], true);
    expect(first.newlyMissing.sort()).toEqual(['e2', 'e3']);
    expect(first.confirmedMissing).toEqual([]);
    const second = d([e1], true, new Map([['e2', 'a'], ['e3', 'a']]));
    expect(second.newlyMissing).toEqual([]);
    expect(second.confirmedMissing.sort()).toEqual(['e2', 'e3']);
  });
  test('reappearing event is neither missing nor added', () => {
    const r = d([e1, e2, e3], true, new Map([['e2', 'a']]));
    expect(r.newlyMissing).toEqual([]);
    expect(r.confirmedMissing).toEqual([]);
    expect(r.added).toEqual([]);
  });
  test('past events are ignored everywhere', () => {
    const past = ev('p', { startsAt: '2026-12-01T00:00:00Z' });
    const r = d([ev('p2', { startsAt: '2026-12-01T00:00:00Z' })], true, new Map(), new Map([['p', past]]));
    expect(r).toEqual({ added: [], changed: [], newlyMissing: [], confirmedMissing: [] });
  });
  test('changed detects startsAt / address / store moves', () => {
    const r = d([
      ev('e1', { startsAt: '2026-12-06T06:00:00Z' }),
      ev('e2', { address: 'New Rd' }),
      ev('e3', { storeId: 's2', startsAt: '2026-12-07T06:00:00Z' }),
    ], true);
    expect(r.changed.map((c) => [c.after.id, c.fields])).toEqual([
      ['e1', ['startsAt']], ['e2', ['address']], ['e3', ['startsAt', 'storeId']],
    ]);
    expect(r.changed[0]!.before).toBe(e1);
  });
  test('unrelated field changes are not reported', () => {
    expect(d([ev('e1', { registered: 9 }), e2, e3], true).changed).toEqual([]);
  });
  test('added contains only unseen future events', () => {
    const e4 = ev('e4');
    expect(d([e1, e2, e3, e4], true).added).toEqual([e4]);
  });
});
