import { describe, expect, test } from 'vitest';
import { makeBot } from './helpers.js';
import { isAllowed } from '../../src/db/repos/users.js';
import { invite } from '../../src/services/users.js';
import { getUi, setUi } from '../../src/db/repos/uiState.js';

const sent = (calls: any[]) => calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText');

describe('access', () => {
  test('non-allowlisted user gets invite-only reply and nothing else', async () => {
    const t = makeBot();
    await t.send(t.msg(5, '/find'));
    await t.send(t.msg(5, 'hello there'));
    expect(sent(t.calls).map((c) => c.payload.text)).toEqual(['This bot is invite-only.', 'This bot is invite-only.']);
  });
  test('start with valid code allowlists the user and shows home', async () => {
    const t = makeBot();
    const code = invite(t.ctx);
    await t.send(t.msg(5, `/start ${code}`));
    expect(isAllowed(t.ctx.db, 5)).toBe(true);
    const s = sent(t.calls);
    expect(s).toHaveLength(1);
    expect(JSON.stringify(s[0].payload.reply_markup)).toContain('Find events');
  });
  test('invalid or reused code is invite-only', async () => {
    const t = makeBot();
    const code = invite(t.ctx);
    await t.send(t.msg(5, `/start ${code}`));
    t.calls.length = 0;
    await t.send(t.msg(6, `/start ${code}`));
    await t.send(t.msg(7, '/start NOPE'));
    expect(sent(t.calls).map((c) => c.payload.text)).toEqual(['This bot is invite-only.', 'This bot is invite-only.']);
    expect(isAllowed(t.ctx.db, 6)).toBe(false);
  });
  test('group chat updates are ignored', async () => {
    const t = makeBot();
    await t.send(t.msg(1, '/start', 'group'));
    await t.send(t.msg(5, 'hi', 'supergroup'));
    expect(t.calls).toEqual([]);
  });
  test('allowlisted user: /start shows home, shortcuts open their screens, /help works', async () => {
    const t = makeBot();
    await t.send(t.msg(1, '/start')); // admin
    expect(sent(t.calls)[0].payload.text).toContain('Riftbound');
    t.calls.length = 0;
    await t.send(t.msg(1, '/myevents'));
    expect(sent(t.calls).map((c) => c.payload.text)[0]).toContain('My events');
    t.calls.length = 0;
    await t.send(t.msg(1, '/help'));
    expect(sent(t.calls)[0].payload.text).toContain('/find');
  });
  test('registered route overrides stub; unknown route is stale and shows home', async () => {
    const t = makeBot();
    let got: string[] = [];
    t.router.register('f', async (_c, a) => { got = a; });
    await t.send(t.cb(1, 'f:x:y'));
    expect(got).toEqual(['x', 'y']);
    t.calls.length = 0;
    await t.send(t.cb(1, 'zzz:1'));
    expect(t.calls.some((c) => c.method === 'answerCallbackQuery' && c.payload.text === 'No longer available')).toBe(true);
    expect(t.calls.some((c) => c.method === 'editMessageText')).toBe(true);
  });
  test('edit failure on a deleted message falls back to a new message', async () => {
    const t = makeBot();
    t.bot.api.config.use(async (prev, method, payload) => {
      if (method === 'editMessageText') return { ok: false, error_code: 400, description: 'Bad Request: message to edit not found' } as any;
      return prev(method, payload);
    });
    await t.send(t.cb(1, 'home'));
    expect(t.calls.some((c) => c.method === 'sendMessage')).toBe(true);
  });
  test('text routes by awaiting, else fallback', async () => {
    const t = makeBot();
    const seen: string[] = [];
    t.router.registerTextHandler('player', async (_c, text) => { seen.push(text); });
    setUi(t.ctx.db, 1, { awaiting: 'player' });
    await t.send(t.msg(1, 'Bob'));
    expect(seen).toEqual(['Bob']);
    expect(getUi(t.ctx.db, 1).awaiting).toBeNull();
    t.router.fallbackText = async (c, text) => { seen.push(`fb:${text}`); };
    await t.send(t.msg(1, 'later'));
    expect(seen).toEqual(['Bob', 'fb:later']);
  });
});
