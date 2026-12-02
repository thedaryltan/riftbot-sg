import { describe, test, expect, beforeEach, vi } from 'vitest';
import { makeCtx, recorder, mkEvent, detailFixture, NOW, at } from './helpers.js';
import { runWatchCheck } from '../../src/jobs/watchCheck.js';
import { runDetails } from '../../src/jobs/details.js';
import { createNotifier } from '../../src/jobs/notifier.js';
import { RiotError } from '../../src/riot/client.js';
import * as eventsRepo from '../../src/db/repos/events.js';
import * as watchRepo from '../../src/db/repos/watches.js';
import { kvGet } from '../../src/db/repos/kv.js';
import { createWatch } from '../../src/services/watches.js';

vi.mock('../../src/log.js', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const WAIT_ID = '117654678012312166'; // detail-waitlist: 16/16 + 2 waitlisted, OPEN
const CLOSED_ID = '117670305495672479'; // detail-closed: 16/24, CLOSED

let h: ReturnType<typeof makeCtx>;
let rec: ReturnType<typeof recorder>;
let sink: ReturnType<typeof createNotifier>;
beforeEach(() => {
  h = makeCtx();
  rec = recorder();
  sink = createNotifier(h.ctx, rec.send);
});

const withRegistered = (n: number) => {
  const d = detailFixture('detail-waitlist');
  d.registrantCounts = [{ status: 'REGISTERED', count: n }];
  return d;
};

describe('watch check', () => {
  test('watch check: spot fires once, re-arms after 30 min', async () => {
    eventsRepo.upsertEvents(h.ctx.db, [mkEvent(WAIT_ID, { registered: 16, capacity: 16, startsAt: '2026-12-02T11:30:00.000Z' })], NOW);
    const r = createWatch(h.ctx, 7, { kind: 'spot', eventId: WAIT_ID });
    expect(r.ok).toBe(true);
    const step = async (min: number, registered: number) => {
      h.setNow(at(min));
      h.riot.detail = async () => withRegistered(registered);
      await runWatchCheck(h.ctx, sink);
      return rec.sent.length;
    };
    expect(await step(0, 16)).toBe(0);
    expect(await step(2, 15)).toBe(1); // full -> spots: fires
    expect(rec.sent[0].text).toContain('A spot opened');
    expect(await step(4, 15)).toBe(1); // stays open: no repeat
    expect(await step(6, 16)).toBe(1); // full again
    expect(await step(8, 15)).toBe(1); // frees within 30 min of the last fire: throttled
    expect(await step(10, 16)).toBe(1);
    expect(await step(33, 15)).toBe(2); // re-armed
    expect(h.riot.detailCalls).toHaveLength(7);
    expect(watchRepo.listWatches(h.ctx.db, 7)).toHaveLength(1);
  });

  test('events more than 7 days out are polled at most every 30 min; nearer ones every run', async () => {
    const far = '2026-12-20T10:00:00.000Z'; // 18 days out
    const near = '2026-12-08T10:00:00.000Z'; // 6 days out
    eventsRepo.upsertEvents(h.ctx.db, [
      mkEvent(WAIT_ID, { registered: 16, capacity: 16, startsAt: far }),
      mkEvent(CLOSED_ID, { regPolicy: 'CLOSED', startsAt: near }),
    ], NOW);
    createWatch(h.ctx, 7, { kind: 'spot', eventId: WAIT_ID });
    createWatch(h.ctx, 7, { kind: 'reg_open', eventId: CLOSED_ID });
    h.riot.detail = async (id) => (id === WAIT_ID ? withRegistered(16) : detailFixture('detail-closed'));
    const callsFor = (id: string) => h.riot.detailCalls.filter((x) => x === id).length;
    for (let min = 0; min < 30; min += 2) { h.setNow(at(min)); await runWatchCheck(h.ctx, sink); }
    expect(callsFor(WAIT_ID)).toBe(1);
    expect(callsFor(CLOSED_ID)).toBe(15);
    h.setNow(at(30));
    await runWatchCheck(h.ctx, sink);
    expect(callsFor(WAIT_ID)).toBe(2);
  });

  test('a free-up suppressed by the throttle still fires once the window passes while spots remain', async () => {
    eventsRepo.upsertEvents(h.ctx.db, [mkEvent(WAIT_ID, { registered: 16, capacity: 16 })], NOW);
    createWatch(h.ctx, 7, { kind: 'spot', eventId: WAIT_ID });
    const step = async (min: number, registered: number) => {
      h.setNow(at(min));
      h.riot.detail = async () => withRegistered(registered);
      await runWatchCheck(h.ctx, sink);
      return rec.sent.length;
    };
    expect(await step(0, 16)).toBe(0);
    expect(await step(2, 15)).toBe(1); // fires
    expect(await step(6, 16)).toBe(1); // fills
    expect(await step(8, 15)).toBe(1); // frees inside the window: throttled
    expect(await step(20, 15)).toBe(1); // still inside the window
    expect(await step(33, 15)).toBe(2); // window passed, still free: fires
    expect(await step(35, 15)).toBe(2); // no repeat while it stays free
  });

  test('a sweep updating counts in between does not swallow the spot transition', async () => {
    eventsRepo.upsertEvents(h.ctx.db, [mkEvent(WAIT_ID, { registered: 16, capacity: 16 })], NOW);
    createWatch(h.ctx, 7, { kind: 'spot', eventId: WAIT_ID });
    h.riot.detail = async () => withRegistered(16);
    await runWatchCheck(h.ctx, sink);
    eventsRepo.upsertEvents(h.ctx.db, [mkEvent(WAIT_ID, { registered: 15, capacity: 16 })], NOW); // sweep saw it first
    h.setNow(at(2));
    h.riot.detail = async () => withRegistered(15);
    await runWatchCheck(h.ctx, sink);
    expect(rec.sent).toHaveLength(1);
  });

  test('reg_open watch fires on CLOSED→OPEN then is removed', async () => {
    eventsRepo.upsertEvents(h.ctx.db, [mkEvent(CLOSED_ID, { regPolicy: 'CLOSED', capacity: 24 })], NOW);
    expect(createWatch(h.ctx, 7, { kind: 'reg_open', eventId: CLOSED_ID }).ok).toBe(true);
    expect(createWatch(h.ctx, 8, { kind: 'reg_open', eventId: CLOSED_ID }).ok).toBe(true);
    h.riot.detail = async () => detailFixture('detail-closed');
    await runWatchCheck(h.ctx, sink);
    expect(rec.sent).toHaveLength(0);
    h.setNow(at(2));
    h.riot.detail = async () => ({ ...detailFixture('detail-closed'), registrationPolicy: 'OPEN' });
    await runWatchCheck(h.ctx, sink);
    expect(rec.sent.map((s) => s.tgId).sort()).toEqual([7, 8]);
    expect(rec.sent[0].text).toContain('Registration is now open');
    expect(h.riot.detailCalls).toEqual([CLOSED_ID, CLOSED_ID]); // one request per distinct event
    expect(watchRepo.listActiveWatches(h.ctx.db)).toHaveLength(0);
    await runWatchCheck(h.ctx, sink);
    expect(h.riot.detailCalls).toHaveLength(2);
  });

  test('ends watches whose event has started, without a request', async () => {
    eventsRepo.upsertEvents(h.ctx.db, [mkEvent('soon', { registered: 16, capacity: 16, startsAt: at(10) })], NOW);
    createWatch(h.ctx, 7, { kind: 'spot', eventId: 'soon' });
    h.setNow(at(11));
    await runWatchCheck(h.ctx, sink);
    expect(h.riot.detailCalls).toHaveLength(0);
    expect(watchRepo.listWatches(h.ctx.db, 7)).toHaveLength(0);
  });

  test('a Riot error is recorded and the other events are still checked', async () => {
    eventsRepo.upsertEvents(h.ctx.db, [mkEvent('a', { registered: 16, capacity: 16 }), mkEvent(WAIT_ID, { registered: 16, capacity: 16 })], NOW);
    createWatch(h.ctx, 7, { kind: 'spot', eventId: 'a' });
    createWatch(h.ctx, 7, { kind: 'spot', eventId: WAIT_ID });
    h.riot.detail = async (id) => { if (id === 'a') throw new RiotError('http', 'HTTP 502', 502); return withRegistered(10); };
    await runWatchCheck(h.ctx, sink);
    expect(rec.sent).toHaveLength(1);
    expect(JSON.parse(kvGet(h.ctx.db, 'riot:errors')!)).toEqual([NOW]);
    expect(h.riot.maxInFlight).toBe(1);
  });
});

describe('details', () => {
  test('fetches events needing detail sequentially, within the budget', async () => {
    eventsRepo.upsertEvents(h.ctx.db, [mkEvent(CLOSED_ID, { startsAt: at(60) }), mkEvent(WAIT_ID, { startsAt: at(120) }), mkEvent('later', { startsAt: at(180) })], NOW);
    h.riot.detail = async (id) => (id === CLOSED_ID ? detailFixture('detail-closed') : id === WAIT_ID ? detailFixture('detail-waitlist') : null);
    await runDetails(h.ctx, 2);
    expect(h.riot.detailCalls).toEqual([CLOSED_ID, WAIT_ID]);
    expect(h.riot.maxInFlight).toBe(1);
    expect(eventsRepo.getEvent(h.ctx.db, CLOSED_ID)).toMatchObject({ regPolicy: 'CLOSED', detailFetchedAt: NOW, registered: 16 });
    expect(eventsRepo.getDetail(h.ctx.db, WAIT_ID)!.registrants.length).toBeGreaterThan(0);
  });

  test('stops after 3 consecutive failures, records them, alerts admin; recovers later', async () => {
    eventsRepo.upsertEvents(h.ctx.db, ['a', 'b', 'c', 'd'].map((id, i) => mkEvent(id, { startsAt: at(60 + i) })), NOW);
    h.riot.detail = async () => { throw new RiotError('http', 'HTTP 500', 500); };
    await runDetails(h.ctx, 120, sink);
    expect(h.riot.detailCalls).toHaveLength(3);
    expect(JSON.parse(kvGet(h.ctx.db, 'riot:errors')!)).toHaveLength(3);
    expect(rec.sent.filter((s) => s.tgId === 1)).toHaveLength(1);
    h.riot.detail = async () => detailFixture('detail-closed');
    await runDetails(h.ctx, 120, sink);
    expect(rec.sent.filter((s) => s.tgId === 1)).toHaveLength(2);
    expect(rec.sent[1].text).toMatch(/recovered/i);
  });
});
