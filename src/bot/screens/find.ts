import { InlineKeyboard } from 'grammy';
import { DateTime } from 'luxon';
import { encodeCb } from '../callbacks.js';
import { answerCb, backHomeRow, clip, esc, showScreen, truncateSafe, type BotContext, type Screen } from '../ui.js';
import type { Router } from '../router.js';
import { asOfLine, codeLabel, lastSweepAt, playerName } from './results.js';
import { SGT, formatSgt } from '../../time.js';
import { getUi, setUi } from '../../db/repos/uiState.js';
import { getStore } from '../../db/repos/stores.js';
import { searchEvents, findPlayers, getPlayer, type Ctx, type PlayerHit } from '../../services/events.js';
import { createWatch } from '../../services/watches.js';
import { listFavourites } from '../../services/favourites.js';
import { getSettings } from '../../services/settings.js';
import { summarizeFilters } from '../../domain/filters.js';
import { DEFAULT_FILTERS, type Filters } from '../../domain/types.js';

/** Cycle orders. Index 0 of each list (in the callback) means Any. */
export const TYPES = ['NEXUS_NIGHT', 'SUMMONER_SKIRMISH', 'PRE_RIFT', 'NEXUS_CUP', 'CHALLENGE_SERIES', 'LEARN_TO_PLAY', 'OPEN_PLAY'];
export const FORMATS = ['CONSTRUCTED', 'SEALED', 'DRAFT'];
export const PLAYER_FORMATS = ['ONE_V_ONE', 'TWO_V_TWO'];
const WHEN = ['today', 'weekend', '7d', '14d', 'all'] as const;
const WHEN_LABEL: Record<(typeof WHEN)[number], string> = { today: 'Today', weekend: 'This weekend', '7d': '7 days', '14d': '14 days', all: 'All' };
const REG = ['any', 'open', 'closed'] as const;
const SPOTS = ['any', 'has', 'full'] as const;
const SIZE = ['any', '8', '16', 's2', 's4'] as const;
const FEE = ['any', 'free', '15'] as const;
const PICK_DAYS = 14;
const MAX_TEXT = 100;

/** Index (1-based; 0 = Any) of a single selected value, or -1 when a custom multi-selection is set. */
const pickIdx = (list: string[], sel: string[] | undefined): number =>
  !sel?.length ? 0 : sel.length === 1 && list.includes(sel[0]!) ? list.indexOf(sel[0]!) + 1 : -1;

function sizeKey(f: Filters): (typeof SIZE)[number] | 'custom' {
  if (f.maxRegistered == null && f.minSpotsLeft == null) return 'any';
  if (f.minSpotsLeft == null && f.maxRegistered === 7) return '8';
  if (f.minSpotsLeft == null && f.maxRegistered === 15) return '16';
  if (f.maxRegistered == null && f.minSpotsLeft === 2) return 's2';
  if (f.maxRegistered == null && f.minSpotsLeft === 4) return 's4';
  return 'custom';
}
function feeKey(f: Filters): (typeof FEE)[number] | 'custom' {
  if (f.freeOnly) return 'free';
  if (f.maxFeeMinor == null) return 'any';
  return f.maxFeeMinor === 1500 ? '15' : 'custom';
}
const SIZE_LABEL: Record<string, string> = { any: 'Any', '8': '< 8 registered', '16': '< 16 registered', s2: '≥ 2 spots left', s4: '≥ 4 spots left' };
const FEE_LABEL: Record<string, string> = { any: 'Any', free: 'Free', '15': '≤ SGD 15' };
const REG_LABEL: Record<(typeof REG)[number], string> = { any: 'Any', open: 'Open', closed: 'Closed' };
const SPOTS_LABEL: Record<(typeof SPOTS)[number], string> = { any: 'Any', has: 'Has spots', full: 'Full' };

/** One choice on a pick list: its label, the callback that applies it, and whether it is the current value. */
export interface PickOption { label: string; data: string; selected: boolean }

/** A filter's values as a list to pick from (Telegram has no dropdowns), two per row, ✓ on the current value. */
export function renderPickList(title: string, options: PickOption[], back: string, note?: string): Screen {
  const kb = new InlineKeyboard();
  options.forEach((o, i) => {
    kb.text(clip(`${o.selected ? '✓ ' : ''}${o.label}`, 40), o.data);
    if (i % 2 === 1) kb.row();
  });
  if (options.length % 2 === 1) kb.row();
  for (const b of backHomeRow(back)) kb.text(b.text, b.callback_data);
  return { text: `<b>${esc(title)}</b>\n${note ? `${esc(note)}\n` : ''}Tap one to choose it.`, keyboard: kb.row(), parseMode: 'HTML' };
}

/** Pick-list fields on the Find panel, keyed by the `fs:o:<field>` argument. */
export const PICK_FIELDS = ['t', 'fm', 'pf', 'rg', 'w', 'sp', 'sz', 'fe'] as const;
export type PickField = (typeof PICK_FIELDS)[number];

/** The pick list for one Find filter; each option's callback is the same `fs:<field>:<value>` tap that sets it. */
export function renderFilterPicker(f: Filters, field: PickField): Screen {
  const back = encodeCb('fs', 'p');
  const fromList = (title: string, list: string[], sel: string[] | undefined, key: string) => {
    const multi = (sel?.length ?? 0) > 1;
    return renderPickList(title, [
      { label: 'Any', data: encodeCb('fs', key, 0), selected: !sel?.length },
      ...list.map((v, i) => ({ label: codeLabel(v), data: encodeCb('fs', key, i + 1), selected: !!sel?.includes(v) })),
    ], back, multi ? 'Several are selected now; picking one replaces them.' : undefined);
  };
  const fromKeys = <K extends string>(title: string, keys: readonly K[], labels: Record<K, string>, cur: string, key: string) =>
    renderPickList(title, keys.map((k) => ({ label: labels[k], data: encodeCb('fs', key, k), selected: k === cur })), back);
  switch (field) {
    case 't': return fromList('Event type', TYPES, f.types, 't');
    case 'fm': return fromList('Format', FORMATS, f.formats, 'fm');
    case 'pf': return fromList('Players', PLAYER_FORMATS, f.playerFormats, 'pf');
    case 'rg': return fromKeys('Registration', REG, { any: 'Any', open: '🟢 Open', closed: '🔒 Closed' }, f.reg, 'rg');
    case 'sp': return fromKeys('Spots', SPOTS, { any: 'Any', has: 'Has spots', full: '⛔ Full' }, f.spots, 'sp');
    case 'sz': return fromKeys('Size', SIZE, SIZE_LABEL, sizeKey(f), 'sz');
    case 'fe': return fromKeys('Fee', FEE, FEE_LABEL, feeKey(f), 'fe');
    case 'w': {
      const cur = 'preset' in f.when ? f.when.preset : null;
      return renderPickList('When', [
        ...WHEN.map((k) => ({ label: WHEN_LABEL[k], data: encodeCb('fs', 'w', k), selected: k === cur })),
        { label: cur ? '📅 Pick dates' : `📅 ${whenLabel(f)}`, data: encodeCb('fs', 'wd'), selected: !cur },
      ], back);
    }
  }
}

function listLabel(list: string[], sel: string[] | undefined): string {
  return sel?.length ? sel.map(codeLabel).join('/') : 'Any';
}

export function whenLabel(f: Filters): string {
  if ('preset' in f.when) return WHEN_LABEL[f.when.preset];
  return `${formatSgt(f.when.from, 'd LLL')}–${formatSgt(f.when.to, 'd LLL')}`;
}

export interface PanelExtras { player?: string | null; notice?: string; storeNames?: Map<string, string> }

export function renderFindPanel(draft: Filters, resultCount: number, asOf: string | null, extras: PanelExtras = {}): Screen {
  const f = draft;
  const size = sizeKey(f);
  const fee = feeKey(f);
  const wl = !!f.waitlistOnly;
  const kb = new InlineKeyboard()
    .text(clip(`Type: ${listLabel(TYPES, f.types)} ▾`, 40), encodeCb('fs', 'o', 't'))
    .text(clip(`Format: ${listLabel(FORMATS, f.formats)} ▾`, 40), encodeCb('fs', 'o', 'fm')).row()
    .text(clip(`Players: ${listLabel(PLAYER_FORMATS, f.playerFormats)} ▾`, 40), encodeCb('fs', 'o', 'pf'))
    .text(`Reg.: ${REG_LABEL[f.reg]} ▾`, encodeCb('fs', 'o', 'rg')).row()
    .text(`When: ${whenLabel(f)} ▾`, encodeCb('fs', 'o', 'w'))
    .text(`Spots: ${SPOTS_LABEL[f.spots]} ▾`, encodeCb('fs', 'o', 'sp')).row()
    .text(`Size: ${size === 'custom' ? summarizeFilters({ ...DEFAULT_FILTERS, maxRegistered: f.maxRegistered, minSpotsLeft: f.minSpotsLeft }, new Map()) : SIZE_LABEL[size]} ▾`,
      encodeCb('fs', 'o', 'sz'))
    .text(`Fee: ${fee === 'custom' ? `≤ ${(f.maxFeeMinor! / 100).toFixed(2)}` : FEE_LABEL[fee]} ▾`, encodeCb('fs', 'o', 'fe')).row()
    .text(`Waitlist: ${wl ? 'Only ✓' : 'Any'}`, encodeCb('fs', 'wl', wl ? 0 : 1))
    .text(`Stores: ${f.storeIds?.length ? 'My stores' : 'All'} ▸`, encodeCb('fs', 'st', f.storeIds?.length ? 'all' : 'my')).row()
    .text(`Area: ${f.area === 'SG' ? 'Singapore' : 'SG + Johor'} ▸`, encodeCb('fs', 'ar', f.area === 'SG' ? 'SG_MY' : 'SG'))
    .text('♻ Reset', encodeCb('fs', 'reset')).row()
    .text(clip(f.text ? `🔤 Text: "${f.text}"` : '🔤 Text search', 40), encodeCb('fs', 'tx'))
    .text(clip(f.playerId ? `👤 Player: "${extras.player ?? 'unknown'}"` : '👤 Player', 40), encodeCb('fs', 'pp')).row()
    .text(`Show ${resultCount} results →`, encodeCb('r', 0)).row()
    .text('💾 Save as watch', encodeCb('fs', 'save')).row();
  for (const b of backHomeRow()) kb.text(b.text, b.callback_data);
  const lines = [
    '🔎 <b>Find events</b>',
    esc(summarizeFilters(f, extras.storeNames ?? new Map())) + (f.playerId && extras.player ? ` (${esc(extras.player)})` : ''),
    ...(extras.notice ? ['', esc(extras.notice)] : []),
    '',
    `<i>${esc(asOfLine(asOf))}</i>`,
  ];
  return { text: lines.join('\n'), keyboard: kb.row(), parseMode: 'HTML' };
}

/** Applies one `fs:<field>:<value>` tap. Returns null for an unknown field/value, 'nofav' when My stores has no favourites. */
export function applyFs(draft: Filters, field: string, value: string | undefined, favourites: string[]): Filters | null | 'nofav' {
  const f: Filters = { ...draft };
  const pick = (list: string[], key: 'types' | 'formats' | 'playerFormats') => {
    const i = Number(value);
    if (!Number.isInteger(i) || i < 0 || i > list.length) return null;
    if (i === 0) delete f[key]; else f[key] = [list[i - 1]!];
    return f;
  };
  switch (field) {
    case 't': return pick(TYPES, 'types');
    case 'fm': return pick(FORMATS, 'formats');
    case 'pf': return pick(PLAYER_FORMATS, 'playerFormats');
    case 'w':
      if (!(WHEN as readonly string[]).includes(value ?? '')) return null;
      f.when = { preset: value as (typeof WHEN)[number] };
      return f;
    case 'rg':
      if (!(REG as readonly string[]).includes(value ?? '')) return null;
      f.reg = value as Filters['reg'];
      return f;
    case 'sp':
      if (!(SPOTS as readonly string[]).includes(value ?? '')) return null;
      f.spots = value as Filters['spots'];
      return f;
    case 'wl':
      if (value !== '0' && value !== '1') return null;
      if (value === '1') f.waitlistOnly = true; else delete f.waitlistOnly;
      return f;
    case 'sz':
      if (!(SIZE as readonly string[]).includes(value ?? '')) return null;
      delete f.maxRegistered;
      delete f.minSpotsLeft;
      if (value === '8') f.maxRegistered = 7; // R12: inclusive ≤ N
      if (value === '16') f.maxRegistered = 15;
      if (value === 's2') f.minSpotsLeft = 2;
      if (value === 's4') f.minSpotsLeft = 4;
      return f;
    case 'fe':
      if (!(FEE as readonly string[]).includes(value ?? '')) return null;
      delete f.freeOnly;
      delete f.maxFeeMinor;
      if (value === 'free') f.freeOnly = true;
      if (value === '15') f.maxFeeMinor = 1500;
      return f;
    case 'st':
      if (value === 'all') { delete f.storeIds; return f; }
      if (value !== 'my') return null;
      if (!favourites.length) return 'nofav';
      f.storeIds = [...favourites];
      return f;
    case 'ar':
      if (value !== 'SG' && value !== 'SG_MY') return null;
      f.area = value;
      return f;
    default: return null;
  }
}

export function renderTextPrompt(current: string | undefined): Screen {
  const kb = new InlineKeyboard();
  if (current) kb.text('✖ Clear text', encodeCb('fs', 'tx', 'x')).row();
  for (const b of backHomeRow(encodeCb('fs', 'p'))) kb.text(b.text, b.callback_data);
  const cur = current ? `\nCurrent: "${esc(current)}"` : '';
  return { text: `🔤 Type the text to search for (event name, store or address).${cur}`, keyboard: kb.row(), parseMode: 'HTML' };
}

export function renderPlayerPrompt(current: string | null): Screen {
  const kb = new InlineKeyboard();
  if (current) kb.text('✖ Clear player', encodeCb('fs', 'pp', 'x')).row();
  for (const b of backHomeRow(encodeCb('fs', 'p'))) kb.text(b.text, b.callback_data);
  const cur = current ? `\nCurrent: ${esc(current)}` : '';
  return { text: `👤 Type part of a player's name or name#tag.${cur}`, keyboard: kb.row(), parseMode: 'HTML' };
}

export function renderPlayerPick(hits: PlayerHit[], q: string): Screen {
  const kb = new InlineKeyboard();
  for (const h of hits.slice(0, 20)) kb.text(clip(`${playerName(h)} · ${h.upcomingCount} upcoming`, 60), encodeCb('pl', h.playerId, 'f')).row();
  for (const b of backHomeRow(encodeCb('fs', 'p'))) kb.text(b.text, b.callback_data);
  return { text: `Several players match "${esc(q)}". Pick one:`, keyboard: kb.row(), parseMode: 'HTML' };
}

const ymd = (d: DateTime) => d.toFormat('yyyyLLdd');
const parseYmd = (s: string | undefined): DateTime | null => {
  if (!s || !/^\d{8}$/.test(s)) return null;
  const d = DateTime.fromFormat(s, 'yyyyLLdd', { zone: SGT });
  return d.isValid ? d : null;
};

/** Next 14 SGT days. Without `from`: pick the start day (`fs:wf`). With `from`: pick the end day (`fs:wr`). */
export function renderDatePicker(nowIso: string, from?: string): Screen {
  const today = DateTime.fromISO(nowIso, { zone: 'utc' }).setZone(SGT).startOf('day');
  const start = from ? parseYmd(from) ?? today : today;
  const kb = new InlineKeyboard();
  let n = 0;
  for (let i = 0; i < PICK_DAYS; i++) {
    const d = today.plus({ days: i });
    if (d < start) continue;
    const label = d.setLocale('en').toFormat('ccc d LLL');
    kb.text(label, from ? encodeCb('fs', 'wr', from, ymd(d)) : encodeCb('fs', 'wf', ymd(d)));
    if (++n % 3 === 0) kb.row();
  }
  kb.row();
  for (const b of backHomeRow(encodeCb('fs', from ? 'wd' : 'o', ...(from ? [] : ['w'])))) kb.text(b.text, b.callback_data);
  const text = from ? `📅 From ${start.setLocale('en').toFormat('ccc d LLL')}. Pick the end date:` : '📅 Pick the start date:';
  return { text, keyboard: kb.row() };
}

export function defaultDraft(ctx: Ctx, userId: number): Filters {
  const s = getSettings(ctx, userId);
  return s.defaultFilters ?? { ...DEFAULT_FILTERS, area: s.defaultArea };
}

/** Renders the panel from the stored draft. */
export async function showPanel(c: BotContext, ctx: Ctx, userId: number, notice?: string): Promise<void> {
  const { draft } = getUi(ctx.db, userId);
  const p = draft.playerId ? getPlayer(ctx, draft.playerId) : null;
  const storeNames = new Map<string, string>();
  for (const id of draft.storeIds ?? []) { const s = getStore(ctx.db, id); if (s) storeNames.set(id, s.name); }
  await showScreen(c, renderFindPanel(draft, searchEvents(ctx, draft).length, lastSweepAt(ctx), {
    player: p ? playerName(p) : null, notice, storeNames,
  }));
}

export function registerFindScreens(router: Router, ctx: Ctx): void {
  router.register('f', async (c) => {
    const uid = c.from?.id;
    if (uid == null) return router.stale(c);
    const ui = getUi(ctx.db, uid);
    setUi(ctx.db, uid, { draft: ui.lastQuery ?? defaultDraft(ctx, uid), awaiting: null });
    await showPanel(c, ctx, uid);
  });

  router.register('fs', async (c, [field, value, value2]) => {
    const uid = c.from?.id;
    if (uid == null || !field) return router.stale(c);
    const ui = setUi(ctx.db, uid, { awaiting: null });
    const draft = ui.draft;
    const save = async (f: Filters) => { setUi(ctx.db, uid, { draft: f }); await showPanel(c, ctx, uid); };
    switch (field) {
      case 'p': return showPanel(c, ctx, uid);
      case 'o':
        if (!(PICK_FIELDS as readonly string[]).includes(value ?? '')) return router.stale(c);
        return showScreen(c, renderFilterPicker(draft, value as PickField));
      case 'reset': return save(defaultDraft(ctx, uid));
      case 'tx': {
        if (value === 'x') { const f = { ...draft }; delete f.text; return save(f); }
        setUi(ctx.db, uid, { awaiting: 'text' });
        return showScreen(c, renderTextPrompt(draft.text));
      }
      case 'pp': {
        if (value === 'x') { const f = { ...draft }; delete f.playerId; return save(f); }
        setUi(ctx.db, uid, { awaiting: 'player' });
        const p = draft.playerId ? getPlayer(ctx, draft.playerId) : null;
        return showScreen(c, renderPlayerPrompt(p ? playerName(p) : null));
      }
      case 'save': {
        // Refuse rather than silently dropping the player: the user sees exactly what gets saved.
        if (draft.playerId) return answerCb(c, "Watches can't filter by player — clear the player filter, then save");
        const r = createWatch(ctx, uid, { kind: 'new_events', filters: draft });
        if (r.ok) return answerCb(c, '💾 Watch saved — I’ll alert you about new matching events');
        return answerCb(c, r.reason === 'limit'
          ? `You've reached the ${ctx.config.maxWatches}-watch limit — remove one under 🔔 My watches`
          : 'Could not save this watch');
      }
      case 'wd': return showScreen(c, renderDatePicker(ctx.now()));
      case 'wf': {
        if (!parseYmd(value)) return router.stale(c);
        return showScreen(c, renderDatePicker(ctx.now(), value));
      }
      case 'wr': {
        const from = parseYmd(value);
        const to = parseYmd(value2);
        if (!from || !to || to < from) return router.stale(c);
        return save({ ...draft, when: { from: from.startOf('day').toUTC().toISO()!, to: to.endOf('day').toUTC().toISO()! } });
      }
      default: {
        const f = applyFs(draft, field, value, field === 'st' ? listFavourites(ctx, uid) : []);
        if (f === null) return router.stale(c);
        if (f === 'nofav') return answerCb(c, 'No favourite stores yet');
        return save(f);
      }
    }
  });

  router.registerTextHandler('text', async (c, text) => {
    const uid = c.from!.id;
    const t = truncateSafe(text.trim(), MAX_TEXT);
    const f = { ...getUi(ctx.db, uid).draft };
    if (t) f.text = t; else delete f.text;
    setUi(ctx.db, uid, { draft: f });
    await showPanel(c, ctx, uid);
  });

  router.registerTextHandler('player', async (c, text) => {
    const uid = c.from!.id;
    const q = truncateSafe(text.trim(), MAX_TEXT);
    if (!q) return showPanel(c, ctx, uid);
    const hits = findPlayers(ctx, q);
    if (hits.length === 0) return showPanel(c, ctx, uid, `No players match "${q}".`);
    if (hits.length === 1) {
      setUi(ctx.db, uid, { draft: { ...getUi(ctx.db, uid).draft, playerId: hits[0]!.playerId } });
      return showPanel(c, ctx, uid);
    }
    await showScreen(c, renderPlayerPick(hits, q));
  });
}
