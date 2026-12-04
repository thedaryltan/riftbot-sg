import { describe, expect, test } from 'vitest';
import { makeBot } from './helpers.js';
import { addUser } from '../../src/db/repos/users.js';
import { kvGet, kvSet } from '../../src/db/repos/kv.js';
import { isAllowed } from '../../src/db/repos/users.js';
import { renderAdminUsers } from '../../src/bot/screens/admin.js';

const last = (calls: any[]) => calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').at(-1)!.payload;
const H = 'a'.repeat(64);

describe('admin', () => {
  test('non-admin cannot open admin', async () => {
    const t = makeBot();
    addUser(t.ctx.db, 5, 'Bob');
    await t.send(t.msg(5, '/admin'));
    await t.send(t.cb(5, 'adm:users'));
    await t.send(t.msg(5, `/sethash CompeteTournamentSearch ${H}`));
    expect(t.calls.map((c) => c.payload.text ?? '').join('|')).not.toContain('Admin');
    expect(kvGet(t.ctx.db, 'hash:CompeteTournamentSearch')).toBeNull();
  });
  test('admin invite shows deep link that redeems', async () => {
    const t = makeBot();
    await t.send(t.msg(1, '/admin'));
    expect(last(t.calls).text).toContain('Admin');
    await t.send(t.cb(1, 'adm:inv'));
    const m = /https:\/\/t\.me\/riftbot\?start=([A-Z2-7]{10})/.exec(last(t.calls).text);
    expect(m).toBeTruthy();
    await t.send(t.msg(8, `/start ${m![1]}`));
    expect(isAllowed(t.ctx.db, 8)).toBe(true);
  });
  test('users list and delete with confirm', async () => {
    const t = makeBot();
    addUser(t.ctx.db, 5, 'Bob');
    await t.send(t.cb(1, 'adm:users'));
    expect(last(t.calls).text).toContain('Bob');
    await t.send(t.cb(1, 'adm:del:5'));
    expect(isAllowed(t.ctx.db, 5)).toBe(true);
    await t.send(t.cb(1, 'adm:delok:5'));
    expect(isAllowed(t.ctx.db, 5)).toBe(false);
    await t.send(t.cb(1, 'adm:del:5')); // stale
    expect(t.calls.some((c) => c.method === 'answerCallbackQuery' && c.payload.text === 'No longer available')).toBe(true);
  });
  test('user delete buttons stay within 64 bytes', () => {
    const s = renderAdminUsers([{ tgId: 9007199254740991, name: 'x'.repeat(200), addedAt: '' }]);
    for (const row of (s.keyboard as any).inline_keyboard) for (const b of row) expect(Buffer.byteLength(b.callback_data)).toBeLessThanOrEqual(64);
  });
  test('long emoji user names are clipped without splitting an emoji', () => {
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    for (const name of ['🎉'.repeat(30), `x${'🎉'.repeat(30)}`]) {
      const s = renderAdminUsers([{ tgId: 5, name, addedAt: '' }]);
      for (const row of (s.keyboard as any).inline_keyboard) for (const b of row) expect(b.text).not.toMatch(lone);
    }
  });
  test('status shows sweep, count, hashes and 24h errors', async () => {
    const t = makeBot();
    const now = t.ctx.now();
    kvSet(t.ctx.db, 'sweep:lastStatus', JSON.stringify({ at: now, ok: true, pages: 3, events: 42 }));
    kvSet(t.ctx.db, 'sweep:lastSuccessAt', now);
    kvSet(t.ctx.db, 'hash:CompeteTournamentSearch', H);
    kvSet(t.ctx.db, 'riot:errors', JSON.stringify([now, '2020-01-01T00:00:00.000Z']));
    await t.send(t.cb(1, 'adm:status'));
    const text = last(t.calls).text;
    expect(text).toContain('ok at');
    expect(text).toContain('3 pages');
    expect(text).toContain(H);
    expect(text).toContain('Riot errors (24 h): 1');
    expect(text).toContain('Upcoming events: 0');
  });
  test('/sethash validates and stores', async () => {
    const t = makeBot();
    await t.send(t.msg(1, '/sethash Bogus abc'));
    expect(last(t.calls).text).toContain('Usage');
    await t.send(t.msg(1, `/sethash GetCompeteTournamentForRiftboundPlayer ${H}`));
    expect(kvGet(t.ctx.db, 'hash:GetCompeteTournamentForRiftboundPlayer')).toBe(H);
  });
});
