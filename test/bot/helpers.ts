import { makeCtx } from '../jobs/helpers.js';
import { createBot, type BotDeps } from '../../src/bot/bot.js';

export interface Call { method: string; payload: any }

export function makeBot(deps: BotDeps = {}) {
  const { ctx, setNow } = makeCtx();
  const { bot, router } = createBot(ctx, deps);
  bot.botInfo = {
    id: 99, is_bot: true, first_name: 'Rift', username: 'riftbot', can_join_groups: true,
    can_read_all_group_messages: false, supports_inline_queries: false,
    can_connect_to_business: false, has_main_web_app: false, has_topics_enabled: false,
    allows_users_to_create_topics: false,
  } as any;
  const calls: Call[] = [];
  /** One-shot API failures: the next call to `method` returns this Telegram error. */
  const failures = new Map<string, { error_code: number; description: string }>();
  const fail = (method: string, description: string, error_code = 400) => { failures.set(method, { error_code, description }); };
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload });
    const f = failures.get(method);
    if (f) { failures.delete(method); return { ok: false, ...f } as any; }
    return { ok: true, result: method === 'editMessageText' || method === 'sendMessage' ? { message_id: 1, date: 0, chat: { id: 1, type: 'private' } } : true } as any;
  });
  let uid = 1000;
  const msg = (from: number, text: string, chatType = 'private') => ({
    update_id: ++uid,
    message: {
      message_id: uid, date: 0, chat: { id: from, type: chatType }, from: { id: from, is_bot: false, first_name: 'U' }, text,
      ...(text.startsWith('/') ? { entities: [{ type: 'bot_command', offset: 0, length: text.split(' ')[0]!.length }] } : {}),
    },
  });
  const cb = (from: number, data: string) => ({
    update_id: ++uid,
    callback_query: {
      id: String(uid), chat_instance: 'x', from: { id: from, is_bot: false, first_name: 'U' }, data,
      message: { message_id: 5, date: 0, chat: { id: from, type: 'private' } },
    },
  });
  const send = (u: any) => bot.handleUpdate(u);
  return { ctx, bot, router, calls, msg, cb, send, setNow, fail };
}
