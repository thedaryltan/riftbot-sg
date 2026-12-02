import { describe, test, expect, vi } from 'vitest';
import { makeBot } from './helpers.js';
import { addUser } from '../../src/db/repos/users.js';
import { startPolling } from '../../src/bot/polling.js';

vi.mock('../../src/log.js', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const until = async (cond: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
};

describe('polling', () => {
  test("one chat's slow update does not block other chats; each chat stays in order", async () => {
    const t = makeBot();
    addUser(t.ctx.db, 2, 'u2');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    t.router.fallbackText = async (c, text) => {
      if (text === 'slow') await gate;
      await c.reply(`echo ${text}`);
    };
    const batch = [t.msg(1, 'slow'), t.msg(2, 'fast'), t.msg(1, 'second')];
    const getUpdates: any[] = [];
    t.bot.api.config.use(async (prev, method, payload, signal) => {
      if (method !== 'getUpdates') return prev(method, payload, signal);
      getUpdates.push(payload);
      if (getUpdates.length === 1) return { ok: true, result: batch } as any;
      await new Promise((r) => setTimeout(r, 20));
      return { ok: true, result: [] } as any;
    });
    const replies = () => t.calls.filter((c) => c.method === 'sendMessage').map((c) => `${c.payload.chat_id}:${c.payload.text}`);

    const handle = startPolling(t.bot);
    try {
      await until(() => replies().includes('2:echo fast'));
      expect(replies()).toEqual(['2:echo fast']); // chat 1's second message waits behind its slow first one
      release();
      await until(() => replies().length === 3);
      expect(replies()).toEqual(['2:echo fast', '1:echo slow', '1:echo second']);
      expect(getUpdates[0].allowed_updates).toEqual(['message', 'callback_query']);
    } finally {
      release();
      await handle.stop();
    }
  });
});
