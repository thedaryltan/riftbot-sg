import { describe, expect, test, vi } from 'vitest';
import { makeBot } from './helpers.js';
import { mkEvent, NOW } from '../jobs/helpers.js';
import * as eventsRepo from '../../src/db/repos/events.js';
import { kvGet } from '../../src/db/repos/kv.js';
import { isRegistered } from '../../src/db/repos/registrations.js';
import { listWatches } from '../../src/services/watches.js';
import { listFavourites } from '../../src/services/favourites.js';
import { renderEventDetail } from '../../src/bot/screens/event.js';
import { renderPlayers, renderPlayerEvents } from '../../src/bot/screens/players.js';
import type { EventDetail, Registrant, RiftEvent } from '../../src/domain/types.js';

vi.mock('../../src/log.js', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const screens = (calls: any[]) => calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText');
const last = (calls: any[]) => screens(calls).at(-1)!.payload;
const buttons = (kb: any): { text: string; callback_data?: string; url?: string }[] => kb.inline_keyboard.flat();
const labels = (kb: any) => buttons(kb).map((b) => b.text);

const ev = mkEvent('117670305495672479', { name: 'Nexus <Night> & Co', address: '1 Main St, Singapore', regPolicy: 'OPEN' });
const opts = { isRegistered: false, hasSpotWatch: false, hasRegWatch: false, asOf: NOW };
function detail(over: Partial<EventDetail> = {}): EventDetail {
  return {
    eventId: ev.id, description: 'Bring a deck', regPolicy: 'OPEN', countryCode: 'SG', registrationStartAt: null,
    registrationEndAt: null, matchFormat: 'BO1', structure: 'SWISS', roundCount: 3, deckSubmissionPolicy: 'NOT_ALLOWED',
    status: 'UNSTARTED', endsAt: null, registered: 3, waitlisted: 0, capacity: 16, waitlistCapacity: 4, registrants: [], ...over,
  };
}
const reg = (id: string, name: string, status: Registrant['status'] = 'REGISTERED', pos: number | null = null, tag: string | null = 'SG'): Registrant =>
  ({ playerId: id, displayName: name, tagLine: tag, status, waitlistPosition: pos });

describe('event detail', () => {
  test('renderEventDetail truncates to 4096', () => {
    const s = renderEventDetail(ev, detail({ description: 'x'.repeat(9000) }), opts);
    expect(s.text.length).toBeLessThanOrEqual(4096);
    expect(s.text).toContain('xxxx');
    const amp = renderEventDetail(ev, detail({ description: '&'.repeat(9000) }), opts);
    expect(amp.text.length).toBeLessThanOrEqual(4096);
    expect(amp.text).toMatch(/&amp;…$/); // no half entity at the cut
  });

  test('renderEventDetail never cuts a long description inside an emoji', () => {
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    for (let pad = 0; pad < 4; pad++) {
      const s = renderEventDetail(ev, detail({ description: 'x'.repeat(pad) + '🎉'.repeat(4000) }), opts);
      expect(s.text.length).toBeLessThanOrEqual(4096);
      expect(s.text).not.toMatch(lone);
    }
  });

  test('detail escapes HTML and shows §6.4 fields', () => {
    const s = renderEventDetail(ev, detail({ description: '<script>' }), opts);
    expect(s.parseMode).toBe('HTML');
    expect(s.text).toContain('Nexus &lt;Night&gt; &amp; Co');
    expect(s.text).toContain('&lt;script&gt;');
    for (const part of ['Nexus Night', 'Constructed', '1v1', 'BO1', 'Swiss', '3 rounds', 'Fri 4 Dec 8:00am', 'Store One', '1 Main St, Singapore', '3/16', 'waitlist 0/4', '🟢 open', 'Deck list: Not allowed']) {
      expect(s.text).toContain(part);
    }
  });

  test('detail shows spot button only when full, reg button only when CLOSED, both when closed+full', () => {
    const has = (e: RiftEvent, d: EventDetail | null) => {
      const l = labels(renderEventDetail(e, d, opts).keyboard);
      return { spot: l.includes('🔔 Alert me if a spot opens'), reg: l.includes('🔔 Alert me when registration opens') };
    };
    expect(has(ev, detail())).toEqual({ spot: false, reg: false });
    expect(has({ ...ev, registered: 16 }, detail({ registered: 16 }))).toEqual({ spot: true, reg: false });
    expect(has({ ...ev, regPolicy: 'CLOSED' }, detail({ regPolicy: 'CLOSED' }))).toEqual({ spot: false, reg: true });
    expect(has({ ...ev, regPolicy: 'CLOSED', registered: 16 }, detail({ regPolicy: 'CLOSED', registered: 16 }))).toEqual({ spot: true, reg: true });
    const closed = renderEventDetail({ ...ev, regPolicy: 'CLOSED' }, detail({ regPolicy: 'CLOSED' }), opts).text;
    expect(closed).toContain('🔒 closed');
    expect(closed).toContain('check the description');
  });

  test('fee shows event currency (MYR 25.00) and Free for null fee', () => {
    expect(renderEventDetail({ ...ev, feeMinor: 2500, currency: 'MYR' }, null, opts).text).toContain('MYR 25.00');
    expect(renderEventDetail({ ...ev, feeMinor: null, currency: null, pricing: 'PAID' }, null, opts).text).toContain('Free');
    expect(renderEventDetail({ ...ev, feeMinor: 1500, pricing: 'FREE' }, null, opts).text).toContain('Free');
  });

  test('buttons: open callback, players count, registered toggle, map url, all ≤ 64 bytes', () => {
    const s = renderEventDetail({ ...ev, registered: 16, waitlisted: 2 }, detail({ registered: 16, waitlisted: 2 }), { ...opts, isRegistered: true, hasSpotWatch: true });
    const b = buttons(s.keyboard);
    expect(b.find((x) => x.text === '🌐 Open on playriftbound ↗')!.callback_data).toBe(`e:open:${ev.id}`);
    expect(b.find((x) => x.text.startsWith('👥'))).toMatchObject({ text: '👥 Players (16 + 2 waitlisted)', callback_data: `ep:${ev.id}:0` });
    expect(b.some((x) => x.text === '✖ Unmark')).toBe(true);
    expect(b.some((x) => x.text === "✅ I'm registered")).toBe(false);
    expect(b.find((x) => x.text === '🔕 Stop spot alert')).toBeTruthy();
    expect(b.find((x) => x.text === '📍 Map')!.url).toBe('https://www.google.com/maps/search/?api=1&query=1%20Main%20St%2C%20Singapore');
    for (const x of b) if (x.callback_data) expect(Buffer.byteLength(x.callback_data)).toBeLessThanOrEqual(64);
    expect(labels(renderEventDetail({ ...ev, address: null, lat: null, lng: null }, null, opts).keyboard)).not.toContain('📍 Map');
  });

  test('unknown event id shows not available', async () => {
    const t = makeBot();
    for (const d of ['e:nope', 'e:open:nope', 'e:reg:nope', 'ep:nope:0', 'pl:nope', 'e:spot:nope', 'e']) {
      t.calls.length = 0;
      await t.send(t.cb(1, d));
      expect(t.calls.some((c) => c.method === 'answerCallbackQuery' && c.payload.text === 'No longer available')).toBe(true);
      expect(last(t.calls).text).toContain('Riftbound Singapore');
    }
  });

  test('tapping a result opens the detail; actions update it', async () => {
    const t = makeBot();
    eventsRepo.upsertEvents(t.ctx.db, [{ ...ev, registered: 16, regPolicy: 'CLOSED' }], NOW);
    await t.send(t.cb(1, `e:${ev.id}`));
    expect(last(t.calls).text).toContain('Nexus &lt;Night&gt;');
    expect(last(t.calls).parse_mode).toBe('HTML');
    await t.send(t.cb(1, `e:reg:${ev.id}`));
    expect(isRegistered(t.ctx.db, 1, ev.id)).toBe(true);
    expect(labels(last(t.calls).reply_markup)).toContain('✖ Unmark');
    await t.send(t.cb(1, `e:unreg:${ev.id}`));
    expect(isRegistered(t.ctx.db, 1, ev.id)).toBe(false);
    await t.send(t.cb(1, `e:spot:${ev.id}`));
    await t.send(t.cb(1, `e:rego:${ev.id}`));
    expect(listWatches(t.ctx, 1).map((w) => w.kind).sort()).toEqual(['reg_open', 'spot']);
    expect(labels(last(t.calls).reply_markup)).toContain('🔕 Stop spot alert');
    await t.send(t.cb(1, `e:spot:${ev.id}`)); // toggles off
    expect(listWatches(t.ctx, 1).map((w) => w.kind)).toEqual(['reg_open']);
    await t.send(t.cb(1, `e:fav:${ev.id}`));
    expect(listFavourites(t.ctx, 1)).toEqual(['s1']);
    await t.send(t.cb(1, `e:ws:${ev.id}`));
    expect(listWatches(t.ctx, 1).find((w) => w.kind === 'new_events')).toMatchObject({ name: 'Store One', filters: { storeIds: ['s1'] } });
  });

  test('open on playriftbound records the follow-up and replies with a URL button (R2)', async () => {
    const t = makeBot();
    eventsRepo.upsertEvents(t.ctx.db, [ev], NOW);
    await t.send(t.cb(1, `e:open:${ev.id}`));
    expect(kvGet(t.ctx.db, `followup:1:${ev.id}`)).toBe(NOW);
    const m = t.calls.filter((c) => c.method === 'sendMessage').at(-1)!.payload;
    expect(buttons(m.reply_markup)[0]).toEqual({ text: 'Open on playriftbound ↗', url: `https://playriftbound.com/en-US/events/${ev.id}` });
  });
});

describe('players', () => {
  test('players list orders registered A–Z then waitlist by position', () => {
    const regs = [
      reg('w2', 'Zed', 'WAITLISTED', 2), reg('r2', 'bob'), reg('w1', 'Amy', 'WAITLISTED', 1), reg('r1', 'Alice', 'REGISTERED', null, null), reg('r3', 'Carl'),
    ];
    const s = renderPlayers(regs, 0, ev.id);
    const b = buttons(s.keyboard).filter((x) => x.callback_data?.startsWith('pl:'));
    expect(b.map((x) => x.text)).toEqual(['Alice', 'bob#SG', 'Carl#SG', '#1 Amy#SG', '#2 Zed#SG']);
    expect(b.map((x) => x.callback_data)).toEqual(['pl:r1', 'pl:r2', 'pl:r3', 'pl:w1', 'pl:w2']);
  });

  test('36 players paginate 20 per page', () => {
    const regs = Array.from({ length: 36 }, (_, i) => reg(`p${i}`, `P${String(i).padStart(2, '0')}`));
    const p0 = renderPlayers(regs, 0, ev.id);
    const p1 = renderPlayers(regs, 1, ev.id);
    expect(buttons(p0.keyboard).filter((x) => x.callback_data?.startsWith('pl:'))).toHaveLength(20);
    expect(buttons(p1.keyboard).filter((x) => x.callback_data?.startsWith('pl:'))).toHaveLength(16);
    expect(buttons(p0.keyboard).find((x) => x.text === '▶')!.callback_data).toBe(`ep:${ev.id}:1`);
    expect(buttons(p1.keyboard).find((x) => x.text === '◀')!.callback_data).toBe(`ep:${ev.id}:0`);
  });

  test('player route shows upcoming events with status', async () => {
    const t = makeBot();
    eventsRepo.upsertEvents(t.ctx.db, [ev, mkEvent('two', { name: 'Second' })], NOW);
    eventsRepo.applyDetail(t.ctx.db, detail({ registrants: [reg('p1', 'Ruby<', 'REGISTERED')] }), NOW);
    eventsRepo.applyDetail(t.ctx.db, detail({ eventId: 'two', registrants: [reg('p1', 'Ruby<', 'WAITLISTED', 3)] }), NOW);
    await t.send(t.cb(1, `ep:${ev.id}:0`));
    expect(buttons(last(t.calls).reply_markup).some((b) => b.callback_data === 'pl:p1')).toBe(true);
    await t.send(t.cb(1, 'pl:p1'));
    const p = last(t.calls);
    expect(p.text).toContain('Ruby&lt;#SG');
    const evs = buttons(p.reply_markup).filter((b) => b.callback_data?.startsWith('e:'));
    expect(evs.map((b) => b.callback_data)).toEqual([`e:${ev.id}`, 'e:two']);
    expect(evs.map((b) => b.text)).toEqual(['1', '2']);
    expect(p.text).toContain('✅ registered');
    expect(p.text).toContain('⏳ waitlisted #3');
    expect(p.text).toContain('2. ');
    expect(renderPlayerEvents({ playerId: 'x', displayName: 'X', tagLine: null }, []).text).toContain('No upcoming events');
  });
});
