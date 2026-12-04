import { describe, test, expect, beforeEach, vi } from 'vitest';
import { makeCtx, recorder, pages, SEARCH_NODES, nodeIds, NOW } from './helpers.js';
import { runSweep } from '../../src/jobs/sweep.js';
import { createNotifier } from '../../src/jobs/notifier.js';
import { RiotError } from '../../src/riot/client.js';
import * as eventsRepo from '../../src/db/repos/events.js';
import * as regRepo from '../../src/db/repos/registrations.js';
import * as storesRepo from '../../src/db/repos/stores.js';
import { kvGet } from '../../src/db/repos/kv.js';
import { createWatch } from '../../src/services/watches.js';
import { DEFAULT_FILTERS } from '../../src/domain/types.js';
import { runCleanup } from '../../src/jobs/cleanup.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('../../src/log.js', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const P1 = SEARCH_NODES.slice(0, 7), P2 = SEARCH_NODES.slice(7, 14), P3 = SEARCH_NODES.slice(14);
const ALL = (): any[][] => [P1, P2, P3];
const netErr = () => new RiotError('network', 'socket hang up');

let h: ReturnType<typeof makeCtx>;
let rec: ReturnType<typeof recorder>;
let ping: ReturnType<typeof vi.fn>;
let sweep: () => Promise<void>;
beforeEach(() => {
  h = makeCtx();
  rec = recorder();
  h.ctx.config.healthcheckUrl = 'https://hc.example/ping';
  ping = vi.fn(async () => new Response('ok'));
  const sink = createNotifier(h.ctx, rec.send);
  sweep = () => runSweep(h.ctx, sink, { fetch: ping as unknown as typeof fetch });
});
const toUser = (id: number) => rec.sent.filter((s) => s.tgId === id);

describe('sweep', () => {
  test('pages until hasNextPage=false, upserts stores and events with inferred country, records status', async () => {
    h.riot.script = [pages(...ALL())];
    await sweep();
    expect(h.riot.searchCalls).toEqual([null, 'c1', 'c2']);
    expect(eventsRepo.listUpcoming(h.ctx.db, 'sg', NOW)).toHaveLength(20);
    expect(eventsRepo.getEvent(h.ctx.db, nodeIds(P1)[0])!.country).toBe('SG');
    expect(storesRepo.listStores(h.ctx.db, 'sg').length).toBeGreaterThan(10);
    expect(kvGet(h.ctx.db, 'sweep:lastSuccessAt')).toBe(NOW);
    expect(JSON.parse(kvGet(h.ctx.db, 'sweep:lastStatus')!)).toMatchObject({ at: NOW, ok: true, pages: 3, events: 20 });
    expect(kvGet(h.ctx.db, 'sweep:failStreak')).toBe('0');
    expect(ping).toHaveBeenCalledWith('https://hc.example/ping', expect.anything());
    expect(h.riot.maxInFlight).toBe(1);
  });

  test('sweep with page-3 failure marks nothing missing', async () => {
    const x = nodeIds(P3)[0];
    regRepo.mark(h.ctx.db, 7, x);
    h.riot.script = [pages(...ALL()), pages(P1, P2, netErr()), pages(P1, P2, P3.slice(1)), pages(P1, P2, netErr())];
    await sweep();
    await sweep();
    for (const id of nodeIds(P3)) expect(eventsRepo.getMissingSince(h.ctx.db, id)).toBeNull();
    expect(kvGet(h.ctx.db, 'sweep:failStreak')).toBe('1');
    expect(JSON.parse(kvGet(h.ctx.db, 'sweep:lastStatus')!)).toMatchObject({ ok: false, pages: 2, error: expect.stringContaining('socket hang up') });
    expect(JSON.parse(kvGet(h.ctx.db, 'riot:errors')!)).toHaveLength(1);
    expect(ping).toHaveBeenCalledTimes(1);

    await sweep(); // complete, without x: newly missing, no alert yet
    expect(eventsRepo.getMissingSince(h.ctx.db, x)).toBe(NOW);
    await sweep(); // incomplete again: no confirmation
    expect(rec.sent).toHaveLength(0);
  });

  test('a page with an unmappable node makes the sweep incomplete', async () => {
    h.riot.script = [pages(...ALL()), pages(P1, [...P2, { tournament: { id: 'bad' } }], P3.slice(1))];
    await sweep();
    await sweep();
    expect(eventsRepo.getMissingSince(h.ctx.db, nodeIds(P3)[0])).toBeNull();
    expect(JSON.parse(kvGet(h.ctx.db, 'sweep:lastStatus')!)).toMatchObject({ ok: true, complete: false });
  });

  test('sweep sends one batched new-event message per user', async () => {
    createWatch(h.ctx, 7, { kind: 'new_events' });
    createWatch(h.ctx, 7, { kind: 'new_events', filters: { when: { preset: '14d' }, reg: 'any', spots: 'any', area: 'SG', storeIds: [String(SEARCH_NODES[5].organizer.id)] } });
    createWatch(h.ctx, 8, { kind: 'new_events', name: 'Eight' });
    h.riot.script = [pages(SEARCH_NODES.slice(0, 5)), pages(...ALL())];
    await sweep(); // first successful sweep: baseline, no alerts
    expect(rec.sent).toHaveLength(0);
    await sweep();
    expect(toUser(7)).toHaveLength(1);
    expect(toUser(8)).toHaveLength(1);
    expect(toUser(7)[0].text).toContain('and 5 more');
    expect(toUser(8)[0].text).toContain('“Eight”');
    await sweep().catch(() => {}); // no more scripted sweeps: fails, sends nothing new
    expect(rec.sent.filter((s) => s.tgId !== 1)).toHaveLength(2);
  });

  test('a watch saved with the default 14-day search still alerts for a new event 30 days out', async () => {
    createWatch(h.ctx, 7, { kind: 'new_events', filters: DEFAULT_FILTERS });
    const far = structuredClone(P1[0]);
    far.tournament.id = 'far-away-1';
    far.tournament.startsAt = new Date(Date.parse(NOW) + 30 * 86400_000).toISOString();
    h.riot.script = [pages(...ALL()), pages([...P1, far], P2, P3)];
    await sweep(); // baseline
    await sweep();
    expect(toUser(7)).toHaveLength(1);
    expect(toUser(7)[0].text).toContain(far.tournament.name);
  });

  test('event_missing only after two complete sweeps', async () => {
    const x = nodeIds(P3)[5];
    regRepo.mark(h.ctx.db, 7, x);
    const without = P3.filter((n) => String(n.tournament.id) !== x);
    h.riot.script = [
      pages(...ALL()),
      pages(P1, P2, without),
      pages(P1, netErr()),
      pages(P1, P2, without),
      pages(P1, P2, without),
    ];
    await sweep();
    await sweep();
    expect(eventsRepo.getMissingSince(h.ctx.db, x)).toBe(NOW);
    expect(rec.sent).toHaveLength(0);
    await sweep();
    expect(rec.sent).toHaveLength(0);
    await sweep();
    expect(toUser(7)).toHaveLength(1);
    expect(toUser(7)[0].text).toContain('no longer listed');
    await sweep();
    expect(rec.sent).toHaveLength(1);
  });

  test('event_changed goes to registered users only', async () => {
    const x = nodeIds(P1)[0];
    regRepo.mark(h.ctx.db, 7, x);
    const moved = structuredClone(P1);
    moved[0].tournament.startsAt = '2026-12-02T12:30:00Z';
    h.riot.script = [pages(...ALL()), pages(moved, P2, P3)];
    await sweep();
    await sweep();
    expect(rec.sent).toHaveLength(1);
    expect(rec.sent[0].tgId).toBe(7);
    expect(rec.sent[0].text).toContain('changed');
  });

  test('3 consecutive failures raise an admin alert; success sends recovered', async () => {
    h.riot.script = [pages(netErr()), pages(netErr()), pages(netErr()), pages(netErr()), pages(...ALL())];
    await sweep();
    await sweep();
    expect(toUser(1)).toHaveLength(0);
    await sweep();
    expect(toUser(1)).toHaveLength(1);
    expect(toUser(1)[0].text).toMatch(/sweep failed 3 times/i);
    await sweep(); // 4th failure within the hour: throttled
    expect(toUser(1)).toHaveLength(1);
    await sweep();
    expect(toUser(1)).toHaveLength(2);
    expect(toUser(1)[1].text).toMatch(/recovered/i);
    expect(JSON.parse(kvGet(h.ctx.db, 'riot:errors')!)).toHaveLength(4);
  });

  test('a confirmed-missing event is not re-alerted after cleanup', async () => {
    const far = structuredClone(P1[0]);
    far.tournament.id = 'far1';
    far.tournament.startsAt = '2027-03-01T11:00:00Z';
    regRepo.mark(h.ctx.db, 7, 'far1');
    h.riot.script = [pages([...P1, far]), pages(P1), pages(P1), pages(P1)];
    await sweep();
    await sweep();
    await sweep();
    expect(toUser(7)).toHaveLength(1);
    const dir = mkdtempSync(join(tmpdir(), 'riftbot-bk-'));
    try {
      h.setNow('2027-01-15T00:00:00.000Z'); // 44 days later
      await runCleanup(h.ctx, { backupDir: dir });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    await sweep(); // far1 is confirmed missing again
    expect(toUser(7)).toHaveLength(1);
  });
});
