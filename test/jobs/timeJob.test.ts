import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeCtx, recorder, mkEvent, NOW, at } from './helpers.js';
import { runTimeJob } from '../../src/jobs/timeJob.js';
import { runCleanup, backupDb } from '../../src/jobs/cleanup.js';
import { createNotifier } from '../../src/jobs/notifier.js';
import * as eventsRepo from '../../src/db/repos/events.js';
import * as regRepo from '../../src/db/repos/registrations.js';
import * as settingsRepo from '../../src/db/repos/settings.js';
import * as watchRepo from '../../src/db/repos/watches.js';
import { createInvite } from '../../src/db/repos/invites.js';
import { kvGet, kvSet } from '../../src/db/repos/kv.js';

vi.mock('../../src/log.js', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

let h: ReturnType<typeof makeCtx>;
let rec: ReturnType<typeof recorder>;
let sink: ReturnType<typeof createNotifier>;
beforeEach(() => {
  h = makeCtx();
  rec = recorder();
  sink = createNotifier(h.ctx, rec.send);
});

describe('time job', () => {
  test('sends due reminders once each', async () => {
    eventsRepo.upsertEvents(h.ctx.db, [mkEvent('e1', { name: 'Skirmish', startsAt: '2026-12-03T11:00:00.000Z' })], NOW); // 19:00 SGT Thu
    regRepo.mark(h.ctx.db, 7, 'e1');
    h.setNow('2026-12-02T11:59:00.000Z'); // 19:59 SGT the day before
    await runTimeJob(h.ctx, sink);
    expect(rec.sent).toHaveLength(0);
    h.setNow('2026-12-02T12:00:00.000Z'); // 20:00 SGT
    await runTimeJob(h.ctx, sink);
    await runTimeJob(h.ctx, sink);
    expect(rec.sent.map((s) => s.text)).toEqual(['⏰ Tomorrow (Thu 3 Dec): Skirmish at 7:00pm']);
    h.setNow('2026-12-03T09:00:00.000Z');
    await runTimeJob(h.ctx, sink);
    expect(rec.sent).toHaveLength(2);
    expect(rec.sent[1].text).toContain('In 2 hours: Skirmish');
  });

  test('marking registered on the event day sends no day-before reminder', async () => {
    eventsRepo.upsertEvents(h.ctx.db, [mkEvent('e1', { name: 'Skirmish', startsAt: '2026-12-03T10:00:00.000Z' })], NOW); // 18:00 SGT Thu
    h.setNow('2026-12-03T08:30:00.000Z'); // 16:30 SGT on the event day
    regRepo.mark(h.ctx.db, 7, 'e1');
    await runTimeJob(h.ctx, sink);
    expect(rec.sent.map((s) => s.text)).toEqual([expect.stringContaining('In 2 hours: Skirmish')]);
    expect(rec.sent.some((s) => /Tomorrow/.test(s.text))).toBe(false);
  });

  test('a day-before reminder held by quiet hours is flushed with its date, not "Tomorrow"', async () => {
    settingsRepo.saveSettings(h.ctx.db, 7, { ...settingsRepo.defaultSettings(), quiet: { enabled: true, start: '19:00', end: '07:00' } });
    eventsRepo.upsertEvents(h.ctx.db, [mkEvent('e1', { name: 'Skirmish', startsAt: '2026-12-03T11:00:00.000Z' })], NOW); // 19:00 SGT Thu
    regRepo.mark(h.ctx.db, 7, 'e1');
    h.setNow('2026-12-02T12:00:00.000Z'); // 20:00 SGT Wed, inside quiet hours: held
    await runTimeJob(h.ctx, sink);
    expect(rec.sent).toHaveLength(0);
    h.setNow('2026-12-02T23:00:00.000Z'); // 07:00 SGT Thu, the event day: quiet hours over
    await runTimeJob(h.ctx, sink);
    expect(rec.sent).toHaveLength(1);
    expect(rec.sent[0].text).toContain('⏰ Thu 3 Dec: Skirmish at 7:00pm');
    expect(rec.sent[0].text).not.toContain('Tomorrow');
    await runTimeJob(h.ctx, sink);
    expect(rec.sent).toHaveLength(1);
  });

  test('register follow-up waits out quiet hours and then arrives with its Yes/No buttons', async () => {
    settingsRepo.saveSettings(h.ctx.db, 7, { ...settingsRepo.defaultSettings(), quiet: { enabled: true, start: '23:00', end: '08:00' } });
    eventsRepo.upsertEvents(h.ctx.db, [mkEvent('e1', { name: 'Cup' })], NOW);
    kvSet(h.ctx.db, 'followup:7:e1', '2026-12-02T15:30:00.000Z'); // 23:30 SGT
    h.setNow('2026-12-02T15:40:00.000Z');
    await runTimeJob(h.ctx, sink);
    h.setNow('2026-12-02T23:59:00.000Z'); // 07:59 SGT
    await runTimeJob(h.ctx, sink);
    expect(rec.sent).toHaveLength(0);
    h.setNow('2026-12-03T00:00:00.000Z'); // 08:00 SGT
    await runTimeJob(h.ctx, sink);
    expect(rec.sent).toHaveLength(1);
    expect(rec.sent[0].text).toBe('Did you register for Cup?');
    expect(rec.sent[0].keyboard).toEqual([[{ text: 'Yes', data: 'e:reg:e1' }, { text: 'No', data: 'e:noreg:e1' }]]);
    await runTimeJob(h.ctx, sink);
    expect(rec.sent).toHaveLength(1);
  });

  test('flushes held alerts once quiet hours end', async () => {
    settingsRepo.saveSettings(h.ctx.db, 7, { ...settingsRepo.defaultSettings(), quiet: { enabled: true, start: '23:00', end: '08:00' } });
    eventsRepo.upsertEvents(h.ctx.db, [mkEvent('e1')], NOW);
    h.setNow('2026-12-02T16:00:00.000Z');
    await sink.deliver([{ userId: 7, kind: 'new_event', eventId: 'e1', watchId: 1 }]);
    await runTimeJob(h.ctx, sink);
    expect(rec.sent).toHaveLength(0);
    h.setNow('2026-12-03T00:00:00.000Z');
    await runTimeJob(h.ctx, sink);
    expect(rec.sent).toHaveLength(1);
  });

  test('register follow-up 5 min after the link tap, asked once, skipped when already registered', async () => {
    eventsRepo.upsertEvents(h.ctx.db, [mkEvent('e1', { name: 'Cup' }), mkEvent('e2')], NOW);
    kvSet(h.ctx.db, 'followup:7:e1', NOW);
    kvSet(h.ctx.db, 'followup:8:e2', NOW);
    regRepo.mark(h.ctx.db, 8, 'e2');
    h.setNow(at(4));
    await runTimeJob(h.ctx, sink);
    expect(rec.sent).toHaveLength(0);
    h.setNow(at(5));
    await runTimeJob(h.ctx, sink);
    expect(rec.sent).toEqual([expect.objectContaining({ tgId: 7, text: expect.stringContaining('Did you register for Cup?') })]);
    expect(kvGet(h.ctx.db, 'followup:7:e1')).toBeNull();
    expect(kvGet(h.ctx.db, 'followup:8:e2')).toBeNull();
    kvSet(h.ctx.db, 'followup:7:e1', at(5)); // tapped again
    h.setNow(at(20));
    await runTimeJob(h.ctx, sink);
    expect(rec.sent).toHaveLength(1);
  });
});

describe('cleanup', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'riftbot-bk-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test('deletes past events, expired invites and ended watches, then backs up', async () => {
    eventsRepo.upsertEvents(h.ctx.db, [
      mkEvent('old', { startsAt: '2026-11-30T10:00:00.000Z' }),
      mkEvent('recent', { startsAt: '2026-12-01T10:00:00.000Z' }),
      mkEvent('started', { startsAt: at(-5), registered: 16, capacity: 16 }),
      mkEvent('future', { registered: 16, capacity: 16 }),
    ], '2026-11-01T00:00:00.000Z');
    createInvite(h.ctx.db, '2026-11-20T00:00:00.000Z'); // expired 11-27
    const fresh = createInvite(h.ctx.db, NOW);
    const w1 = watchRepo.createWatch(h.ctx.db, { userId: 7, kind: 'spot', name: null, filters: null, eventId: 'started', paused: false }, NOW);
    watchRepo.createWatch(h.ctx.db, { userId: 7, kind: 'spot', name: null, filters: null, eventId: 'future', paused: false }, NOW);
    watchRepo.createWatch(h.ctx.db, { userId: 7, kind: 'reg_open', name: null, filters: null, eventId: 'old', paused: true }, NOW);

    await runCleanup(h.ctx, { backupDir: dir });
    expect(eventsRepo.getEvent(h.ctx.db, 'old')).toBeNull();
    expect(eventsRepo.getEvent(h.ctx.db, 'recent')).not.toBeNull();
    const codes = (h.ctx.db.prepare('SELECT code FROM invites').all() as { code: string }[]).map((r) => r.code);
    expect(codes).toEqual([fresh]);
    expect(watchRepo.listWatches(h.ctx.db, 7).map((w) => w.eventId)).toEqual(['future']);
    expect(w1.id).toBeGreaterThan(0);
    expect(readdirSync(dir)).toEqual(['riftbot-20261202.db']);
  });

  test('backup keeps the newest 7', async () => {
    for (let d = 20; d <= 28; d++) writeFileSync(join(dir, `riftbot-202611${d}.db`), '');
    writeFileSync(join(dir, 'other.txt'), '');
    const path = await backupDb(h.ctx.db, dir, NOW);
    expect(path).toBe(join(dir, 'riftbot-20261202.db'));
    expect(readdirSync(dir).sort()).toEqual([
      'other.txt', 'riftbot-20261123.db', 'riftbot-20261124.db', 'riftbot-20261125.db', 'riftbot-20261126.db',
      'riftbot-20261127.db', 'riftbot-20261128.db', 'riftbot-20261202.db',
    ]);
  });
});
