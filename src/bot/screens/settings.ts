import { InlineKeyboard } from 'grammy';
import { encodeCb } from '../callbacks.js';
import { answerCb, backHomeRow, esc, showScreen, type BotContext, type Screen } from '../ui.js';
import type { Router } from '../router.js';
import { summarizeFilters } from '../../domain/filters.js';
import { getUi } from '../../db/repos/uiState.js';
import type { Ctx } from '../../services/events.js';
import { getSettings, updateSettings } from '../../services/settings.js';
import type { UserSettings } from '../../domain/types.js';

type Reminders = UserSettings['reminders'];
export const QUIET_START = ['21:00', '22:00', '23:00', '00:00', '01:00'];
export const QUIET_END = ['06:00', '07:00', '08:00', '09:00', '10:00'];

/** Toggles one reminder ('day' = day before, '2h' = two hours before) and returns the resulting mode. */
export function toggleReminder(cur: Reminders, which: 'day' | '2h'): Reminders {
  const day = cur === 'both' || cur === 'day';
  const h2 = cur === 'both' || cur === '2h';
  const [d, h] = which === 'day' ? [!day, h2] : [day, !h2];
  return d && h ? 'both' : d ? 'day' : h ? '2h' : 'none';
}

export function renderSettings(s: UserSettings): Screen {
  const day = s.reminders === 'both' || s.reminders === 'day';
  const h2 = s.reminders === 'both' || s.reminders === '2h';
  const kb = new InlineKeyboard()
    .text(`${day ? '✅' : '☐'} Day before`, encodeCb('ss', 'rd')).text(`${h2 ? '✅' : '☐'} 2h before`, encodeCb('ss', 'r2')).row()
    .text(`🌙 Quiet hours: ${s.quiet.enabled ? 'On' : 'Off'}`, encodeCb('ss', 'qt')).row();
  if (s.quiet.enabled) kb.text(`From ${s.quiet.start}`, encodeCb('s', 'qs')).text(`Until ${s.quiet.end}`, encodeCb('s', 'qe')).row();
  kb.text(`📍 Area: ${s.defaultArea === 'SG' ? 'Singapore' : 'Singapore + Johor'}`, encodeCb('ss', 'area')).row();
  kb.text('📌 Use current search as default', encodeCb('ss', 'def')).row();
  if (s.defaultFilters) kb.text('✖ Clear default search', encodeCb('ss', 'defx')).row();
  kb.text(s.alertsPaused ? '▶ Resume all alerts' : '⏸ Pause all alerts', encodeCb('ss', 'pause')).row();
  for (const b of backHomeRow()) kb.text(b.text, b.callback_data);
  const rem = s.reminders === 'both' ? 'day before and 2 hours before' : s.reminders === 'day' ? 'day before only' : s.reminders === '2h' ? '2 hours before only' : 'none';
  const lines = [
    '⚙️ <b>Settings</b>',
    `⏰ Reminders: ${rem}`,
    `🌙 Quiet hours: ${s.quiet.enabled ? `${s.quiet.start}–${s.quiet.end} SGT` : 'off'}`,
    `📍 Area: ${s.defaultArea === 'SG' ? 'Singapore' : 'Singapore + Johor'}`,
    `📌 Default search: ${s.defaultFilters ? esc(summarizeFilters(s.defaultFilters, new Map())) : 'none'}`,
    ...(s.alertsPaused ? ['⏸ All alerts are paused'] : []),
  ];
  return { text: lines.join('\n'), keyboard: kb.row(), parseMode: 'HTML' };
}

export function renderQuietPicker(which: 'start' | 'end', current: string): Screen {
  const kb = new InlineKeyboard();
  const opts = which === 'start' ? QUIET_START : QUIET_END;
  for (const t of opts) kb.text(`${t === current ? '✅ ' : ''}${t}`, encodeCb('ss', which === 'start' ? 'qs' : 'qe', t.slice(0, 2)));
  kb.row();
  for (const b of backHomeRow(encodeCb('s'))) kb.text(b.text, b.callback_data);
  return { text: which === 'start' ? '🌙 Quiet hours start (SGT):' : '🌙 Quiet hours end (SGT):', keyboard: kb.row() };
}

export function registerSettingsScreens(router: Router, ctx: Ctx): void {
  const show = async (c: BotContext, uid: number) => showScreen(c, renderSettings(getSettings(ctx, uid)));

  router.register('s', async (c, [sub]) => {
    const uid = c.from?.id;
    if (uid == null) return router.stale(c);
    if (sub === undefined) return show(c, uid);
    if (sub !== 'qs' && sub !== 'qe') return router.stale(c);
    const q = getSettings(ctx, uid).quiet;
    await showScreen(c, renderQuietPicker(sub === 'qs' ? 'start' : 'end', sub === 'qs' ? q.start : q.end));
  });

  router.register('ss', async (c, [field, value]) => {
    const uid = c.from?.id;
    if (uid == null || !field) return router.stale(c);
    const cur = getSettings(ctx, uid);
    switch (field) {
      case 'rd': updateSettings(ctx, uid, { reminders: toggleReminder(cur.reminders, 'day') }); break;
      case 'r2': updateSettings(ctx, uid, { reminders: toggleReminder(cur.reminders, '2h') }); break;
      case 'qt': updateSettings(ctx, uid, { quiet: { ...cur.quiet, enabled: !cur.quiet.enabled } }); break;
      case 'qs':
      case 'qe': {
        const t = `${value}:00`;
        if (!(field === 'qs' ? QUIET_START : QUIET_END).includes(t)) return router.stale(c);
        updateSettings(ctx, uid, { quiet: { ...cur.quiet, [field === 'qs' ? 'start' : 'end']: t } });
        break;
      }
      case 'area': updateSettings(ctx, uid, { defaultArea: cur.defaultArea === 'SG' ? 'SG_MY' : 'SG' }); break;
      case 'def': {
        const ui = getUi(ctx.db, uid);
        updateSettings(ctx, uid, { defaultFilters: ui.draft });
        await answerCb(c, '📌 Current search saved as your default');
        break;
      }
      case 'defx': updateSettings(ctx, uid, { defaultFilters: null }); break;
      case 'pause': updateSettings(ctx, uid, { alertsPaused: !cur.alertsPaused }); break;
      default: return router.stale(c);
    }
    await show(c, uid);
  });
}
