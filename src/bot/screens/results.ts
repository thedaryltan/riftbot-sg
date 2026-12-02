import { InlineKeyboard } from 'grammy';
import { encodeCb } from '../callbacks.js';
import { backHomeRow, clip, esc, showScreen, type Screen } from '../ui.js';
import type { Router } from '../router.js';
import { formatSgt } from '../../time.js';
import { kvGet } from '../../db/repos/kv.js';
import { getUi, setUi } from '../../db/repos/uiState.js';
import { searchEvents, type Ctx } from '../../services/events.js';
import type { RiftEvent } from '../../domain/types.js';
import { badges } from '../../domain/filters.js';

export const RESULTS_PER_PAGE = 5;

const CODE_LABELS: Record<string, string> = {
  SUMMONER_SKIRMISH: 'Skirmish', NEXUS_NIGHT: 'Nexus Night', PRE_RIFT: 'Pre-Rift', NEXUS_CUP: 'Nexus Cup',
  CHALLENGE_SERIES: 'Challenge Series', LEARN_TO_PLAY: 'Learn to Play', OPEN_PLAY: 'Open Play',
  ONE_V_ONE: '1v1', TWO_V_TWO: '2v2', BO1: 'BO1', BO3: 'BO3', BO5: 'BO5',
};

/** Human label for a Riot enum value: known names, else sentence case ("SINGLE_ELIMINATION" → "Single elimination"). */
export function codeLabel(code: string): string {
  const known = CODE_LABELS[code];
  if (known) return known;
  const s = code.toLowerCase().replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function playerName(p: { displayName: string; tagLine: string | null }): string {
  return p.tagLine ? `${p.displayName}#${p.tagLine}` : p.displayName;
}

/** Fee in the event's own currency; null fee, 0 or pricing FREE is "Free". */
export function feeLabel(e: Pick<RiftEvent, 'feeMinor' | 'currency' | 'pricing'>): string {
  if (e.pricing === 'FREE' || e.feeMinor == null || e.feeMinor === 0) return 'Free';
  return `${e.currency ? `${e.currency} ` : ''}${(e.feeMinor / 100).toFixed(2)}`;
}

export function asOfLine(asOf: string | null): string {
  return asOf ? `Data as of ${formatSgt(asOf, 'HH:mm')}` : 'Data: waiting for the first sweep';
}

export function lastSweepAt(ctx: Ctx): string | null {
  return kvGet(ctx.db, 'sweep:lastSuccessAt');
}

/** `Sat 19 Dec 2:00pm` in SGT (lower-case am/pm, as in the spec). */
export function eventTime(iso: string): string {
  return formatSgt(iso, 'ccc d LLL h:mma').replace(/[AP]M$/, (m) => m.toLowerCase());
}

/** One plain-text line for an event (no HTML), numbered `n`: `1. Sat 19 Dec 2:00pm · NAME · STORE · 12/16`. */
export function eventPlainLine(e: RiftEvent, n: number): string {
  return `${n}. ${eventTime(e.startsAt)} · ${clip(e.name || '(unnamed)', 80)} · ${clip(e.storeName || '?', 40)} · ${e.registered}/${e.capacity}`;
}

/** Multi-line HTML block for one event in a list, numbered `n`. `extra` is appended to the counts line (already escaped). */
export function eventBlock(e: RiftEvent, n: number, extra = ''): string {
  const kind = [codeLabel(e.type), e.format ? codeLabel(e.format) : '', e.playerFormat === 'TWO_V_TWO' ? '2v2' : '']
    .filter(Boolean).join(' · ');
  const wait = e.waitlisted > 0 ? ` (+${e.waitlisted} waitlisted)` : '';
  return [
    `<b>${n}. ${esc(eventTime(e.startsAt))}</b>`,
    esc(clip(e.name || '(unnamed)', 120)),
    `🏪 ${esc(clip(e.storeName || 'Unknown store', 60))}`,
    `🏷 ${esc(kind)} · ${esc(feeLabel(e))}`,
    `👥 ${e.registered}/${e.capacity}${wait} · ${badges(e)}${extra}`,
  ].join('\n');
}

/** The list text: one block per event, numbered from `start` (1-based). */
export function eventListText(events: RiftEvent[], start: number, extra: (e: RiftEvent) => string = () => ''): string {
  return events.map((e, i) => eventBlock(e, start + i, extra(e))).join('\n\n');
}

/** Short numbered buttons (up to 5 per row) that open each event; numbers match `eventListText`. */
export function addNumberButtons(
  kb: InlineKeyboard, events: RiftEvent[], start: number,
  data: (e: RiftEvent) => string = (e) => encodeCb('e', e.id), prefix = '',
): void {
  events.forEach((e, i) => {
    kb.text(`${prefix}${start + i}`, data(e));
    if ((i + 1) % 5 === 0) kb.row();
  });
  if (events.length % 5 !== 0) kb.row();
}

/** `events` is the page's slice; `total` is the full result count. */
export function renderResults(events: RiftEvent[], page: number, total: number, asOf: string | null): Screen {
  const pages = Math.max(1, Math.ceil(total / RESULTS_PER_PAGE));
  const start = page * RESULTS_PER_PAGE + 1;
  const kb = new InlineKeyboard();
  addNumberButtons(kb, events, start);
  if (page > 0) kb.text('◀ Prev', encodeCb('r', page - 1));
  if (page < pages - 1) kb.text('Next ▶', encodeCb('r', page + 1));
  if (page > 0 || page < pages - 1) kb.row();
  for (const b of backHomeRow(encodeCb('fs', 'p'))) kb.text(b.text, b.callback_data);
  const head = total === 0
    ? 'No events match these filters. Try loosening them.'
    : `🔎 <b>${total} result${total === 1 ? '' : 's'}</b> · page ${page + 1}/${pages}`;
  const body = events.length ? `\n\n${eventListText(events, start)}\n\nTap a number to open the event.` : '';
  return { text: `${head}\n<i>${esc(asOfLine(asOf))}</i>${body}`, keyboard: kb.row(), parseMode: 'HTML' };
}

export function registerResultsScreens(router: Router, ctx: Ctx): void {
  router.register('r', async (c, args) => {
    const uid = c.from?.id;
    const req = Number(args[0] ?? 0);
    if (uid == null || !Number.isInteger(req) || req < 0) return router.stale(c);
    const { draft } = getUi(ctx.db, uid);
    const events = searchEvents(ctx, draft);
    const pages = Math.max(1, Math.ceil(events.length / RESULTS_PER_PAGE));
    const page = Math.min(req, pages - 1);
    setUi(ctx.db, uid, { lastQuery: draft, page, awaiting: null });
    const slice = events.slice(page * RESULTS_PER_PAGE, (page + 1) * RESULTS_PER_PAGE);
    await showScreen(c, renderResults(slice, page, events.length, lastSweepAt(ctx)));
  });
}
