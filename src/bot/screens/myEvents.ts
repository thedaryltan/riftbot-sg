import { InlineKeyboard } from 'grammy';
import { encodeCb } from '../callbacks.js';
import { backHomeRow, showScreen, type BotContext, type Screen } from '../ui.js';
import type { Router } from '../router.js';
import { addNumberButtons, eventListText, RESULTS_PER_PAGE } from './results.js';
import { myEvents, unmarkRegistered } from '../../services/registrations.js';
import type { Ctx } from '../../services/events.js';
import type { RiftEvent } from '../../domain/types.js';

export function renderMyEvents(rows: RiftEvent[], page = 0): Screen {
  const pages = Math.max(1, Math.ceil(rows.length / RESULTS_PER_PAGE));
  const p = Math.min(Math.max(0, page), pages - 1);
  const start = p * RESULTS_PER_PAGE + 1;
  const slice = rows.slice(p * RESULTS_PER_PAGE, (p + 1) * RESULTS_PER_PAGE);
  const kb = new InlineKeyboard();
  addNumberButtons(kb, slice, start);
  addNumberButtons(kb, slice, start, (e) => encodeCb('me', 'x', e.id), '✖ ');
  if (p > 0) kb.text('◀ Prev', encodeCb('me', 'p', p - 1));
  if (p < pages - 1) kb.text('Next ▶', encodeCb('me', 'p', p + 1));
  if (pages > 1) kb.row();
  for (const b of backHomeRow()) kb.text(b.text, b.callback_data);
  const text = rows.length === 0
    ? '🗓 <b>My events</b>\nNothing here yet. Open an event and tap “✅ I’m registered” to track it and get reminders.'
    : `🗓 <b>My events</b> (${rows.length})${pages > 1 ? ` · page ${p + 1}/${pages}` : ''}\n\n${eventListText(slice, start)}\n\nTap a number to open the event, ✖ to unmark it.`;
  return { text, keyboard: kb.row(), parseMode: 'HTML' };
}

export function registerMyEventScreens(router: Router, ctx: Ctx): void {
  const show = async (c: BotContext, uid: number, page = 0) => showScreen(c, renderMyEvents(myEvents(ctx, uid), page));
  router.register('me', async (c, [action, id]) => {
    const uid = c.from?.id;
    if (uid == null) return router.stale(c);
    if (action === undefined) return show(c, uid);
    if (action === 'p') {
      const page = Number(id);
      return Number.isInteger(page) && page >= 0 ? show(c, uid, page) : router.stale(c);
    }
    if (action !== 'x' || !id) return router.stale(c);
    unmarkRegistered(ctx, uid, id);
    await show(c, uid);
  });
}
