import { describe, expect, test, vi } from 'vitest';
import { DateTime } from 'luxon';
import { makeBot } from './helpers.js';
import { mkEvent, NOW } from '../jobs/helpers.js';
import * as eventsRepo from '../../src/db/repos/events.js';
import { getUi } from '../../src/db/repos/uiState.js';
import { addFavourite } from '../../src/services/favourites.js';
import { markRegistered } from '../../src/services/registrations.js';
import { updateSettings } from '../../src/services/settings.js';
import { renderHome } from '../../src/bot/screens/home.js';
import {
  boldDigits, byDay, dayLabel, nextType, renderCalendar, renderCalendarDay, superscript, CAL_TYPES, DEFAULT_CAL, type MonthView,
} from '../../src/bot/screens/calendar.js';
import { SGT } from '../../src/time.js';

vi.mock('../../src/log.js', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const screens = (calls: any[]) => calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText');
const last = (calls: any[]) => screens(calls).at(-1)!.payload;
const buttons = (kb: any): { text: string; callback_data?: string }[] => kb.inline_keyboard.flat();

// NOW = Wed 2 Dec 2026 08:00 SGT.
const sgt = (iso: string) => DateTime.fromISO(iso, { zone: SGT }).toUTC().toISO()!;

function view(events = [mkEvent('a')], over: Partial<MonthView> = {}): MonthView {
  return {
    month: DateTime.fromISO('2026-12-01', { zone: SGT }),
    today: DateTime.fromISO('2026-12-02', { zone: SGT }),
    days: byDay(events), mine: new Set(), prefs: DEFAULT_CAL,
    hasPrev: false, hasNext: true, noFavourites: false, ...over,
  };
}

describe('calendar rendering', () => {
  test('day labels: bold date with raised event count', () => {
    expect(boldDigits(19)).toBe('𝟏𝟗');
    expect(superscript(43)).toBe('⁴³');
    expect(dayLabel(19, 43)).toBe('𝟏𝟗⁴³');
    expect(dayLabel(7, 0)).toBe('𝟕');
  });

  test('buttons form a Mon–Sun month grid; only upcoming days with events open a day', () => {
    const evs = [
      mkEvent('past', { startsAt: sgt('2026-12-01T19:00') }),
      mkEvent('a', { startsAt: sgt('2026-12-04T19:00') }),
      mkEvent('b', { startsAt: sgt('2026-12-04T20:00') }),
      mkEvent('c', { startsAt: sgt('2026-12-13T12:00') }),
    ];
    const s = renderCalendar(view(evs, { mine: new Set(['2026-12-13']) }));
    const rows = s.keyboard.inline_keyboard.map((r: any[]) => r.map((b) => b.text));
    expect(rows[0]).toEqual(['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']);
    // 1 Dec 2026 is a Tuesday; the 1st is past, so no count.
    expect(rows[1]).toEqual([' ', '𝟏', '𝟐', '𝟑', '𝟒²', '𝟓', '𝟔']);
    expect(rows[2]!.at(-1)).toBe('𝟏𝟑¹');
    for (const r of rows.slice(1, 6)) expect(r).toHaveLength(7);
    const open = s.keyboard.inline_keyboard.flat().filter((b: any) => b.callback_data.startsWith('cal:d:'));
    expect(open.map((b: any) => b.callback_data)).toEqual(['cal:d:20261204:0', 'cal:d:20261213:0']);
    expect(s.keyboard.inline_keyboard.flat().find((b: any) => b.text === '𝟏')!.callback_data).toBe('cal:x');
    expect(s.text).toContain('3 upcoming events this month · busiest: Fri 4 (2), Sun 13 (1)');
    expect(s.text).toContain('✓ Yours: Sun 13');
    expect(s.text).toContain('Small numbers = events that day');
    expect(s.text).not.toContain('<pre>');
  });

  test('navigation buttons, filters and callback sizes', () => {
    const s = renderCalendar(view([mkEvent('a')], { hasPrev: true, hasNext: true }));
    const labels = buttons(s.keyboard).map((b) => b.text);
    expect(labels).toEqual(expect.arrayContaining(['◀ Nov', 'Today', 'Jan ▶', 'Type: All events ▾', '⭐ My stores: off', '🏠 Home']));
    for (const b of buttons(s.keyboard)) expect(Buffer.byteLength(b.callback_data!)).toBeLessThanOrEqual(64);
    const none = renderCalendar(view([], { hasPrev: false, hasNext: false }));
    expect(buttons(none.keyboard).map((b) => b.text)).not.toContain('◀ Nov');
    expect(none.text).toContain('No upcoming events this month');
  });

  test('type filter cycles through all types and back to All', () => {
    let t: string | null = null;
    const seen: (string | null)[] = [];
    for (let i = 0; i < CAL_TYPES.length; i++) { t = nextType(t); seen.push(t); }
    expect(seen.at(-1)).toBeNull();
    expect(new Set(seen).size).toBe(CAL_TYPES.length);
  });

  test('day view lists events 5 per page with numbered buttons and back to the month', () => {
    const evs = Array.from({ length: 7 }, (_, i) => mkEvent(`d${i}`, { name: `Day event ${i}` }));
    const s = renderCalendarDay('20261204', evs, 1, DEFAULT_CAL);
    expect(s.text).toContain('Friday 4 December');
    expect(s.text).toContain('7 events · page 2/2');
    expect(s.text).toContain('Day event 6');
    const b = buttons(s.keyboard);
    expect(b.filter((x) => x.callback_data?.startsWith('e:')).map((x) => x.text)).toEqual(['6', '7']);
    expect(b.find((x) => x.text === '⬅ Calendar')!.callback_data).toBe('cal:m:202612');
    expect(b.find((x) => x.text === '◀ Prev')!.callback_data).toBe('cal:d:20261204:0');
  });
});

describe('calendar through the bot', () => {
  function seed(t: ReturnType<typeof makeBot>) {
    eventsRepo.upsertEvents(t.ctx.db, [
      mkEvent('sk', { type: 'SUMMONER_SKIRMISH', startsAt: sgt('2026-12-05T13:00') }),
      mkEvent('nn', { type: 'NEXUS_NIGHT', startsAt: sgt('2026-12-05T19:30'), storeId: 's2', storeName: 'Abyss' }),
      mkEvent('jan', { startsAt: sgt('2027-01-09T13:00') }),
      mkEvent('jb', { startsAt: sgt('2026-12-06T13:00'), country: 'MY' }),
    ], NOW);
  }

  test('home menu has a Calendar button and /calendar opens it', async () => {
    expect(buttons(renderHome().keyboard).find((b) => b.text === '📅 Calendar')!.callback_data).toBe('cal');
    const t = makeBot(); seed(t);
    await t.send(t.msg(1, '/calendar'));
    expect(last(t.calls).text).toContain('December 2026');
  });

  test('month view uses the default area, type filter and my-stores filter', async () => {
    const t = makeBot(); seed(t);
    await t.send(t.cb(1, 'cal'));
    let p = last(t.calls);
    expect(p.text).toContain('2 upcoming events this month'); // Johor event excluded by default area SG
    expect(buttons(p.reply_markup).map((b) => b.callback_data)).toContain('cal:d:20261205:0');

    updateSettings(t.ctx, 1, { defaultArea: 'SG_MY' });
    await t.send(t.cb(1, 'cal'));
    expect(last(t.calls).text).toContain('3 upcoming events this month');

    await t.send(t.cb(1, 'cal:tp')); // pick list of every type
    p = last(t.calls);
    expect(buttons(p.reply_markup).filter((b) => b.callback_data?.startsWith('cal:ts:')).map((b) => b.text))
      .toEqual(['✓ All events', 'Skirmish', 'Nexus Night', 'Pre-Rift', 'Nexus Cup', 'Challenge Series', 'Learn to Play', 'Open Play']);
    expect(buttons(p.reply_markup).find((b) => b.text === '⬅ Back')!.callback_data).toBe('cal');
    await t.send(t.cb(1, 'cal:ts:1')); // → Skirmish
    p = last(t.calls);
    expect(p.text).toContain('Skirmish');
    expect(p.text).toContain('1 upcoming event this month');
    expect(getUi(t.ctx.db, 1).cal?.type).toBe('SUMMONER_SKIRMISH');

    await t.send(t.cb(1, 'cal:ts:2')); // → Nexus Night
    expect(getUi(t.ctx.db, 1).cal?.type).toBe('NEXUS_NIGHT');
    await t.send(t.cb(1, 'cal:f')); // my stores on, no favourites
    expect(last(t.calls).text).toContain('no favourite stores');
    addFavourite(t.ctx, 1, 's2');
    await t.send(t.cb(1, 'cal'));
    expect(last(t.calls).text).toContain('1 upcoming event this month');
  });

  test('months clamp to the event range, and day view shows that day only', async () => {
    const t = makeBot(); seed(t);
    await t.send(t.cb(1, 'cal:m:202701'));
    let p = last(t.calls);
    expect(p.text).toContain('January 2027');
    expect(buttons(p.reply_markup).map((b) => b.text)).not.toContain('Feb ▶');
    await t.send(t.cb(1, 'cal:m:203001')); // beyond the last event → clamped
    expect(last(t.calls).text).toContain('January 2027');
    await t.send(t.cb(1, 'cal:m:202001')); // before this month → clamped
    expect(last(t.calls).text).toContain('December 2026');

    markRegistered(t.ctx, 1, 'sk');
    await t.send(t.cb(1, 'cal:now'));
    expect(last(t.calls).text).toContain('✓ Yours: Sat 5');

    await t.send(t.cb(1, 'cal:d:20261205:0'));
    p = last(t.calls);
    expect(p.text).toContain('Saturday 5 December');
    expect(p.text).toContain('2 events');
    expect(buttons(p.reply_markup).filter((b) => b.callback_data?.startsWith('e:')).map((b) => b.callback_data))
      .toEqual(['e:sk', 'e:nn']);
  });

  test('weekday, blank and empty-day buttons do nothing', async () => {
    const t = makeBot(); seed(t);
    await t.send(t.cb(1, 'cal:x'));
    expect(screens(t.calls)).toHaveLength(0);
    expect(t.calls.filter((c) => c.method === 'answerCallbackQuery')).toHaveLength(1);
  });

  test('bad callback data goes to the stale handler', async () => {
    const t = makeBot(); seed(t);
    for (const d of ['cal:m:xx', 'cal:d:2026', 'cal:d:20261305:0', 'cal:zz']) {
      await t.send(t.cb(1, d));
      expect(t.calls.some((c) => c.method === 'answerCallbackQuery' && /No longer available/.test(c.payload?.text ?? ''))).toBe(true);
      t.calls.length = 0;
    }
  });
});
