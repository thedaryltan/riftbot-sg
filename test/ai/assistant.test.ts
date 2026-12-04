import { describe, test, expect, beforeEach, vi } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { makeCtx, NOW } from '../jobs/helpers.js';
import { makeBot } from '../bot/helpers.js';
import * as eventsRepo from '../../src/db/repos/events.js';
import * as storesRepo from '../../src/db/repos/stores.js';
import * as userRepo from '../../src/db/repos/users.js';
import * as favRepo from '../../src/db/repos/favourites.js';
import { listWatches } from '../../src/services/watches.js';
import {
  runAssistant, createAssistantState, AI_DOWN, AI_REFUSAL, limitCopy,
  type AssistantDeps, type RunnerParams, type AssistantState,
} from '../../src/ai/assistant.js';
import type { Ctx } from '../../src/services/events.js';
import type { RiftEvent } from '../../src/domain/types.js';

vi.mock('../../src/log.js', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

type Msg = Anthropic.Beta.Messages.BetaMessage;
const hrs = (h: number) => new Date(Date.parse(NOW) + h * 3600_000).toISOString();
function mkEvent(id: string, over: Partial<RiftEvent> = {}): RiftEvent {
  return {
    id, regionId: 'sg', storeId: 's1', storeName: 'Store One', name: `Event ${id}`, startsAt: hrs(48),
    type: 'NEXUS_NIGHT', format: 'CONSTRUCTED', playerFormat: 'ONE_V_ONE', capacity: 16, waitlistCapacity: 4,
    registered: 3, waitlisted: 0, feeMinor: 1000, currency: 'SGD', pricing: 'PAID', address: null, city: 'Singapore',
    lat: 1.3, lng: 103.8, country: 'SG', regPolicy: null, detailFetchedAt: null, ...over,
  };
}
function message(text: string, stop: Msg['stop_reason'] = 'end_turn'): Msg {
  return {
    id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: stop,
    content: text ? [{ type: 'text', text, citations: null }] : [],
  } as unknown as Msg;
}
/** A fake runner: optionally calls tools (parsed like the SDK does), then returns `final`. */
function fakeRunner(final: Msg | Error, toolCalls: { name: string; input: unknown }[] = []) {
  const calls: RunnerParams[] = [];
  const createRunner = vi.fn(async (params: RunnerParams) => {
    calls.push(params);
    for (const tc of toolCalls) {
      const t = params.tools.find((x: any) => x.name === tc.name) as any;
      await t.run(t.parse(tc.input));
    }
    if (final instanceof Error) throw final;
    return final;
  });
  return { createRunner, calls };
}

const U = 7;
const ADMIN = 1;
let ctx: Ctx;
let setNow: (iso: string) => void;
let state: AssistantState;

beforeEach(() => {
  ({ ctx, setNow } = makeCtx());
  ctx.config.anthropicApiKey = 'test-key';
  state = createAssistantState();
  storesRepo.upsertStores(ctx.db, [{ id: 's1', regionId: 'sg', name: 'Store One', address: null, city: null, lat: null, lng: null }]);
  eventsRepo.upsertEvents(ctx.db, [mkEvent('e1'), mkEvent('e2', { startsAt: hrs(50) })], NOW);
});

const deps = (r: ReturnType<typeof fakeRunner>, extra: Partial<AssistantDeps> = {}): AssistantDeps =>
  ({ createRunner: r.createRunner, state, ...extra });

describe('runAssistant', () => {
  test('sends the documented request shape for Haiku (no fallbacks, no sampling params)', async () => {
    const r = fakeRunner(message('Hi!'));
    favRepo.add(ctx.db, U, 's1');
    const res = await runAssistant(ctx, U, 'hello', deps(r));
    expect(res).toMatchObject({ status: 'ok', reply: 'Hi!', pending: [], eventIds: [] });
    const p = r.calls[0]!;
    expect(p).toMatchObject({ model: 'claude-haiku-5-5', max_tokens: 2048, output_config: { effort: 'low' } });
    expect(p).not.toHaveProperty('fallbacks');
    expect(p).not.toHaveProperty('betas');
    for (const k of ['temperature', 'top_p', 'top_k', 'tool_choice', 'thinking']) expect(p).not.toHaveProperty(k);
    expect(p.messages.at(-1)).toEqual({ role: 'user', content: 'hello' });
    const system = String(p.system);
    expect(system).toContain('Wednesday 2 December 2026, 08:00');
    expect(system).toContain('Store One (s1)');
    expect(system).toMatch(/independent/);
    expect(system).toMatch(/confirm/i);
  });

  test('non-Haiku models get the server-side refusal fallback', async () => {
    ctx.config.aiModel = 'claude-opus-5-5';
    const r = fakeRunner(message('ok'));
    await runAssistant(ctx, U, 'hello', deps(r));
    expect(r.calls[0]).toMatchObject({ model: 'claude-opus-5-5', betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
  });

  test('missing API key returns unavailable copy', async () => {
    ctx.config.anthropicApiKey = undefined;
    const r = fakeRunner(message('x'));
    const res = await runAssistant(ctx, U, 'hello', deps(r));
    expect(res).toMatchObject({ status: 'down', reply: AI_DOWN, pending: [], eventIds: [] });
    expect(AI_DOWN).toBe('The assistant is unavailable right now — use the menu');
    expect(r.createRunner).not.toHaveBeenCalled();
  });

  test('refusal stop_reason returns refusal copy', async () => {
    const r = fakeRunner(message('partial text', 'refusal'), [{ name: 'add_favourite', input: { storeId: 's1' } }]);
    const res = await runAssistant(ctx, U, 'something bad', deps(r));
    expect(res).toEqual({ status: 'refusal', reply: AI_REFUSAL, pending: [], eventIds: [] });
    expect(AI_REFUSAL).toBe("I can't help with that — try the menu");
  });

  test('daily limit: 21st message returns limit copy without API call; admin exempt', async () => {
    const r = fakeRunner(message('ok'));
    for (let i = 0; i < 20; i++) expect((await runAssistant(ctx, U, `q${i}`, deps(r))).status).toBe('ok');
    expect(r.createRunner).toHaveBeenCalledTimes(20);
    const res = await runAssistant(ctx, U, 'q21', deps(r));
    expect(res).toMatchObject({ status: 'limit', reply: "You've used today's 20 assistant messages — the buttons still work 🙂" });
    expect(r.createRunner).toHaveBeenCalledTimes(20);
    expect(limitCopy(5)).toBe("You've used today's 5 assistant messages — the buttons still work 🙂");

    for (let i = 0; i < 25; i++) expect((await runAssistant(ctx, ADMIN, `a${i}`, deps(r))).status).toBe('ok');
  });

  test('ai usage resets at SGT midnight', async () => {
    const r = fakeRunner(message('ok'));
    setNow('2026-12-04T15:59:00.000Z'); // 23:59 SGT on 4 Dec
    for (let i = 0; i < 20; i++) await runAssistant(ctx, U, `q${i}`, deps(r));
    expect((await runAssistant(ctx, U, 'late', deps(r))).status).toBe('limit');
    setNow('2026-12-04T16:01:00.000Z'); // 00:01 SGT on 5 Dec, still 4 Dec in UTC
    expect((await runAssistant(ctx, U, 'new day', deps(r))).status).toBe('ok');
  });

  test('API errors map to AI-down copy and alert the admin after 3 consecutive failures', async () => {
    const admin = vi.fn(async () => {});
    const adminRecovered = vi.fn(async () => {});
    const sink = { admin, adminRecovered };
    const err = new Anthropic.InternalServerError(500, undefined, 'boom', new Headers());
    const bad = fakeRunner(err);
    for (let i = 0; i < 2; i++) expect(await runAssistant(ctx, U, 'x', deps(bad, { sink }))).toMatchObject({ status: 'down', reply: AI_DOWN });
    expect(admin).not.toHaveBeenCalled();
    const auth = fakeRunner(new Anthropic.AuthenticationError(401, undefined, 'bad key', new Headers()));
    expect((await runAssistant(ctx, U, 'x', deps(auth, { sink }))).reply).toBe(AI_DOWN);
    expect(admin).toHaveBeenCalledTimes(1);
    expect(admin.mock.calls[0]![0]).toBe('anthropic');
    const good = fakeRunner(message('back'));
    expect((await runAssistant(ctx, U, 'x', deps(good, { sink }))).reply).toBe('back');
    expect(adminRecovered).toHaveBeenCalledWith('anthropic');
  });

  test('a connection error also maps to AI-down', async () => {
    const r = fakeRunner(new Anthropic.APIConnectionError({ message: 'offline' }));
    expect((await runAssistant(ctx, U, 'x', deps(r))).reply).toBe(AI_DOWN);
  });

  test('returns pending actions and up to 5 shown event ids', async () => {
    eventsRepo.upsertEvents(ctx.db, Array.from({ length: 8 }, (_, i) => mkEvent(`x${i}`, { startsAt: hrs(60 + i) })), NOW);
    const r = fakeRunner(message('Here you go.'), [
      { name: 'search_events', input: { filters: {} } },
      { name: 'add_favourite', input: { storeId: 's1' } },
    ]);
    const res = await runAssistant(ctx, U, 'find events and fav store one', deps(r));
    expect(res.eventIds).toEqual(['e1', 'e2', 'x0', 'x1', 'x2']);
    expect(res.pending).toHaveLength(1);
    expect(res.pending[0]).toMatchObject({ kind: 'add_favourite' });
    expect(favRepo.list(ctx.db, U)).toEqual([]);
  });

  test('history keeps the last 10 turns and resets after 30 min idle', async () => {
    const r = fakeRunner(message('reply'));
    for (let i = 0; i < 12; i++) await runAssistant(ctx, U, `q${i}`, deps(r));
    const last = r.calls.at(-1)!.messages;
    expect(last).toHaveLength(21); // 10 earlier turns + the new user message
    expect(last[0]).toEqual({ role: 'user', content: 'q1' });
    setNow(new Date(Date.parse(NOW) + 31 * 60_000).toISOString());
    await runAssistant(ctx, U, 'fresh', deps(r));
    expect(r.calls.at(-1)!.messages).toEqual([{ role: 'user', content: 'fresh' }]);
  });
});

describe('bot wiring', () => {
  function setup(final: Msg, toolCalls: { name: string; input: unknown }[] = []) {
    const r = fakeRunner(final, toolCalls);
    const b = makeBot({ assistant: { createRunner: r.createRunner, state: createAssistantState() } });
    b.ctx.config.anthropicApiKey = 'k';
    userRepo.addUser(b.ctx.db, U, 'u7');
    storesRepo.upsertStores(b.ctx.db, [{ id: 's1', regionId: 'sg', name: 'Store One', address: null, city: null, lat: null, lng: null }]);
    eventsRepo.upsertEvents(b.ctx.db, [mkEvent('e1')], NOW);
    return { ...b, r };
  }
  const sent = (calls: { method: string; payload: any }[]) => calls.filter((c) => c.method === 'sendMessage');

  test('free text goes to the assistant: typing, reply with event buttons, confirm cards', async () => {
    const b = setup(message('Found one.'), [
      { name: 'search_events', input: { filters: {} } },
      { name: 'create_watch', input: { kind: 'new_events', filters: { types: ['NEXUS_NIGHT'] } } },
    ]);
    await b.send(b.msg(U, 'any nexus nights?'));
    expect(b.calls.some((c) => c.method === 'sendChatAction' && c.payload.action === 'typing')).toBe(true);
    const msgs = sent(b.calls);
    expect(msgs[0]!.payload.text).toMatch(/^Found one\.\n\n1\. Fri 4 Dec 8:00am · /);
    expect(msgs[0]!.payload.reply_markup.inline_keyboard[0][0].text).toBe('1');
    expect(msgs[0]!.payload.reply_markup.inline_keyboard[0][0].callback_data).toBe('e:e1');
    expect(msgs[1]!.payload.text).toContain('new events');
    const [ok, no] = msgs[1]!.payload.reply_markup.inline_keyboard[0];
    expect(ok.text).toBe('✅ Confirm');
    expect(no.text).toBe('✖ Cancel');
    expect(ok.callback_data).toMatch(/^ai:ok:/);
    expect(listWatches(b.ctx, U)).toEqual([]);

    await b.send(b.cb(U, ok.callback_data));
    expect(listWatches(b.ctx, U)).toHaveLength(1);
    // tapping again: the action was used up
    b.calls.length = 0;
    await b.send(b.cb(U, ok.callback_data));
    expect(b.calls.some((c) => c.method === 'answerCallbackQuery' && c.payload.text === 'No longer available')).toBe(true);
    expect(listWatches(b.ctx, U)).toHaveLength(1);
  });

  test('cancel drops the pending action', async () => {
    const b = setup(message('Sure.'), [{ name: 'add_favourite', input: { storeId: 's1' } }]);
    await b.send(b.msg(U, 'fav store one'));
    const no = sent(b.calls)[1]!.payload.reply_markup.inline_keyboard[0][1];
    await b.send(b.cb(U, no.callback_data));
    expect(favRepo.list(b.ctx.db, U)).toEqual([]);
    expect(b.calls.some((c) => c.method === 'editMessageText' && /Cancelled/.test(c.payload.text))).toBe(true);
  });

  test('expired pending action shows not available', async () => {
    const b = setup(message('Sure.'), [{ name: 'add_favourite', input: { storeId: 's1' } }]);
    await b.send(b.msg(U, 'fav store one'));
    const ok = sent(b.calls)[1]!.payload.reply_markup.inline_keyboard[0][0];
    b.setNow(new Date(Date.parse(NOW) + 16 * 60_000).toISOString());
    b.calls.length = 0;
    await b.send(b.cb(U, ok.callback_data));
    expect(b.calls.some((c) => c.method === 'answerCallbackQuery' && c.payload.text === 'No longer available')).toBe(true);
    expect(favRepo.list(b.ctx.db, U)).toEqual([]);
  });

  test('another user cannot confirm a pending action', async () => {
    const b = setup(message('Sure.'), [{ name: 'add_favourite', input: { storeId: 's1' } }]);
    userRepo.addUser(b.ctx.db, 8, 'u8');
    await b.send(b.msg(U, 'fav store one'));
    const ok = sent(b.calls)[1]!.payload.reply_markup.inline_keyboard[0][0];
    await b.send(b.cb(8, ok.callback_data));
    expect(favRepo.list(b.ctx.db, U)).toEqual([]);
    expect(favRepo.list(b.ctx.db, 8)).toEqual([]);
  });

  test('missing API key: AI-down copy and Home, no runner call', async () => {
    const b = setup(message('x'));
    b.ctx.config.anthropicApiKey = undefined;
    await b.send(b.msg(U, 'hello'));
    expect(b.r.createRunner).not.toHaveBeenCalled();
    const msgs = sent(b.calls);
    expect(msgs[0]!.payload.text).toBe(AI_DOWN);
    expect(msgs[1]!.payload.text).toContain('Riftbound Singapore');
  });
});
