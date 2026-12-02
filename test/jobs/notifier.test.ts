import { describe, test, expect, beforeEach, vi } from 'vitest';
import { makeCtx, recorder, mkEvent, NOW, at } from './helpers.js';
import { createNotifier, flushHeld } from '../../src/jobs/notifier.js';
import * as eventsRepo from '../../src/db/repos/events.js';
import * as settingsRepo from '../../src/db/repos/settings.js';
import * as watchRepo from '../../src/db/repos/watches.js';
import type { Alert } from '../../src/domain/types.js';

vi.mock('../../src/log.js', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

let h: ReturnType<typeof makeCtx>;
let rec: ReturnType<typeof recorder>;
beforeEach(() => {
  h = makeCtx();
  rec = recorder();
  eventsRepo.upsertEvents(h.ctx.db, Array.from({ length: 14 }, (_, i) => mkEvent(`e${i}`, { name: `Night ${i}` })), NOW);
});

const newEvent = (userId: number, eventId: string, watchId = 1): Alert => ({ userId, kind: 'new_event', eventId, watchId });

describe('notifier', () => {
  test('combines new_event alerts into one message per user, ≤ 10 listed + and N more + See all', async () => {
    const w = watchRepo.createWatch(h.ctx.db, { userId: 7, kind: 'new_events', name: 'Nights', filters: { when: { preset: '14d' }, reg: 'any', spots: 'any', area: 'SG' }, eventId: null, paused: false }, NOW);
    const sink = createNotifier(h.ctx, rec.send);
    await sink.deliver([
      ...Array.from({ length: 14 }, (_, i) => newEvent(7, `e${i}`, w.id)),
      newEvent(8, 'e0', 99),
    ]);
    expect(rec.sent.map((s) => s.tgId).sort()).toEqual([7, 8]);
    const m7 = rec.sent.find((s) => s.tgId === 7)!;
    expect(m7.text).toContain('New events for “Nights”');
    expect(m7.text.split('\n').filter((l) => l.startsWith('•'))).toHaveLength(10);
    expect(m7.text).toContain('and 4 more');
    expect(JSON.stringify(m7.keyboard)).toContain('See all');
  });

  test('dedupes: the same alert is never sent twice', async () => {
    const sink = createNotifier(h.ctx, rec.send);
    const a: Alert = { userId: 7, kind: 'event_changed', eventId: 'e1', watchId: null, payload: { fields: ['startsAt'] } };
    await sink.deliver([a]);
    await sink.deliver([a]);
    expect(rec.sent).toHaveLength(1);
    expect(rec.sent[0].text).toContain('Night 1 changed');
  });

  test('a user with alertsPaused gets nothing', async () => {
    settingsRepo.saveSettings(h.ctx.db, 7, { ...settingsRepo.defaultSettings(), alertsPaused: true });
    const sink = createNotifier(h.ctx, rec.send);
    await sink.deliver([newEvent(7, 'e1'), { userId: 7, kind: 'reminder_2h', eventId: 'e1', watchId: null }]);
    expect(rec.sent).toHaveLength(0);
  });

  test('render can be injected', async () => {
    const sink = createNotifier(h.ctx, rec.send, {
      alert: (a) => ({ text: `custom ${a.kind}`, keyboard: 'kb' }),
      newEventBatch: (as) => ({ text: `batch ${as.length}` }),
    });
    await sink.deliver([{ userId: 7, kind: 'reg_open', eventId: 'e1', watchId: 3 }, newEvent(7, 'e2'), newEvent(7, 'e3')]);
    expect(rec.sent.map((s) => s.text).sort()).toEqual(['batch 2', 'custom reg_open']);
    expect(rec.sent.find((s) => s.text === 'custom reg_open')!.keyboard).toBe('kb');
  });

  test('a failing send does not block other users and is retried later', async () => {
    let fail = true;
    const sent: number[] = [];
    const sink = createNotifier(h.ctx, async (tgId) => { if (tgId === 7 && fail) throw new Error('boom'); sent.push(tgId); });
    const alerts: Alert[] = [{ userId: 7, kind: 'reminder_2h', eventId: 'e1', watchId: null }, { userId: 8, kind: 'reminder_2h', eventId: 'e1', watchId: null }];
    await sink.deliver(alerts);
    expect(sent).toEqual([8]);
    fail = false;
    await sink.deliver(alerts);
    expect(sent).toEqual([8, 7]);
  });

  test('quiet hours hold new_event but not reminder_2h; flushHeld sends one summary', async () => {
    settingsRepo.saveSettings(h.ctx.db, 7, { ...settingsRepo.defaultSettings(), quiet: { enabled: true, start: '23:00', end: '08:00' } });
    h.setNow('2026-12-02T16:00:00.000Z'); // 00:00 SGT
    const sink = createNotifier(h.ctx, rec.send);
    await sink.deliver([
      newEvent(7, 'e1'), newEvent(7, 'e2'),
      { userId: 7, kind: 'reminder_day', eventId: 'e3', watchId: null },
      { userId: 7, kind: 'reminder_2h', eventId: 'e4', watchId: null },
    ]);
    expect(rec.sent).toHaveLength(1);
    expect(rec.sent[0].text).toContain('In 2 hours: Night 4');

    await flushHeld(h.ctx, sink); // still quiet
    expect(rec.sent).toHaveLength(1);

    // held alerts are recorded as sent: re-delivery during quiet hours does not queue again
    await sink.deliver([newEvent(7, 'e1')]);

    h.setNow('2026-12-03T00:30:00.000Z'); // 08:30 SGT
    await flushHeld(h.ctx, sink);
    expect(rec.sent).toHaveLength(2);
    const summary = rec.sent[1].text;
    expect(summary).toContain('Night 1');
    expect(summary).toContain('Night 2');
    expect(summary).toContain('⏰ Fri 4 Dec: Night 3 at 8:00am'); // held text carries the date, not "Tomorrow"
    expect(summary).not.toContain('Tomorrow');
    expect(summary.match(/Night 1\b/g)).toHaveLength(1);
    await flushHeld(h.ctx, sink);
    expect(rec.sent).toHaveLength(2);
  });

  test('admin issue throttled to once per hour, recovery sent once', async () => {
    const sink = createNotifier(h.ctx, rec.send);
    await sink.adminRecovered('sweep'); // never raised: nothing
    expect(rec.sent).toHaveLength(0);
    await sink.admin('sweep', 'sweep failed 3 times');
    h.setNow(at(30));
    await sink.admin('sweep', 'sweep failed 4 times');
    expect(rec.sent).toHaveLength(1);
    expect(rec.sent[0]).toMatchObject({ tgId: 1 });
    expect(rec.sent[0].text).toContain('sweep failed 3 times');
    await sink.admin('details', 'other issue');
    expect(rec.sent).toHaveLength(2);
    h.setNow(at(61));
    await sink.admin('sweep', 'sweep failed 5 times');
    expect(rec.sent).toHaveLength(3);
    await sink.adminRecovered('sweep');
    await sink.adminRecovered('sweep');
    expect(rec.sent).toHaveLength(4);
    expect(rec.sent[3].text).toMatch(/recovered/i);
    // a fresh raise after recovery is sent at once
    await sink.admin('sweep', 'again');
    expect(rec.sent).toHaveLength(5);
  });
});
