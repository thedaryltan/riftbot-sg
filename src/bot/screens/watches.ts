import { InlineKeyboard } from 'grammy';
import { encodeCb } from '../callbacks.js';
import { answerCb, backHomeRow, clip, esc, showScreen, type BotContext, type Screen } from '../ui.js';
import type { Router } from '../router.js';
import { summarizeFilters } from '../../domain/filters.js';
import { getEvent } from '../../db/repos/events.js';
import { listStores } from '../../db/repos/stores.js';
import { REGION_ID, type Ctx } from '../../services/events.js';
import { deleteWatch, listWatches, pauseWatch, resumeWatch } from '../../services/watches.js';
import type { Watch, WatchKind } from '../../domain/types.js';

const KIND_ICON: Record<WatchKind, string> = { new_events: '🆕', spot: '🎟', reg_open: '🔓' };

function describe(w: Watch, storeNames: Map<string, string>, eventNames: Map<string, string>): string {
  if (w.name) return w.name;
  if (w.kind === 'new_events') return w.filters ? summarizeFilters(w.filters, storeNames) : 'Any event';
  const ev = w.eventId ? eventNames.get(w.eventId) ?? w.eventId : 'event';
  return w.kind === 'spot' ? `Spot opens: ${ev}` : `Registration opens: ${ev}`;
}

export function renderWatches(watches: Watch[], storeNames: Map<string, string>, eventNames: Map<string, string> = new Map()): Screen {
  const kb = new InlineKeyboard();
  const lines = watches.map((w, i) => {
    const n = i + 1;
    kb.text(`${w.paused ? '▶' : '⏸'} ${n}`, encodeCb('wa', w.paused ? 'r' : 'p', w.id)).text(`🗑 ${n}`, encodeCb('wa', 'd', w.id)).row();
    return `${n}. ${KIND_ICON[w.kind]} ${esc(clip(describe(w, storeNames, eventNames), 200))}${w.paused ? ' <i>(paused)</i>' : ''}`;
  });
  for (const b of backHomeRow()) kb.text(b.text, b.callback_data);
  const text = watches.length === 0
    ? '🔔 <b>My watches</b>\nNo watches yet. Save one from the 🔎 Find panel, a store or an event.'
    : `🔔 <b>My watches</b>\n${lines.join('\n')}\n\n🆕 new events · 🎟 spot opens · 🔓 registration opens`;
  return { text, keyboard: kb.row(), parseMode: 'HTML' };
}

export function registerWatchScreens(router: Router, ctx: Ctx): void {
  const show = async (c: BotContext, uid: number) => {
    const watches = listWatches(ctx, uid);
    const storeNames = new Map(listStores(ctx.db, REGION_ID).map((s) => [s.id, s.name] as const));
    const eventNames = new Map<string, string>();
    for (const w of watches) {
      if (w.eventId) { const e = getEvent(ctx.db, w.eventId); if (e) eventNames.set(w.eventId, e.name || e.storeName); }
    }
    await showScreen(c, renderWatches(watches, storeNames, eventNames));
  };

  router.register('w', async (c) => {
    const uid = c.from?.id;
    if (uid == null) return router.stale(c);
    await show(c, uid);
  });

  router.register('wa', async (c, [action, idStr]) => {
    const uid = c.from?.id;
    const id = Number(idStr);
    if (uid == null || !Number.isInteger(id)) return router.stale(c);
    switch (action) {
      case 'p':
        if (!pauseWatch(ctx, uid, id)) return router.stale(c);
        break;
      case 'r': {
        const r = resumeWatch(ctx, uid, id);
        if (!r.ok && r.reason === 'not_found') return router.stale(c);
        if (!r.ok) await answerCb(c, `You've reached the ${ctx.config.maxWatches}-watch limit — pause or delete another watch first`);
        break;
      }
      case 'd':
        if (!deleteWatch(ctx, uid, id)) return router.stale(c);
        break;
      default:
        return router.stale(c);
    }
    await show(c, uid);
  });
}
