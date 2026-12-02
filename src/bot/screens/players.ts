import { InlineKeyboard } from 'grammy';
import { encodeCb } from '../callbacks.js';
import { backHomeRow, clip, esc, showScreen, type Screen } from '../ui.js';
import type { Router } from '../router.js';
import { addNumberButtons, eventListText, playerName } from './results.js';
import { showPanel } from './find.js';
import * as eventsRepo from '../../db/repos/events.js';
import { registrantsFor } from '../../db/repos/players.js';
import { getUi, setUi } from '../../db/repos/uiState.js';
import { getPlayer, playerEvents, type Ctx, type PlayerEvent, type PlayerInfo } from '../../services/events.js';
import type { Registrant } from '../../domain/types.js';

export const PLAYERS_PER_PAGE = 20;
const MAX_EVENTS = 10;

/** Registered A–Z (case-insensitive), then waitlisted by position. */
export function sortRegistrants(regs: Registrant[]): Registrant[] {
  const byName = (a: Registrant, b: Registrant) =>
    a.displayName.toLowerCase().localeCompare(b.displayName.toLowerCase()) || a.playerId.localeCompare(b.playerId);
  const registered = regs.filter((r) => r.status === 'REGISTERED').sort(byName);
  const waitlisted = regs.filter((r) => r.status === 'WAITLISTED')
    .sort((a, b) => (a.waitlistPosition ?? Infinity) - (b.waitlistPosition ?? Infinity) || byName(a, b));
  return [...registered, ...waitlisted];
}

export function renderPlayers(regs: Registrant[], page: number, eventId: string, eventName?: string): Screen {
  const sorted = sortRegistrants(regs);
  const pages = Math.max(1, Math.ceil(sorted.length / PLAYERS_PER_PAGE));
  const p = Math.min(Math.max(0, page), pages - 1);
  const kb = new InlineKeyboard();
  for (const r of sorted.slice(p * PLAYERS_PER_PAGE, (p + 1) * PLAYERS_PER_PAGE)) {
    const label = r.status === 'WAITLISTED' ? `#${r.waitlistPosition ?? '?'} ${playerName(r)}` : playerName(r);
    kb.text(clip(label, 60), encodeCb('pl', r.playerId)).row();
  }
  if (p > 0) kb.text('◀', encodeCb('ep', eventId, p - 1));
  if (p < pages - 1) kb.text('▶', encodeCb('ep', eventId, p + 1));
  kb.row();
  for (const b of backHomeRow(encodeCb('e', eventId))) kb.text(b.text, b.callback_data);
  const nReg = regs.filter((r) => r.status === 'REGISTERED').length;
  const head = `👥 <b>Players</b>${eventName ? ` — ${esc(eventName)}` : ''}`;
  const body = regs.length
    ? `${nReg} registered · ${regs.length - nReg} waitlisted${pages > 1 ? ` · page ${p + 1}/${pages}` : ''}`
    : 'No player list yet.';
  return { text: `${head}\n${body}`, keyboard: kb.row(), parseMode: 'HTML' };
}

export function renderPlayerEvents(player: PlayerInfo, rows: PlayerEvent[]): Screen {
  const kb = new InlineKeyboard();
  const shown = rows.slice(0, MAX_EVENTS);
  const status = new Map(shown.map((r) => [r.event.id,
    r.status === 'WAITLISTED' ? ` · ⏳ waitlisted #${r.waitlistPosition ?? '?'}` : ' · ✅ registered']));
  addNumberButtons(kb, shown.map((r) => r.event), 1);
  kb.text('🔎 Use as search filter', encodeCb('pl', player.playerId, 'f')).row();
  for (const b of backHomeRow()) kb.text(b.text, b.callback_data);
  const count = `${rows.length} upcoming event${rows.length === 1 ? '' : 's'}${rows.length > MAX_EVENTS ? ` (showing the next ${MAX_EVENTS})` : ''}`;
  const body = rows.length
    ? `${count}\n\n${eventListText(shown.map((r) => r.event), 1, (e) => status.get(e.id) ?? '')}\n\nTap a number to open the event.`
    : 'No upcoming events.';
  return { text: `👤 <b>${esc(playerName(player))}</b>\n${body}`, keyboard: kb.row(), parseMode: 'HTML' };
}

export function registerPlayerScreens(router: Router, ctx: Ctx): void {
  router.register('ep', async (c, [id, page]) => {
    const event = id ? eventsRepo.getEvent(ctx.db, id) : null;
    const p = Number(page ?? 0);
    if (!event || !id || !Number.isInteger(p) || p < 0) return router.stale(c);
    await showScreen(c, renderPlayers(registrantsFor(ctx.db, id), p, id, event.name));
  });

  router.register('pl', async (c, [id, flag]) => {
    const uid = c.from?.id;
    const player = id ? getPlayer(ctx, id) : null;
    if (uid == null || !player) return router.stale(c);
    if (flag === 'f') {
      setUi(ctx.db, uid, { draft: { ...getUi(ctx.db, uid).draft, playerId: player.playerId }, awaiting: null });
      return showPanel(c, ctx, uid);
    }
    await showScreen(c, renderPlayerEvents(player, playerEvents(ctx, player.playerId)));
  });
}
