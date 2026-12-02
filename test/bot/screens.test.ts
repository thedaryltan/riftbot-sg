import { describe, expect, test, vi } from 'vitest';
import { makeBot } from './helpers.js';
import { mkEvent } from '../jobs/helpers.js';
import * as eventsRepo from '../../src/db/repos/events.js';
import { upsertStores } from '../../src/db/repos/stores.js';
import { getUi, setUi } from '../../src/db/repos/uiState.js';
import { createWatch, listWatches } from '../../src/services/watches.js';
import { listFavourites } from '../../src/services/favourites.js';
import { markRegistered, myEvents } from '../../src/services/registrations.js';
import { getSettings } from '../../src/services/settings.js';
import { renderStores } from '../../src/bot/screens/stores.js';
import { renderWatches } from '../../src/bot/screens/watches.js';
import { renderSettings, toggleReminder } from '../../src/bot/screens/settings.js';
import { renderMyEvents } from '../../src/bot/screens/myEvents.js';
import type { Store } from '../../src/domain/types.js';

vi.mock('../../src/log.js', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const screens = (calls: any[]) => calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText');
const last = (calls: any[]) => screens(calls).at(-1)!.payload;
const buttons = (kb: any): { text: string; callback_data?: string }[] => kb.inline_keyboard.flat();
const toasts = (calls: any[]) => calls.filter((c) => c.method === 'answerCallbackQuery').map((c) => c.payload?.text);
const store = (id: string, name: string): Store => ({ id, regionId: 'sg', name, address: null, city: null, lat: null, lng: null });

function seed(t: ReturnType<typeof makeBot>) {
  upsertStores(t.ctx.db, [store('s1', 'Store One'), store('s2', 'abyss games'), store('s3', 'Zeta')]);
  eventsRepo.upsertEvents(t.ctx.db, [mkEvent('e1'), mkEvent('e2', { storeId: 's2', storeName: 'abyss games' })], t.ctx.now());
}

describe('stores', () => {
  test('favourites first, then A-Z, 8 per page, search prompt', () => {
    const all = Array.from({ length: 10 }, (_, i) => store(`x${i}`, `Shop ${String.fromCharCode(65 + i)}`));
    const s = renderStores(all, ['x9'], 0);
    const labels = buttons(s.keyboard).map((b) => b.text);
    expect(labels.slice(0, 3)).toEqual(['⭐ Shop J', 'Shop A', 'Shop B']);
    expect(labels.filter((l) => l.startsWith('Shop') || l.startsWith('⭐')).length).toBe(8);
    expect(labels).toContain('🔤 Search');
    expect(labels).toContain('▶');
    for (const b of buttons(s.keyboard)) expect(Buffer.byteLength(b.callback_data!)).toBeLessThanOrEqual(64);
  });

  test('store watch button creates new_events watch with storeIds', async () => {
    const t = makeBot(); seed(t);
    await t.send(t.cb(1, 'st:s1:0'));
    expect(buttons(last(t.calls).reply_markup).map((b) => b.text)).toEqual(expect.arrayContaining(['🔔 Watch new events', '☆ Favourite']));
    await t.send(t.cb(1, 'st:s1:w'));
    const w = listWatches(t.ctx, 1);
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ kind: 'new_events', filters: { storeIds: ['s1'] } });
    await t.send(t.cb(1, 'st:s1:f'));
    expect(listFavourites(t.ctx, 1)).toEqual(['s1']);
    expect(buttons(last(t.calls).reply_markup).map((b) => b.text)).toContain('⭐ Favourite');
  });

  test('store search prompt sets awaiting, text filters the list', async () => {
    const t = makeBot(); seed(t);
    await t.send(t.cb(1, 'sts:q'));
    expect(getUi(t.ctx.db, 1).awaiting).toBe('store');
    await t.send(t.msg(1, 'abyss'));
    expect(getUi(t.ctx.db, 1).awaiting).toBeNull();
    const l = buttons(last(t.calls).reply_markup).map((b) => b.text);
    expect(l).toContain('abyss games');
    expect(l).not.toContain('Zeta');
    await t.send(t.cb(1, 'sts'));
    expect(buttons(last(t.calls).reply_markup).map((b) => b.text)).toContain('Zeta');
  });

  test('stale store id answers gracefully', async () => {
    const t = makeBot();
    await t.send(t.cb(1, 'st:nope:0'));
    expect(toasts(t.calls)).toEqual(['No longer available']);
    expect(last(t.calls).text).toContain('Riftbound Singapore');
  });
});

describe('my events', () => {
  test('rows open the event and unmark with ✖', async () => {
    const t = makeBot(); seed(t);
    markRegistered(t.ctx, 1, 'e1');
    await t.send(t.cb(1, 'me'));
    const b = buttons(last(t.calls).reply_markup);
    expect(b.map((x) => x.callback_data)).toEqual(expect.arrayContaining(['e:e1', 'me:x:e1']));
    await t.send(t.cb(1, 'me:x:e1'));
    expect(myEvents(t.ctx, 1)).toHaveLength(0);
    expect(last(t.calls).text).toContain('Nothing here yet');
    expect(buttons(renderMyEvents([]).keyboard)).toHaveLength(2);
  });

  test('lists details in text, pages 5 at a time, numbered open and ✖ buttons', () => {
    const evs = Array.from({ length: 7 }, (_, i) => mkEvent(`m${i}`, { name: `Event ${i}` }));
    const s = renderMyEvents(evs, 1);
    const b = buttons(s.keyboard);
    expect(b.filter((x) => x.callback_data?.startsWith('e:')).map((x) => x.text)).toEqual(['6', '7']);
    expect(b.filter((x) => x.callback_data?.startsWith('me:x:')).map((x) => x.text)).toEqual(['✖ 6', '✖ 7']);
    expect(b.find((x) => x.text === '◀ Prev')!.callback_data).toBe('me:p:0');
    expect(s.text).toContain('page 2/2');
    expect(s.text).toContain('Event 6');
    expect(s.text).not.toContain('Event 4');
  });
});

describe('watches', () => {
  test('lines use names or summaries with kind labels, pause and delete buttons', () => {
    const base = { userId: 1, eventId: null, createdAt: '', lastFiredAt: null } as const;
    const s = renderWatches([
      { ...base, id: 1, kind: 'new_events', name: 'My <watch>', filters: null, paused: false },
      { ...base, id: 2, kind: 'spot', name: null, filters: null, eventId: 'e1', paused: true },
      { ...base, id: 3, kind: 'reg_open', name: null, filters: null, eventId: 'e2', paused: false },
    ], new Map(), new Map([['e1', 'Cup & Co']]));
    expect(s.text).toContain('1. 🆕 My &lt;watch&gt;');
    expect(s.text).toContain('2. 🎟 Spot opens: Cup &amp; Co');
    expect(s.text).toContain('3. 🔓');
    expect(buttons(s.keyboard).map((b) => b.callback_data)).toEqual(expect.arrayContaining(['wa:p:1', 'wa:r:2', 'wa:d:3']));
  });

  test('pause, resume, delete flow', async () => {
    const t = makeBot(); seed(t);
    const r = createWatch(t.ctx, 1, { kind: 'new_events' });
    const id = r.ok ? r.watch.id : 0;
    await t.send(t.cb(1, `wa:p:${id}`));
    expect(listWatches(t.ctx, 1)[0]!.paused).toBe(true);
    await t.send(t.cb(1, `wa:r:${id}`));
    expect(listWatches(t.ctx, 1)[0]!.paused).toBe(false);
    await t.send(t.cb(1, `wa:d:${id}`));
    expect(listWatches(t.ctx, 1)).toHaveLength(0);
  });

  test('watch limit reached shows friendly message (store watch and resume)', async () => {
    const t = makeBot(); seed(t);
    (t.ctx.config as any).maxWatches = 1;
    const a = createWatch(t.ctx, 1, { kind: 'new_events' });
    const id = a.ok ? a.watch.id : 0;
    t.calls.length = 0;
    await t.send(t.cb(1, 'st:s1:w'));
    expect(toasts(t.calls)[0]).toContain('watch limit');
    expect(listWatches(t.ctx, 1)).toHaveLength(1);
    await t.send(t.cb(1, `wa:p:${id}`));
    expect(createWatch(t.ctx, 1, { kind: 'new_events' }).ok).toBe(true);
    t.calls.length = 0;
    await t.send(t.cb(1, `wa:r:${id}`));
    expect(toasts(t.calls)[0]).toContain('watch limit');
    expect(listWatches(t.ctx, 1).find((w) => w.id === id)!.paused).toBe(true);
  });

  test('stale watch callback answers gracefully', async () => {
    const t = makeBot(); seed(t);
    const r = createWatch(t.ctx, 1, { kind: 'new_events' });
    const id = r.ok ? r.watch.id : 0;
    await t.send(t.cb(1, `wa:d:${id}`));
    t.calls.length = 0;
    await t.send(t.cb(1, `wa:p:${id}`));
    expect(toasts(t.calls)).toEqual(['No longer available']);
    expect(last(t.calls).text).toContain('Riftbound Singapore');
    await t.send(t.cb(1, 'wa:r:999'));
    await t.send(t.cb(1, 'wa:d:abc'));
    expect(toasts(t.calls).every((x) => x === 'No longer available')).toBe(true);
  });
});

describe('settings', () => {
  test('reminder toggles map to both/day/2h/none', () => {
    expect(toggleReminder('both', 'day')).toBe('2h');
    expect(toggleReminder('2h', 'day')).toBe('both');
    expect(toggleReminder('both', '2h')).toBe('day');
    expect(toggleReminder('day', '2h')).toBe('both');
    expect(toggleReminder('day', 'day')).toBe('none');
    expect(toggleReminder('2h', '2h')).toBe('none');
    expect(toggleReminder('none', 'day')).toBe('day');
    expect(toggleReminder('none', '2h')).toBe('2h');
  });

  test('settings buttons persist changes', async () => {
    const t = makeBot();
    await t.send(t.cb(1, 'ss:rd'));
    expect(getSettings(t.ctx, 1).reminders).toBe('2h');
    await t.send(t.cb(1, 'ss:r2'));
    expect(getSettings(t.ctx, 1).reminders).toBe('none');
    await t.send(t.cb(1, 'ss:qt'));
    expect(getSettings(t.ctx, 1).quiet.enabled).toBe(true);
    await t.send(t.cb(1, 's:qs'));
    expect(buttons(last(t.calls).reply_markup).map((b) => b.text)).toEqual(expect.arrayContaining(['21:00', '01:00']));
    await t.send(t.cb(1, 'ss:qs:22'));
    await t.send(t.cb(1, 'ss:qe:07'));
    expect(getSettings(t.ctx, 1).quiet).toMatchObject({ enabled: true, start: '22:00', end: '07:00' });
    await t.send(t.cb(1, 'ss:area'));
    expect(getSettings(t.ctx, 1).defaultArea).toBe('SG_MY');
    await t.send(t.cb(1, 'ss:pause'));
    expect(getSettings(t.ctx, 1).alertsPaused).toBe(true);
    setUi(t.ctx.db, 1, { draft: { ...getUi(t.ctx.db, 1).draft, freeOnly: true } });
    await t.send(t.cb(1, 'ss:def'));
    expect(getSettings(t.ctx, 1).defaultFilters?.freeOnly).toBe(true);
    await t.send(t.cb(1, 'ss:qs:03'));
    expect(getSettings(t.ctx, 1).quiet.start).toBe('22:00'); // invalid hour rejected
    expect(renderSettings(getSettings(t.ctx, 1)).text).toContain('free');
  });
});

describe('router: stale prompt', () => {
  test('tapping a non-prompt route clears awaiting so the next text is not swallowed', async () => {
    const t = makeBot();
    const seen: string[] = [];
    t.router.fallbackText = async (_c, text) => { seen.push(text); };
    setUi(t.ctx.db, 1, { awaiting: 'text' });
    await t.send(t.cb(1, 'w')); // a route that never touches awaiting itself
    expect(getUi(t.ctx.db, 1).awaiting).toBeNull();
    await t.send(t.msg(1, 'what is on tonight?'));
    expect(seen).toEqual(['what is on tonight?']);
  });

  test('prompt-opening routes keep awaiting', async () => {
    const t = makeBot();
    await t.send(t.cb(1, 'fs:tx'));
    expect(getUi(t.ctx.db, 1).awaiting).toBe('text');
    await t.send(t.cb(1, 'fs:pp'));
    expect(getUi(t.ctx.db, 1).awaiting).toBe('player');
    await t.send(t.cb(1, 'sts:q'));
    expect(getUi(t.ctx.db, 1).awaiting).toBe('store');
  });
});

describe('showScreen edit failures', () => {
  const sends = (t: ReturnType<typeof makeBot>) => t.calls.filter((c) => c.method === 'sendMessage');

  test('"message is not modified" counts as success: no duplicate message', async () => {
    const t = makeBot();
    t.fail('editMessageText', 'Bad Request: message is not modified: specified new message content and reply markup are exactly the same');
    await t.send(t.cb(1, 'home'));
    expect(sends(t)).toHaveLength(0);
    expect(t.calls.some((c) => c.method === 'answerCallbackQuery' && c.payload.text === 'No longer available')).toBe(false);
  });

  test.each([
    'Bad Request: message to edit not found',
    "Bad Request: message can't be edited",
  ])('falls back to a new message when the message cannot be edited (%s)', async (description) => {
    const t = makeBot();
    t.fail('editMessageText', description);
    await t.send(t.cb(1, 'home'));
    expect(sends(t)).toHaveLength(1);
  });

  test('other edit errors are not papered over with a new message', async () => {
    const t = makeBot();
    t.fail('editMessageText', 'Too Many Requests: retry after 5', 429);
    await t.send(t.cb(1, 'w'));
    // The router reports the failure (stale → Home) instead of the screen silently re-sending itself.
    const sent = sends(t);
    expect(sent.every((c) => !/My watches/.test(c.payload.text))).toBe(true);
  });
});
