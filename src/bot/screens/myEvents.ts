import { InlineKeyboard } from 'grammy';
import { encodeCb } from '../callbacks.js';
import { backHomeRow, showScreen, type BotContext, type Screen } from '../ui.js';
import type { Router } from '../router.js';
import { eventButtonLabel } from './results.js';
import { myEvents, unmarkRegistered } from '../../services/registrations.js';
import type { Ctx } from '../../services/events.js';
import type { RiftEvent } from '../../domain/types.js';

export function renderMyEvents(rows: RiftEvent[]): Screen {
  const kb = new InlineKeyboard();
  for (const e of rows.slice(0, 20)) {
    kb.text(eventButtonLabel(e, ''), encodeCb('e', e.id)).text('✖', encodeCb('me', 'x', e.id)).row();
  }
  for (const b of backHomeRow()) kb.text(b.text, b.callback_data);
  const text = rows.length === 0
    ? '🗓 <b>My events</b>\nNothing here yet. Open an event and tap “✅ I’m registered” to track it and get reminders.'
    : `🗓 <b>My events</b> (${rows.length})\nTap an event to open it, ✖ to unmark.`;
  return { text, keyboard: kb.row(), parseMode: 'HTML' };
}

export function registerMyEventScreens(router: Router, ctx: Ctx): void {
  const show = async (c: BotContext, uid: number) => showScreen(c, renderMyEvents(myEvents(ctx, uid)));
  router.register('me', async (c, [action, id]) => {
    const uid = c.from?.id;
    if (uid == null) return router.stale(c);
    if (action === undefined) return show(c, uid);
    if (action !== 'x' || !id) return router.stale(c);
    unmarkRegistered(ctx, uid, id);
    await show(c, uid);
  });
}
