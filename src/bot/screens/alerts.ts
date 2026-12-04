import { randomBytes } from 'node:crypto';
import { GrammyError, InlineKeyboard, type Bot } from 'grammy';
import { encodeCb } from '../callbacks.js';
import { backHomeRow, clip, esc, showScreen, type Screen } from '../ui.js';
import type { Router } from '../router.js';
import { dayReminderText, type AlertRenderer, type RenderOpts, type Send } from '../../jobs/notifier.js';
import type { Alert, RiftEvent } from '../../domain/types.js';
import { addNumberButtons, eventListText, eventTime } from './results.js';
import { formatSgt } from '../../time.js';
import { log } from '../../log.js';
import { kvGet, kvSet } from '../../db/repos/kv.js';
import { getEvent } from '../../db/repos/events.js';
import { markRegistered } from '../../services/registrations.js';
import { updateSettings } from '../../services/settings.js';
import type { Ctx } from '../../services/events.js';

const MAX_TEXT = 4096;
const BATCH_LIST = 10;
const BATCH_PAGE = 5;
const FIELD_LABEL: Record<string, string> = { startsAt: 'time', address: 'location', storeId: 'store' };

const openRow = (e: RiftEvent) => new InlineKeyboard().text('Open event', encodeCb('e', e.id));

/** One alert as a screen. Every alert has an `Open event` button (`e:<id>`); the follow-up has Yes/No instead. */
export function renderAlert(a: Alert, e: RiftEvent, opts: RenderOpts = {}): Screen {
  const name = esc(clip(e.name || '(unnamed)', 120));
  const html = (text: string, keyboard = openRow(e)): Screen => ({ text, keyboard, parseMode: 'HTML' });
  switch (a.kind) {
    case 'spot_open': {
      const reg = typeof a.payload?.registered === 'number' ? a.payload.registered : e.registered;
      const cap = typeof a.payload?.capacity === 'number' ? a.payload.capacity : e.capacity;
      return html(`🎟 A spot opened: ${name} (${reg}/${cap})`);
    }
    case 'reg_open':
      return html(`🔓 Registration is now open: ${name}`);
    case 'event_changed': {
      const fields = Array.isArray(a.payload?.fields) ? (a.payload.fields as string[]) : [];
      const what = fields.map((f) => FIELD_LABEL[f] ?? f).join(', ') || 'details';
      return html(`⚠️ ${name} changed: ${esc(what)}\nNow: ${esc(eventTime(e.startsAt))} at ${esc(clip(e.storeName, 60))}`);
    }
    case 'event_missing':
      return html(`⚠️ ${name} is no longer listed — it may be cancelled`);
    case 'reminder_day':
      return html(dayReminderText(name, e.startsAt, opts.held));
    case 'reminder_2h':
      return html(`⏰ In 2 hours: ${name} at ${esc(clip(e.storeName, 60))}`);
    case 'register_followup':
      return html(`Did you register for ${name}?`, new InlineKeyboard().text('Yes', encodeCb('fu', 'y', e.id)).text('No', encodeCb('fu', 'n', e.id)));
    case 'new_event':
      return renderNewEventBatch([a], [e], 'your watch');
  }
}

/** Up to 10 lines, `and N more`, and a `See all` button (`seeAllCb`, default Home-safe `w`). */
export function renderNewEventBatch(_alerts: Alert[], events: RiftEvent[], watchName: string, seeAllCb: string = encodeCb('w')): Screen {
  const lines = events.slice(0, BATCH_LIST).map((e) => `• ${esc(eventTime(e.startsAt))} · ${esc(clip(e.name || '(unnamed)', 80))} · ${esc(clip(e.storeName, 40))}`);
  if (events.length > BATCH_LIST) lines.push(`and ${events.length - BATCH_LIST} more`);
  return {
    text: clip(`🆕 New events for “${esc(clip(watchName, 60))}”\n${lines.join('\n')}`, MAX_TEXT),
    keyboard: new InlineKeyboard().text('See all', seeAllCb),
    parseMode: 'HTML',
  };
}

/** The renderer the notifier uses. Stores each batch's event ids in kv so `See all` stays within 64 bytes. */
export function telegramRenderer(ctx: Ctx): AlertRenderer<InlineKeyboard> {
  const out = (s: Screen) => ({ text: s.text, keyboard: s.keyboard });
  return {
    alert: (a, e, opts) => out(renderAlert(a, e, opts)),
    newEventBatch(alerts, events, watchName) {
      const key = randomBytes(4).toString('hex');
      kvSet(ctx.db, `batch:${key}`, JSON.stringify({ at: ctx.now(), ids: events.map((e) => e.id), name: watchName }));
      return out(renderNewEventBatch(alerts, events, watchName, encodeCb('nb', key, 0)));
    },
  };
}

/** Paged list of a batch's events, each opening the event. */
export function renderBatchList(events: RiftEvent[], key: string, page: number, watchName: string): Screen {
  const pages = Math.max(1, Math.ceil(events.length / BATCH_PAGE));
  const p = Math.min(Math.max(page, 0), pages - 1);
  const kb = new InlineKeyboard();
  const slice = events.slice(p * BATCH_PAGE, (p + 1) * BATCH_PAGE);
  const start = p * BATCH_PAGE + 1;
  addNumberButtons(kb, slice, start);
  if (p > 0) kb.text('◀ Prev', encodeCb('nb', key, p - 1));
  if (p < pages - 1) kb.text('Next ▶', encodeCb('nb', key, p + 1));
  if (pages > 1) kb.row();
  for (const b of backHomeRow()) kb.text(b.text, b.callback_data);
  return {
    text: `🆕 <b>New events for “${esc(clip(watchName, 60))}”</b> · ${events.length} event${events.length === 1 ? '' : 's'} · page ${p + 1}/${pages}`
      + (slice.length ? `\n\n${eventListText(slice, start)}\n\nTap a number to open the event.` : ''),
    keyboard: kb.row(),
    parseMode: 'HTML',
  };
}

export function registerAlertScreens(router: Router, ctx: Ctx): void {
  router.register('fu', async (c, [action, id]) => {
    const uid = c.from?.id;
    const e = id ? getEvent(ctx.db, id) : null;
    if (uid == null || !e || (action !== 'y' && action !== 'n')) return router.stale(c);
    const name = esc(clip(e.name || '(unnamed)', 120));
    if (action === 'y') {
      markRegistered(ctx, uid, id!);
      await showScreen(c, { text: `✅ Marked as registered for ${name}. I'll remind you before it starts.`, keyboard: openRow(e), parseMode: 'HTML' });
    } else {
      await showScreen(c, { text: `No problem — ${name} is not marked as registered.`, keyboard: openRow(e), parseMode: 'HTML' });
    }
  });

  router.register('nb', async (c, [key, pageStr]) => {
    const raw = key ? kvGet(ctx.db, `batch:${key}`) : null;
    const page = Number(pageStr ?? 0);
    if (!raw || !Number.isInteger(page)) return router.stale(c);
    let data: { ids: string[]; name: string };
    try { data = JSON.parse(raw); } catch { return router.stale(c); }
    const events = data.ids.map((id) => getEvent(ctx.db, id)).filter((e): e is RiftEvent => !!e);
    if (!events.length) return router.stale(c);
    await showScreen(c, renderBatchList(events, key!, page, data.name));
  });
}

/**
 * Send function for the notifier. Messages are HTML; a parse failure retries as plain text.
 * A 403 (the user blocked the bot) is logged and pauses that user's alerts instead of throwing.
 */
export function makeSend(bot: Pick<Bot, 'api'>, ctx: Ctx): Send<InlineKeyboard> {
  return async (tgId, text, keyboard) => {
    try {
      try {
        await bot.api.sendMessage(tgId, text, { parse_mode: 'HTML', ...(keyboard ? { reply_markup: keyboard } : {}) });
      } catch (e) {
        if (!(e instanceof GrammyError) || e.error_code !== 400 || !/parse entities/i.test(e.description)) throw e;
        await bot.api.sendMessage(tgId, text.replace(/<[^>]+>/g, ''), keyboard ? { reply_markup: keyboard } : {});
      }
    } catch (e) {
      if (e instanceof GrammyError && e.error_code === 403) {
        log.warn({ userId: tgId, description: e.description }, 'user blocked the bot; pausing their alerts');
        updateSettings(ctx, tgId, { alertsPaused: true });
        return;
      }
      throw e;
    }
  };
}
