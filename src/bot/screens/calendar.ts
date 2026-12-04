import { InlineKeyboard } from 'grammy';
import { DateTime } from 'luxon';
import { encodeCb } from '../callbacks.js';
import { esc, showScreen, type BotContext, type Screen } from '../ui.js';
import type { Router } from '../router.js';
import { SGT, sgtDayKey } from '../../time.js';
import { getUi, setUi } from '../../db/repos/uiState.js';
import { listForUser } from '../../db/repos/registrations.js';
import { searchEvents, type Ctx } from '../../services/events.js';
import { listFavourites } from '../../services/favourites.js';
import { getSettings } from '../../services/settings.js';
import { DEFAULT_FILTERS, type Filters, type RiftEvent } from '../../domain/types.js';
import { addNumberButtons, codeLabel, eventListText, RESULTS_PER_PAGE } from './results.js';

/** Calendar's own filter choices, kept in ui_state separately from the search draft. */
export interface CalendarPrefs { type: string | null; myStores: boolean }
export const DEFAULT_CAL: CalendarPrefs = { type: null, myStores: false };

/** Type filter cycle: All, then each event type. */
export const CAL_TYPES: (string | null)[] = [
  null, 'SUMMONER_SKIRMISH', 'NEXUS_NIGHT', 'PRE_RIFT', 'NEXUS_CUP', 'CHALLENGE_SERIES', 'LEARN_TO_PLAY', 'OPEN_PLAY',
];

const MONTH_RE = /^\d{6}$/; // yyyyMM
const DAY_RE = /^\d{8}$/; // yyyyMMdd

export function nextType(t: string | null): string | null {
  const i = CAL_TYPES.indexOf(t);
  return CAL_TYPES[(i + 1) % CAL_TYPES.length] ?? null;
}

function typeLabel(t: string | null): string {
  return t ? codeLabel(t) : 'All events';
}

/** Events for the calendar: upcoming, in the user's default area, with the calendar's own filters. */
export function calendarEvents(ctx: Ctx, userId: number, prefs: CalendarPrefs): RiftEvent[] {
  const settings = getSettings(ctx, userId);
  const f: Filters = {
    ...DEFAULT_FILTERS,
    when: { preset: 'all' },
    area: settings.defaultArea,
    ...(prefs.type ? { types: [prefs.type] } : {}),
  };
  if (prefs.myStores) f.storeIds = listFavourites(ctx, userId);
  // "My stores" with no favourites means nothing to show, not "all stores".
  if (prefs.myStores && f.storeIds!.length === 0) return [];
  return searchEvents(ctx, f);
}

/** Events grouped by SGT day key (yyyy-MM-dd). */
export function byDay(events: RiftEvent[]): Map<string, RiftEvent[]> {
  const m = new Map<string, RiftEvent[]>();
  for (const e of events) {
    const k = sgtDayKey(e.startsAt);
    const list = m.get(k);
    if (list) list.push(e); else m.set(k, [e]);
  }
  return m;
}

export interface MonthView {
  month: DateTime; // first day of the month, SGT
  today: DateTime; // start of today, SGT
  days: Map<string, RiftEvent[]>;
  mine: Set<string>; // day keys with an event the user marked registered
  prefs: CalendarPrefs;
  hasPrev: boolean;
  hasNext: boolean;
  noFavourites: boolean;
}

const pad = (s: string, w: number) => s.padStart(w, ' ');

/** The monospace grid: a row of day numbers, then a row of counts (✓ marks your events). */
export function renderGrid(v: MonthView): string {
  const lines = [' Mo  Tu  We  Th  Fr  Sa  Su'];
  const first = v.month.startOf('month');
  const lead = first.weekday - 1; // Monday = 1
  const dim = first.daysInMonth ?? 30;
  for (let start = 1 - lead; start <= dim; start += 7) {
    let nums = '';
    let counts = '';
    for (let i = 0; i < 7; i++) {
      const d = start + i;
      if (d < 1 || d > dim) { nums += '    '; counts += '    '; continue; }
      const day = first.set({ day: d });
      const key = day.toFormat('yyyy-MM-dd');
      const n = day < v.today ? 0 : (v.days.get(key)?.length ?? 0);
      nums += pad(String(d), 3) + ' ';
      const c = n > 0 ? String(n) : '·';
      counts += pad(c, 3) + (n > 0 && v.mine.has(key) ? '✓' : ' ');
    }
    lines.push(nums.trimEnd(), counts.trimEnd());
  }
  return lines.join('\n');
}

export function renderCalendar(v: MonthView): Screen {
  const kb = new InlineKeyboard();
  const first = v.month.startOf('month');
  const dim = first.daysInMonth ?? 30;
  const dayKeys: string[] = [];
  for (let d = 1; d <= dim; d++) {
    const day = first.set({ day: d });
    if (day < v.today) continue;
    if (v.days.get(day.toFormat('yyyy-MM-dd'))?.length) dayKeys.push(day.toFormat('yyyyMMdd'));
  }
  dayKeys.forEach((k, i) => {
    kb.text(String(Number(k.slice(6))), encodeCb('cal', 'd', k, 0));
    if ((i + 1) % 7 === 0) kb.row();
  });
  if (dayKeys.length % 7 !== 0) kb.row();
  kb.text(`Type: ${typeLabel(v.prefs.type)}`, encodeCb('cal', 't'))
    .text(`⭐ My stores: ${v.prefs.myStores ? 'on' : 'off'}`, encodeCb('cal', 'f')).row();
  const prev = first.minus({ months: 1 });
  const next = first.plus({ months: 1 });
  if (v.hasPrev) kb.text(`◀ ${prev.toFormat('LLL')}`, encodeCb('cal', 'm', prev.toFormat('yyyyMM')));
  kb.text('Today', encodeCb('cal', 'now'));
  if (v.hasNext) kb.text(`${next.toFormat('LLL')} ▶`, encodeCb('cal', 'm', next.toFormat('yyyyMM')));
  kb.row().text('🏠 Home', encodeCb('home'));

  const total = dayKeys.reduce((n, k) => n + (v.days.get(`${k.slice(0, 4)}-${k.slice(4, 6)}-${k.slice(6)}`)?.length ?? 0), 0);
  const head = `📅 <b>${esc(first.toFormat('LLLL yyyy'))}</b> · ${esc(typeLabel(v.prefs.type))}${v.prefs.myStores ? ' · ⭐ my stores' : ''}`;
  let foot: string;
  if (v.noFavourites) foot = 'You have no favourite stores yet. Star stores under 🏪 Stores, or turn ⭐ My stores off.';
  else if (total === 0) foot = 'No upcoming events this month for these filters.';
  else foot = `${total} upcoming event${total === 1 ? '' : 's'}. Number under each day = events · ✓ = one of yours.\nTap a day to see its events.`;
  return { text: `${head}\n<pre>${esc(renderGrid(v))}</pre>\n${foot}`, keyboard: kb, parseMode: 'HTML' };
}

export function renderCalendarDay(dayKey: string, events: RiftEvent[], page: number, prefs: CalendarPrefs): Screen {
  const day = DateTime.fromFormat(dayKey, 'yyyyMMdd', { zone: SGT });
  const pages = Math.max(1, Math.ceil(events.length / RESULTS_PER_PAGE));
  const p = Math.min(Math.max(0, page), pages - 1);
  const start = p * RESULTS_PER_PAGE + 1;
  const slice = events.slice(p * RESULTS_PER_PAGE, (p + 1) * RESULTS_PER_PAGE);
  const kb = new InlineKeyboard();
  addNumberButtons(kb, slice, start);
  if (p > 0) kb.text('◀ Prev', encodeCb('cal', 'd', dayKey, p - 1));
  if (p < pages - 1) kb.text('Next ▶', encodeCb('cal', 'd', dayKey, p + 1));
  if (pages > 1) kb.row();
  kb.text('⬅ Calendar', encodeCb('cal', 'm', dayKey.slice(0, 6))).text('🏠 Home', encodeCb('home'));
  const head = `📅 <b>${esc(day.toFormat('cccc d LLLL'))}</b> · ${esc(typeLabel(prefs.type))}`
    + ` · ${events.length} event${events.length === 1 ? '' : 's'}${pages > 1 ? ` · page ${p + 1}/${pages}` : ''}`;
  const body = slice.length
    ? `\n\n${eventListText(slice, start)}\n\nTap a number to open the event.`
    : '\nNo upcoming events on this day anymore.';
  return { text: head + body, keyboard: kb.row(), parseMode: 'HTML' };
}

export function registerCalendarScreens(router: Router, ctx: Ctx): void {
  const prefsOf = (uid: number): CalendarPrefs => ({ ...DEFAULT_CAL, ...getUi(ctx.db, uid).cal });

  const showMonth = async (c: BotContext, uid: number, monthKey?: string) => {
    const prefs = prefsOf(uid);
    const today = DateTime.fromISO(ctx.now(), { zone: SGT }).startOf('day');
    const thisMonth = today.startOf('month');
    const events = calendarEvents(ctx, uid, prefs);
    const lastMonth = events.length
      ? DateTime.fromISO(events.at(-1)!.startsAt, { zone: SGT }).startOf('month')
      : thisMonth;
    let month = monthKey ? DateTime.fromFormat(monthKey, 'yyyyMM', { zone: SGT }) : thisMonth;
    if (!month.isValid || month < thisMonth) month = thisMonth;
    if (month > lastMonth) month = lastMonth;
    setUi(ctx.db, uid, { cal: { ...prefs, month: month.toFormat('yyyyMM') } });
    const mine = new Set(listForUser(ctx.db, uid, ctx.now()).map((e) => sgtDayKey(e.startsAt)));
    const noFavourites = prefs.myStores && listFavourites(ctx, uid).length === 0;
    await showScreen(c, renderCalendar({
      month, today, days: byDay(events), mine, prefs,
      hasPrev: month > thisMonth, hasNext: month < lastMonth, noFavourites,
    }));
  };

  router.register('cal', async (c, args) => {
    const uid = c.from?.id;
    if (uid == null) return router.stale(c);
    const [action, a1, a2] = args;
    const ui = getUi(ctx.db, uid);
    const prefs = prefsOf(uid);
    switch (action) {
      case undefined:
        return showMonth(c, uid, ui.cal?.month);
      case 'now':
        return showMonth(c, uid);
      case 'm':
        if (!a1 || !MONTH_RE.test(a1)) return router.stale(c);
        return showMonth(c, uid, a1);
      case 't':
        setUi(ctx.db, uid, { cal: { ...ui.cal, ...prefs, type: nextType(prefs.type) } });
        return showMonth(c, uid, ui.cal?.month);
      case 'f':
        setUi(ctx.db, uid, { cal: { ...ui.cal, ...prefs, myStores: !prefs.myStores } });
        return showMonth(c, uid, ui.cal?.month);
      case 'd': {
        const page = Number(a2 ?? 0);
        if (!a1 || !DAY_RE.test(a1) || !Number.isInteger(page) || page < 0) return router.stale(c);
        const day = DateTime.fromFormat(a1, 'yyyyMMdd', { zone: SGT });
        if (!day.isValid) return router.stale(c);
        const key = day.toFormat('yyyy-MM-dd');
        const events = calendarEvents(ctx, uid, prefs).filter((e) => sgtDayKey(e.startsAt) === key);
        return showScreen(c, renderCalendarDay(a1, events, page, prefs));
      }
      default:
        return router.stale(c);
    }
  });
}
