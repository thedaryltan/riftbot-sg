import { describe, test, expect, vi } from 'vitest';
import { GrammyError } from 'grammy';
import { makeBot } from './helpers.js';
import { mkEvent, NOW } from '../jobs/helpers.js';
import { createNotifier } from '../../src/jobs/notifier.js';
import { makeSend, renderAlert, renderNewEventBatch, telegramRenderer } from '../../src/bot/screens/alerts.js';
import * as eventsRepo from '../../src/db/repos/events.js';
import * as settingsRepo from '../../src/db/repos/settings.js';
import * as regRepo from '../../src/db/repos/registrations.js';
import * as watchRepo from '../../src/db/repos/watches.js';
import type { Alert } from '../../src/domain/types.js';

vi.mock('../../src/log.js', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const e = mkEvent('e1', { name: 'Nexus <Night> & Co', storeName: 'Store "A"', registered: 15, capacity: 16 });
const al = (kind: Alert['kind'], payload?: Record<string, unknown>): Alert => ({ userId: 7, kind, eventId: 'e1', watchId: null, payload });
const buttons = (s: { keyboard: { inline_keyboard: { text: string; callback_data?: string }[][] } }) => s.keyboard.inline_keyboard.flat();

describe('renderAlert', () => {
  test.each([
    ['spot_open', '🎟 A spot opened: Nexus &lt;Night&gt; &amp; Co (15/16)'],
    ['reg_open', '🔓 Registration is now open: Nexus &lt;Night&gt; &amp; Co'],
    ['event_changed', '⚠️ Nexus &lt;Night&gt; &amp; Co changed: time'],
    ['event_missing', '⚠️ Nexus &lt;Night&gt; &amp; Co is no longer listed — it may be cancelled'],
    ['reminder_day', '⏰ Tomorrow (Fri 4 Dec): Nexus &lt;Night&gt; &amp; Co at 8:00am'],
    ['reminder_2h', '⏰ In 2 hours: Nexus &lt;Night&gt; &amp; Co at Store &quot;A&quot;'],
  ] as const)('%s', (kind, text) => {
    const s = renderAlert(al(kind, kind === 'event_changed' ? { fields: ['startsAt'] } : undefined), e);
    expect(s.text).toContain(text);
    expect(s.parseMode).toBe('HTML');
    expect(buttons(s)).toEqual([{ text: 'Open event', callback_data: 'e:e1' }]);
  });

  test('a held reminder_day shows only the date (it may be read on the event day)', () => {
    const s = renderAlert(al('reminder_day'), e, { held: true });
    expect(s.text).toBe('⏰ Fri 4 Dec: Nexus &lt;Night&gt; &amp; Co at 8:00am');
  });

  test('register_followup has Yes/No', () => {
    const s = renderAlert(al('register_followup'), e);
    expect(s.text).toBe('Did you register for Nexus &lt;Night&gt; &amp; Co?');
    expect(buttons(s).map((b) => b.text)).toEqual(['Yes', 'No']);
    expect(buttons(s).every((b) => Buffer.byteLength(b.callback_data!) <= 64)).toBe(true);
  });
});

describe('new event batch', () => {
  test('14 events: 10 lines, and 4 more, See all within 64 bytes', async () => {
    const { ctx, bot, cb, send, calls } = makeBot();
    const evs = Array.from({ length: 14 }, (_, i) => mkEvent(`e${i}`, { name: `Night ${i}` }));
    eventsRepo.upsertEvents(ctx.db, evs, NOW);
    const r = telegramRenderer(ctx).newEventBatch(evs.map((x) => ({ userId: 7, kind: 'new_event' as const, eventId: x.id, watchId: 1 })), evs, 'Nights');
    expect(r.text.split('\n').filter((l) => l.startsWith('•'))).toHaveLength(10);
    expect(r.text).toContain('and 4 more');
    const see = r.keyboard.inline_keyboard.flat()[0]!;
    expect(see.text).toBe('See all');
    expect(Buffer.byteLength(see.callback_data!)).toBeLessThanOrEqual(64);
    // tap it: shows the batch as a list
    ctx.config.adminTelegramId; // users: admin is allowed
    await send(cb(ctx.config.adminTelegramId, see.callback_data!));
    const edit = calls.find((c) => c.method === 'editMessageText')!;
    expect(edit.payload.text).toContain('14 events');
    const rows = edit.payload.reply_markup.inline_keyboard.flat();
    expect(rows.filter((b: any) => b.callback_data.startsWith('e:'))).toHaveLength(5);
    void bot;
  });

  test('stale batch key answers gracefully', async () => {
    const { ctx, cb, send, calls } = makeBot();
    await send(cb(ctx.config.adminTelegramId, 'nb:zzzz:0'));
    expect(calls.some((c) => c.method === 'answerCallbackQuery' && c.payload.text === 'No longer available')).toBe(true);
  });

  test('pure renderer works without kv', () => {
    expect(renderNewEventBatch([], [e], 'W').text).toContain('New events for “W”');
  });
});

describe('follow-up routes', () => {
  test('Yes marks registered and removes the spot watch; No does not', async () => {
    const { ctx, cb, send } = makeBot();
    const admin = ctx.config.adminTelegramId;
    eventsRepo.upsertEvents(ctx.db, [mkEvent('e1', { name: 'N' })], NOW);
    watchRepo.createWatch(ctx.db, { userId: admin, kind: 'spot', name: null, filters: null, eventId: 'e1', paused: false }, NOW);
    await send(cb(admin, 'fu:n:e1'));
    expect(regRepo.isRegistered(ctx.db, admin, 'e1')).toBe(false);
    await send(cb(admin, 'fu:y:e1'));
    expect(regRepo.isRegistered(ctx.db, admin, 'e1')).toBe(true);
    expect(watchRepo.listWatches(ctx.db, admin).filter((w) => w.kind === 'spot')).toHaveLength(0);
  });

  test('unknown event is stale', async () => {
    const { ctx, cb, send, calls } = makeBot();
    await send(cb(ctx.config.adminTelegramId, 'fu:y:nope'));
    expect(calls.some((c) => c.payload?.text === 'No longer available')).toBe(true);
  });
});

describe('makeSend 403 handling', () => {
  const blocked = () => new GrammyError('Forbidden', { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }, 'sendMessage', {});

  test('403 pauses alerts and does not throw; the notifier survives', async () => {
    const { ctx } = makeBot();
    eventsRepo.upsertEvents(ctx.db, [mkEvent('e1', {})], NOW);
    const sendMessage = vi.fn().mockRejectedValue(blocked());
    const send = makeSend({ api: { sendMessage } } as any, ctx);
    const sink = createNotifier(ctx, send, telegramRenderer(ctx));
    await expect(sink.deliver([al('reg_open')])).resolves.toBeUndefined();
    expect(settingsRepo.getSettings(ctx.db, 7).alertsPaused).toBe(true);
    await sink.deliver([al('reminder_2h')]);
    expect(sendMessage).toHaveBeenCalledTimes(1); // later alerts skipped: paused
  });

  test('other errors still propagate; HTML parse failure retries as plain text', async () => {
    const { ctx } = makeBot();
    const boom = vi.fn().mockRejectedValue(new GrammyError('x', { ok: false, error_code: 500, description: 'oops' }, 'sendMessage', {}));
    await expect(makeSend({ api: { sendMessage: boom } } as any, ctx)(7, 'hi')).rejects.toThrow();
    const parse = new GrammyError('x', { ok: false, error_code: 400, description: "Bad Request: can't parse entities" }, 'sendMessage', {});
    const sm = vi.fn().mockRejectedValueOnce(parse).mockResolvedValueOnce({});
    await makeSend({ api: { sendMessage: sm } } as any, ctx)(7, '<b>x</b> a');
    expect(sm.mock.calls[1]![1]).toBe('x a');
    expect(sm.mock.calls[1]![2]).not.toHaveProperty('parse_mode');
  });

});
