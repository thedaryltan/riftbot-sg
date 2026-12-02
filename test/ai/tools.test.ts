import { describe, test, expect, beforeEach, vi } from 'vitest';
import { makeCtx, NOW } from '../jobs/helpers.js';
import * as eventsRepo from '../../src/db/repos/events.js';
import * as storesRepo from '../../src/db/repos/stores.js';
import * as favRepo from '../../src/db/repos/favourites.js';
import * as regRepo from '../../src/db/repos/registrations.js';
import { listWatches } from '../../src/services/watches.js';
import { getSettings } from '../../src/services/settings.js';
import { buildTools, applyPending, type PendingAction } from '../../src/ai/tools.js';
import type { Ctx } from '../../src/services/events.js';
import type { RiftEvent } from '../../src/domain/types.js';

vi.mock('../../src/log.js', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const hrs = (h: number) => new Date(Date.parse(NOW) + h * 3600_000).toISOString();
function mkEvent(id: string, over: Partial<RiftEvent> = {}): RiftEvent {
  return {
    id, regionId: 'sg', storeId: 's1', storeName: 'Store One', name: `Event ${id}`, startsAt: hrs(48),
    type: 'NEXUS_NIGHT', format: 'CONSTRUCTED', playerFormat: 'ONE_V_ONE', capacity: 16, waitlistCapacity: 4,
    registered: 3, waitlisted: 0, feeMinor: 1000, currency: 'SGD', pricing: 'PAID', address: null, city: 'Singapore',
    lat: 1.3, lng: 103.8, country: 'SG', regPolicy: null, detailFetchedAt: null, ...over,
  };
}

const U = 7;
let ctx: Ctx;
let out: { pending: PendingAction[]; shownEvents: string[] };
let tools: ReturnType<typeof buildTools>;
const tool = (name: string) => {
  const t = tools.find((x) => x.name === name);
  if (!t) throw new Error(`no tool ${name}`);
  return t;
};
/** Runs a tool the way the tool runner does: validate the JSON input with the zod schema, then run. */
const call = async (name: string, input: unknown) => {
  const t = tool(name);
  return String(await t.run(t.parse(JSON.parse(JSON.stringify(input)))));
};

beforeEach(() => {
  ({ ctx } = makeCtx());
  storesRepo.upsertStores(ctx.db, [{ id: 's1', regionId: 'sg', name: 'Store One', address: null, city: null, lat: null, lng: null }]);
  eventsRepo.upsertEvents(ctx.db, [
    mkEvent('e1', { registered: 7 }),
    mkEvent('e2', { registered: 8, startsAt: hrs(50) }),
    mkEvent('full', { registered: 16, startsAt: hrs(60) }),
  ], NOW);
  out = { pending: [], shownEvents: [] };
  tools = buildTools(ctx, U, out);
});

describe('tool definitions', () => {
  test('tools are named as in spec §6.8', () => {
    expect(tools.map((t) => t.name).sort()).toEqual([
      'add_favourite', 'create_watch', 'delete_watch', 'find_players', 'find_stores', 'get_event', 'get_settings',
      'help', 'list_favourites', 'list_my_events', 'list_watches', 'mark_registered', 'pause_watch',
      'remove_favourite', 'search_events', 'unmark_registered', 'update_settings',
    ]);
  });
  test('search schema documents maxRegistered as inclusive', () => {
    const schema = JSON.stringify(tool('search_events').input_schema);
    expect(schema).toMatch(/maxRegistered/);
    expect(schema).toMatch(/inclusive/i);
  });
  test('invalid input is rejected by the zod schema', () => {
    expect(() => tool('delete_watch').parse({ watchId: 'abc' })).toThrow();
    expect(() => tool('search_events').parse({ filters: { reg: 'maybe' } })).toThrow();
  });
});

describe('read tools', () => {
  test('search_events returns compact JSON and maxRegistered is inclusive (R12)', async () => {
    const res = JSON.parse(await call('search_events', { filters: { maxRegistered: 7 } }));
    expect(res.total).toBe(1);
    expect(res.events[0]).toMatchObject({ id: 'e1', name: 'Event e1', store: 'Store One', registered: 7, capacity: 16, fee: 'SGD 10.00' });
    expect(res.events[0].start).toMatch(/Fri 4 Dec 8:00am/);
    expect(res.events[0].badges).toContain('open');
    expect(out.shownEvents).toEqual(['e1']);
  });
  test('search_events caps the list at 20 events', async () => {
    eventsRepo.upsertEvents(ctx.db, Array.from({ length: 30 }, (_, i) => mkEvent(`x${i}`, { startsAt: hrs(70 + i) })), NOW);
    const res = JSON.parse(await call('search_events', { filters: {} }));
    expect(res.total).toBe(33);
    expect(res.events).toHaveLength(20);
    expect(out.shownEvents).toHaveLength(5);
  });
  test('search_events spots=full', async () => {
    const res = JSON.parse(await call('search_events', { filters: { spots: 'full' } }));
    expect(res.events.map((e: any) => e.id)).toEqual(['full']);
  });
});

describe('write tools', () => {
  test('write tools create pending actions and do not change db until confirmed', async () => {
    const results = [
      await call('create_watch', { kind: 'new_events', filters: { types: ['NEXUS_NIGHT'] } }),
      await call('create_watch', { kind: 'spot', eventId: 'full' }),
      await call('add_favourite', { storeId: 's1' }),
      await call('mark_registered', { eventId: 'e1' }),
      await call('update_settings', { reminders: 'day', alertsPaused: true }),
    ];
    for (const r of results) expect(r).toMatch(/^Pending user confirmation: /);
    expect(out.pending.map((p) => p.kind)).toEqual(['create_watch', 'create_watch', 'add_favourite', 'mark_registered', 'update_settings']);
    expect(new Set(out.pending.map((p) => p.id)).size).toBe(5);
    for (const p of out.pending) expect(Buffer.byteLength(`ai:ok:${p.id}`)).toBeLessThanOrEqual(64);
    expect(out.pending[1]!.summary).toContain('Event full');
    expect(listWatches(ctx, U)).toEqual([]);
    expect(favRepo.list(ctx.db, U)).toEqual([]);
    expect(regRepo.isRegistered(ctx.db, U, 'e1')).toBe(false);
    expect(getSettings(ctx, U).reminders).toBe('both');
  });
  test('a write tool on something that does not exist returns an error, not a pending action', async () => {
    expect(await call('mark_registered', { eventId: 'nope' })).toMatch(/no event/i);
    expect(await call('create_watch', { kind: 'spot', eventId: 'e1' })).toMatch(/not full/i);
    expect(await call('delete_watch', { watchId: 99 })).toMatch(/no watch/i);
    expect(out.pending).toEqual([]);
  });
  test('create_watch refuses a player filter and normalises the window to all dates', async () => {
    expect(await call('create_watch', { kind: 'new_events', filters: { player: 'Alice' } })).toMatch(/can't filter by player/i);
    expect(out.pending).toEqual([]);
    await call('create_watch', { kind: 'new_events', filters: { types: ['NEXUS_NIGHT'], when: 'weekend' } });
    await applyPending(ctx, U, out.pending[0]!);
    expect(listWatches(ctx, U)[0]!.filters!.when).toEqual({ preset: 'all' });
  });
  test('get_event clips a long description without splitting an emoji', async () => {
    eventsRepo.applyDetail(ctx.db, {
      eventId: 'e1', description: '🎉'.repeat(2000), regPolicy: 'OPEN', countryCode: 'SG', registrationStartAt: null,
      registrationEndAt: null, matchFormat: null, structure: null, roundCount: null, deckSubmissionPolicy: null, status: null,
      endsAt: null, registered: 7, waitlisted: 0, capacity: 16, waitlistCapacity: 4, registrants: [],
    }, NOW);
    const desc: string = JSON.parse(await call('get_event', { id: 'e1' })).description;
    expect(desc.length).toBeLessThanOrEqual(1500);
    expect(desc).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  });
  test('applyPending(create_watch) creates the watch', async () => {
    await call('create_watch', { kind: 'new_events', name: 'Nexus nights', filters: { types: ['NEXUS_NIGHT'], maxRegistered: 7 } });
    const msg = await applyPending(ctx, U, out.pending[0]!);
    expect(msg).toMatch(/^✅/);
    const ws = listWatches(ctx, U);
    expect(ws).toHaveLength(1);
    expect(ws[0]).toMatchObject({ kind: 'new_events', name: 'Nexus nights' });
    expect(ws[0]!.filters).toMatchObject({ types: ['NEXUS_NIGHT'], maxRegistered: 7, area: 'SG' });
  });
  test('applyPending runs the other write actions', async () => {
    await call('add_favourite', { storeId: 's1' });
    await call('mark_registered', { eventId: 'e1' });
    await call('update_settings', { reminders: '2h', quietStart: '22:00' });
    for (const p of out.pending) expect(await applyPending(ctx, U, p)).toMatch(/^✅/);
    expect(favRepo.list(ctx.db, U)).toEqual(['s1']);
    expect(regRepo.isRegistered(ctx.db, U, 'e1')).toBe(true);
    expect(getSettings(ctx, U)).toMatchObject({ reminders: '2h', quiet: { start: '22:00' } });
  });
});
