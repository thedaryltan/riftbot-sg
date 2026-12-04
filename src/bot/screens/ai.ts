import { InlineKeyboard } from 'grammy';
import { encodeCb } from '../callbacks.js';
import { answerCb, clip, showScreen, type BotContext } from '../ui.js';
import type { Router } from '../router.js';
import { renderHome } from './home.js';
import { addNumberButtons, eventPlainLine } from './results.js';
import { getEvent } from '../../db/repos/events.js';
import type { Ctx } from '../../services/events.js';
import { applyPending } from '../../ai/tools.js';
import { PendingStore, runAssistant, type AssistantDeps } from '../../ai/assistant.js';

const MAX_TEXT = 4096;
const TYPING_EVERY_MS = 4_000;

const homeKb = () => new InlineKeyboard().text('🏠 Home', encodeCb('home'));

/** Free text → assistant (spec §6.8), and the `ai:ok:<id>` / `ai:no:<id>` confirm callbacks. */
export function registerAssistant(router: Router, ctx: Ctx, deps: AssistantDeps = {}): void {
  const pending = new PendingStore();

  router.fallbackText = async (c: BotContext, text: string) => {
    const uid = c.from?.id;
    if (uid == null) return;
    const typing = () => c.replyWithChatAction('typing').catch(() => {});
    void typing();
    const timer = setInterval(typing, TYPING_EVERY_MS);
    let res;
    try {
      res = await runAssistant(ctx, uid, text, deps);
    } finally {
      clearInterval(timer);
    }
    if (res.status !== 'ok') {
      await c.reply(res.reply);
      await showScreen(c, renderHome());
      return;
    }
    const kb = new InlineKeyboard();
    const shown = res.eventIds.slice(0, 5).map((id) => getEvent(ctx.db, id)).filter((e) => e != null);
    addNumberButtons(kb, shown, 1);
    const list = shown.length ? `\n\n${shown.map((e, i) => eventPlainLine(e, i + 1)).join('\n')}\n\nTap a number to open the event.` : '';
    await c.reply(clip(res.reply, MAX_TEXT - list.length) + list, { reply_markup: kb });
    pending.put(uid, res.pending, ctx.now());
    for (const a of res.pending) {
      await c.reply(clip(`📝 ${a.summary}`, MAX_TEXT), {
        reply_markup: new InlineKeyboard().text('✅ Confirm', encodeCb('ai', 'ok', a.id)).text('✖ Cancel', encodeCb('ai', 'no', a.id)),
      });
    }
  };

  router.register('ai', async (c, args) => {
    const uid = c.from?.id;
    const [act, id] = args;
    if (uid == null || !id || (act !== 'ok' && act !== 'no')) return router.stale(c);
    const a = pending.take(uid, id, ctx.now());
    if (!a) return router.stale(c);
    if (act === 'no') {
      await answerCb(c, 'Cancelled');
      await showScreen(c, { text: clip(`✖ Cancelled: ${a.summary}`, MAX_TEXT), keyboard: homeKb() });
      return;
    }
    const msg = await applyPending(ctx, uid, a);
    await answerCb(c);
    await showScreen(c, { text: clip(msg, MAX_TEXT), keyboard: homeKb() });
  });
}
