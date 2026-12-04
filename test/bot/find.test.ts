import { describe, expect, test, vi } from 'vitest';
import { makeBot } from './helpers.js';
import { mkEvent, NOW } from '../jobs/helpers.js';
import * as eventsRepo from '../../src/db/repos/events.js';
import { getUi, setUi } from '../../src/db/repos/uiState.js';
import { kvSet } from '../../src/db/repos/kv.js';
import { addFavourite } from '../../src/services/favourites.js';
import { updateSettings } from '../../src/services/settings.js';
import { listWatches } from '../../src/services/watches.js';
import { searchEvents } from '../../src/services/events.js';
import { renderFindPanel } from '../../src/bot/screens/find.js';
import { renderResults } from '../../src/bot/screens/results.js';
import { DEFAULT_FILTERS, type EventDetail, type Registrant } from '../../src/domain/types.js';

vi.mock('../../src/log.js', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const screens = (calls: any[]) => calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText');
const last = (calls: any[]) => screens(calls).at(-1)!.payload;
const buttons = (kb: any): { text: string; callback_data?: string; url?: string }[] => kb.inline_keyboard.flat();
const btn = (payload: any, prefix: string) => buttons(payload.reply_markup).find((b) => b.text.startsWith(prefix));
const hrs = (h: number) => new Date(Date.parse(NOW) + h * 3600_000).toISOString();

function seedSome(t: ReturnType<typeof makeBot>) {
  eventsRepo.upsertEvents(t.ctx.db, [
    mkEvent('a', { startsAt: hrs(10), regPolicy: 'OPEN' }),
    mkEvent('b', { startsAt: hrs(20), regPolicy: 'CLOSED' }),
    mkEvent('c', { startsAt: hrs(30), registered: 16 }),
    mkEvent('d', { startsAt: hrs(40), regPolicy: 'CLOSED', registered: 16, name: 'Abyss Skirmish' }),
    mkEvent('e', { startsAt: hrs(50), registered: 7 }),
    mkEvent('f', { startsAt: hrs(60), registered: 12 }),
    mkEvent('g', { startsAt: hrs(70), registered: 15 }),
  ], NOW);
}

function detail(eventId: string, registrants: Registrant[]): EventDetail {
  return {
    eventId, description: null, regPolicy: 'OPEN', countryCode: 'SG', registrationStartAt: null, registrationEndAt: null,
    matchFormat: 'BO1', structure: 'SWISS', roundCount: 3, deckSubmissionPolicy: null, status: null, endsAt: null,
    registered: registrants.filter((r) => r.status === 'REGISTERED').length, waitlisted: 0, capacity: 16, waitlistCapacity: 0, registrants,
  };
}

describe('find panel', () => {
  test('find panel cycles reg and spots independently', async () => {
    const t = makeBot();
    await t.send(t.cb(1, 'f'));
    expect(btn(last(t.calls), 'Reg.:')!.callback_data).toBe('fs:o:rg');
    await t.send(t.cb(1, 'fs:rg:open'));
    expect(getUi(t.ctx.db, 1).draft).toMatchObject({ reg: 'open', spots: 'any' });
    await t.send(t.cb(1, 'fs:sp:full'));
    expect(getUi(t.ctx.db, 1).draft).toMatchObject({ reg: 'open', spots: 'full' });
    const p = last(t.calls);
    expect(btn(p, 'Reg.:')!.text).toContain('Open');
    expect(btn(p, 'Spots:')!.text).toContain('Full');
    expect(screens(t.calls).at(-1)!.method).toBe('editMessageText');
  });

  test('Show results count matches searchEvents', async () => {
    const t = makeBot();
    seedSome(t);
    await t.send(t.cb(1, 'f'));
    await t.send(t.cb(1, 'fs:rg:open'));
    const n = searchEvents(t.ctx, getUi(t.ctx.db, 1).draft).length;
    expect(n).toBe(5);
    expect(btn(last(t.calls), 'Show ')!.text).toBe(`Show ${n} results →`);
    await t.send(t.cb(1, 'r:0'));
    let p = last(t.calls);
    expect(buttons(p.reply_markup).filter((b) => b.callback_data?.startsWith('e:'))).toHaveLength(5);
    expect(btn(p, 'Next ▶')).toBeUndefined(); // 5 results fit one page
    expect(getUi(t.ctx.db, 1).lastQuery).toMatchObject({ reg: 'open' });
    await t.send(t.cb(1, 'r:1'));
    p = last(t.calls);
    expect(buttons(p.reply_markup).filter((b) => b.callback_data?.startsWith('e:'))).toHaveLength(5);
    expect(getUi(t.ctx.db, 1).page).toBe(0); // clamped: 5 results fit one page
    await t.send(t.cb(1, 'fs:rg:any'));
    await t.send(t.cb(1, 'r:0'));
    expect(btn(last(t.calls), 'Next ▶')!.callback_data).toBe('r:1');
    await t.send(t.cb(1, 'r:1'));
    p = last(t.calls);
    expect(buttons(p.reply_markup).filter((b) => b.callback_data?.startsWith('e:')).map((b) => b.callback_data)).toEqual(['e:f', 'e:g']);
    expect(btn(p, '◀')!.callback_data).toBe('r:0');
  });

  test('text prompt captures next message, not AI', async () => {
    const t = makeBot();
    seedSome(t);
    const fb: string[] = [];
    t.router.fallbackText = async (_c, text) => { fb.push(text); };
    await t.send(t.cb(1, 'f'));
    await t.send(t.cb(1, 'fs:tx'));
    expect(getUi(t.ctx.db, 1).awaiting).toBe('text');
    await t.send(t.msg(1, 'abyss'));
    expect(fb).toEqual([]);
    expect(getUi(t.ctx.db, 1).draft.text).toBe('abyss');
    expect(btn(last(t.calls), 'Show ')!.text).toBe('Show 1 results →');
    expect(btn(last(t.calls), '🔤')!.text).toContain('abyss');
    await t.send(t.msg(1, 'what next?'));
    expect(fb).toEqual(['what next?']);
  });

  test('player prompt: several matches show a pick list, picking sets the filter', async () => {
    const t = makeBot();
    seedSome(t);
    eventsRepo.applyDetail(t.ctx.db, detail('a', [
      { playerId: 'p1', displayName: 'RubyRose', tagLine: 'SG1', status: 'REGISTERED', waitlistPosition: null },
      { playerId: 'p2', displayName: 'Rubyx', tagLine: null, status: 'REGISTERED', waitlistPosition: null },
    ]), NOW);
    await t.send(t.cb(1, 'fs:pp'));
    expect(getUi(t.ctx.db, 1).awaiting).toBe('player');
    await t.send(t.msg(1, 'ruby'));
    const pick = buttons(last(t.calls).reply_markup).filter((b) => b.callback_data?.startsWith('pl:'));
    expect(pick.map((b) => b.callback_data)).toEqual(['pl:p1:f', 'pl:p2:f']);
    expect(pick[0]!.text).toBe('RubyRose#SG1 · 1 upcoming');
    await t.send(t.cb(1, 'pl:p1:f'));
    expect(getUi(t.ctx.db, 1).draft.playerId).toBe('p1');
    expect(btn(last(t.calls), '👤')!.text).toContain('RubyRose#SG1');
    expect(btn(last(t.calls), 'Show ')!.text).toBe('Show 1 results →');
    // single match goes straight to the panel
    await t.send(t.cb(1, 'fs:pp'));
    await t.send(t.msg(1, 'rubyx'));
    expect(getUi(t.ctx.db, 1).draft.playerId).toBe('p2');
    // no match keeps the filter and says so
    await t.send(t.cb(1, 'fs:pp'));
    await t.send(t.msg(1, 'nobody'));
    expect(last(t.calls).text).toContain('No players match');
    expect(getUi(t.ctx.db, 1).draft.playerId).toBe('p2');
  });

  test('size buttons: < 8 sets maxRegistered 7, < 16 sets 15 (R12)', async () => {
    const t = makeBot();
    await t.send(t.cb(1, 'f'));
    expect(btn(last(t.calls), 'Size:')!.callback_data).toBe('fs:o:sz');
    await t.send(t.cb(1, 'fs:sz:8'));
    expect(getUi(t.ctx.db, 1).draft.maxRegistered).toBe(7);
    expect(btn(last(t.calls), 'Size:')!.text).toContain('< 8');
    await t.send(t.cb(1, 'fs:sz:16'));
    expect(getUi(t.ctx.db, 1).draft.maxRegistered).toBe(15);
    await t.send(t.cb(1, 'fs:sz:s2'));
    expect(getUi(t.ctx.db, 1).draft).toMatchObject({ minSpotsLeft: 2 });
    expect(getUi(t.ctx.db, 1).draft.maxRegistered).toBeUndefined();
    await t.send(t.cb(1, 'fs:sz:any'));
    expect(getUi(t.ctx.db, 1).draft.minSpotsLeft).toBeUndefined();
  });

  test('type, format, players, when, fee, area, waitlist rows cycle', async () => {
    const t = makeBot();
    await t.send(t.cb(1, 'f'));
    for (const d of ['fs:t:1', 'fs:fm:2', 'fs:pf:1', 'fs:w:today', 'fs:fe:15', 'fs:ar:SG_MY', 'fs:wl:1']) await t.send(t.cb(1, d));
    expect(getUi(t.ctx.db, 1).draft).toMatchObject({
      types: ['NEXUS_NIGHT'], formats: ['SEALED'], playerFormats: ['ONE_V_ONE'], when: { preset: 'today' },
      maxFeeMinor: 1500, area: 'SG_MY', waitlistOnly: true,
    });
    const p = last(t.calls);
    expect(btn(p, 'Type:')!.text).toBe('Type: Nexus Night ▾');
    expect(btn(p, 'Fee:')!.text).toBe('Fee: ≤ SGD 15 ▾');
    await t.send(t.cb(1, 'fs:fe:free'));
    expect(getUi(t.ctx.db, 1).draft).toMatchObject({ freeOnly: true });
    expect(getUi(t.ctx.db, 1).draft.maxFeeMinor).toBeUndefined();
    await t.send(t.cb(1, 'fs:t:0'));
    expect(getUi(t.ctx.db, 1).draft.types).toBeUndefined();
    await t.send(t.cb(1, 'fs:reset'));
    expect(getUi(t.ctx.db, 1).draft).toEqual(DEFAULT_FILTERS);
  });

  test('tapping a filter opens a pick list of every value; picking one sets it and returns to the panel', async () => {
    const t = makeBot();
    await t.send(t.cb(1, 'f'));
    expect(btn(last(t.calls), 'Type:')!.callback_data).toBe('fs:o:t');
    await t.send(t.cb(1, 'fs:o:t'));
    let p = last(t.calls);
    expect(p.text).toContain('Event type');
    const opts = buttons(p.reply_markup).filter((b) => b.callback_data?.startsWith('fs:t:'));
    expect(opts.map((b) => b.text)).toEqual(['✓ Any', 'Nexus Night', 'Skirmish', 'Pre-Rift', 'Nexus Cup', 'Challenge Series', 'Learn to Play', 'Open Play']);
    expect(btn(p, '⬅ Back')!.callback_data).toBe('fs:p');
    await t.send(t.cb(1, 'fs:t:5')); // Challenge Series in one tap
    expect(getUi(t.ctx.db, 1).draft.types).toEqual(['CHALLENGE_SERIES']);
    p = last(t.calls);
    expect(btn(p, 'Type:')!.text).toBe('Type: Challenge Series ▾');
    expect(screens(t.calls).at(-1)!.method).toBe('editMessageText');
    // the current value is ticked when the list is reopened
    await t.send(t.cb(1, 'fs:o:t'));
    expect(btn(last(t.calls), '✓ ')!.text).toBe('✓ Challenge Series');
  });

  test('every pick list offers all its values, and When includes Pick dates', async () => {
    const t = makeBot();
    await t.send(t.cb(1, 'f'));
    const values = async (field: string) => {
      await t.send(t.cb(1, `fs:o:${field}`));
      return buttons(last(t.calls).reply_markup).filter((b) => !['⬅ Back', '🏠 Home'].includes(b.text)).map((b) => b.callback_data);
    };
    expect(await values('fm')).toEqual(['fs:fm:0', 'fs:fm:1', 'fs:fm:2', 'fs:fm:3']);
    expect(await values('pf')).toEqual(['fs:pf:0', 'fs:pf:1', 'fs:pf:2']);
    expect(await values('rg')).toEqual(['fs:rg:any', 'fs:rg:open', 'fs:rg:closed']);
    expect(await values('sp')).toEqual(['fs:sp:any', 'fs:sp:has', 'fs:sp:full']);
    expect(await values('sz')).toEqual(['fs:sz:any', 'fs:sz:8', 'fs:sz:16', 'fs:sz:s2', 'fs:sz:s4']);
    expect(await values('fe')).toEqual(['fs:fe:any', 'fs:fe:free', 'fs:fe:15']);
    expect(await values('w')).toEqual(['fs:w:today', 'fs:w:weekend', 'fs:w:7d', 'fs:w:14d', 'fs:w:all', 'fs:wd']);
    expect(btn(last(t.calls), '✓ ')!.text).toBe('✓ 14 days');
    t.calls.length = 0;
    await t.send(t.cb(1, 'fs:o:nope'));
    expect(getUi(t.ctx.db, 1).draft).toEqual(DEFAULT_FILTERS);
  });

  test('stores: My stores uses favourites, none → stays All with a toast', async () => {
    const t = makeBot();
    await t.send(t.cb(1, 'f'));
    t.calls.length = 0;
    await t.send(t.cb(1, 'fs:st:my'));
    expect(getUi(t.ctx.db, 1).draft.storeIds).toBeUndefined();
    expect(t.calls.filter((c) => c.method === 'answerCallbackQuery').map((c) => c.payload.text)).toEqual(['No favourite stores yet']);
    addFavourite(t.ctx, 1, 's1');
    await t.send(t.cb(1, 'fs:st:my'));
    expect(getUi(t.ctx.db, 1).draft.storeIds).toEqual(['s1']);
  });

  test('pick dates sets a custom SGT range', async () => {
    const t = makeBot();
    await t.send(t.cb(1, 'fs:wd'));
    const days = buttons(last(t.calls).reply_markup).filter((b) => b.callback_data?.startsWith('fs:wf:'));
    expect(days).toHaveLength(14);
    expect(days[0]!.callback_data).toBe('fs:wf:20261202');
    await t.send(t.cb(1, 'fs:wf:20261205'));
    const ends = buttons(last(t.calls).reply_markup).filter((b) => b.callback_data?.startsWith('fs:wr:'));
    expect(ends[0]!.callback_data).toBe('fs:wr:20261205:20261205');
    expect(ends).toHaveLength(11);
    await t.send(t.cb(1, 'fs:wr:20261205:20261207'));
    expect(getUi(t.ctx.db, 1).draft.when).toEqual({ from: '2026-12-04T16:00:00.000Z', to: '2026-12-07T15:59:59.999Z' });
    expect(btn(last(t.calls), 'When:')!.text).toContain('5 Dec–7 Dec');
    await t.send(t.cb(1, 'fs:wr:20261207:20261205')); // reversed range is stale
    expect(t.calls.some((c) => c.method === 'answerCallbackQuery' && c.payload.text === 'No longer available')).toBe(true);
  });

  test('save as watch creates a new_events watch with the draft', async () => {
    const t = makeBot();
    await t.send(t.cb(1, 'f'));
    await t.send(t.cb(1, 'fs:rg:open'));
    await t.send(t.cb(1, 'fs:save'));
    const ws = listWatches(t.ctx, 1);
    expect(ws).toHaveLength(1);
    expect(ws[0]).toMatchObject({ kind: 'new_events', filters: { reg: 'open' } });
    expect(t.calls.some((c) => c.method === 'answerCallbackQuery' && /Watch saved/.test(c.payload.text ?? ''))).toBe(true);
  });

  test('save as watch refuses when a player filter is set, and saves for all dates otherwise', async () => {
    const t = makeBot();
    await t.send(t.cb(1, 'f'));
    setUi(t.ctx.db, 1, { draft: { ...getUi(t.ctx.db, 1).draft, playerId: 'p1', when: { preset: 'weekend' } } });
    await t.send(t.cb(1, 'fs:save'));
    expect(listWatches(t.ctx, 1)).toHaveLength(0);
    expect(t.calls.some((c) => c.method === 'answerCallbackQuery' && /can't filter by player/i.test(c.payload.text ?? ''))).toBe(true);
    await t.send(t.cb(1, 'fs:pp:x'));
    await t.send(t.cb(1, 'fs:save'));
    expect(listWatches(t.ctx, 1)[0]!.filters!.when).toEqual({ preset: 'all' });
  });

  test('draft starts from settings defaults, then from the last query', async () => {
    const t = makeBot();
    updateSettings(t.ctx, 1, { defaultArea: 'SG_MY' });
    await t.send(t.cb(1, 'f'));
    expect(getUi(t.ctx.db, 1).draft.area).toBe('SG_MY');
    await t.send(t.cb(1, 'fs:rg:closed'));
    await t.send(t.cb(1, 'r:0'));
    await t.send(t.cb(1, 'fs:rg:open')); // edited but not searched
    await t.send(t.cb(1, 'home'));
    await t.send(t.cb(1, 'f'));
    expect(getUi(t.ctx.db, 1).draft).toMatchObject({ reg: 'closed', area: 'SG_MY' });
  });

  test('panel shows data-as-of time in SGT and escapes HTML', () => {
    const s = renderFindPanel({ ...DEFAULT_FILTERS, text: '<b>&' }, 3, '2026-12-02T06:05:00.000Z');
    expect(s.parseMode).toBe('HTML');
    expect(s.text).toContain('Data as of 14:05');
    expect(s.text).toContain('&lt;b&gt;&amp;');
    expect(s.text).not.toContain('<b>&');
  });

  test('results list full details in the text with short numbered buttons; callback data ≤ 64 bytes', () => {
    const ev = mkEvent('117670305495672479', { name: 'N'.repeat(200), registered: 12, capacity: 16, storeName: 'Abyss <Co>' });
    const s = renderResults([ev, mkEvent('x', { name: 'Short' })], 1, 7, NOW);
    const evBtns = buttons(s.keyboard).filter((b) => b.callback_data?.startsWith('e:'));
    expect(evBtns.map((b) => b.text)).toEqual(['6', '7']); // numbers continue across pages
    expect(s.text).toContain('<b>6. Fri 4 Dec 8:00am</b>');
    expect(s.text).toContain('🏪 Abyss &lt;Co&gt;');
    expect(s.text).toContain('👥 12/16');
    expect(s.text).toContain('7. Fri 4 Dec 8:00am</b>\nShort');
    expect(s.text.length).toBeLessThanOrEqual(4096);
    const panel = renderFindPanel({ ...DEFAULT_FILTERS, playerId: '019ffd01-5760-75a4-8ddb-bb3705490b5b' }, 1, null, { player: 'x'.repeat(100) });
    for (const b of [...buttons(s.keyboard), ...buttons(panel.keyboard)]) {
      if (b.callback_data) expect(Buffer.byteLength(b.callback_data)).toBeLessThanOrEqual(64);
    }
  });
});

describe('router rulings (R15)', () => {
  test('every callback is answered exactly once', async () => {
    const t = makeBot();
    for (const d of ['f', 'fs:rg:open', 'home', 'zzz', 'fs:st:my', 'r:0']) {
      t.calls.length = 0;
      await t.send(t.cb(1, d));
      expect(t.calls.filter((c) => c.method === 'answerCallbackQuery')).toHaveLength(1);
    }
  });

  test('slash commands and Home clear awaiting', async () => {
    const t = makeBot();
    setUi(t.ctx.db, 1, { awaiting: 'text' });
    await t.send(t.msg(1, '/help'));
    expect(getUi(t.ctx.db, 1).awaiting).toBeNull();
    setUi(t.ctx.db, 1, { awaiting: 'player' });
    await t.send(t.cb(1, 'home'));
    expect(getUi(t.ctx.db, 1).awaiting).toBeNull();
    setUi(t.ctx.db, 1, { awaiting: 'text' });
    await t.send(t.msg(1, '/find'));
    expect(getUi(t.ctx.db, 1).awaiting).toBeNull();
    expect(last(t.calls).text).toContain('Find events');
  });

  test('data-as-of uses the last successful sweep', async () => {
    const t = makeBot();
    kvSet(t.ctx.db, 'sweep:lastSuccessAt', '2026-12-02T01:30:00.000Z');
    await t.send(t.cb(1, 'f'));
    expect(last(t.calls).text).toContain('Data as of 09:30');
  });
});
