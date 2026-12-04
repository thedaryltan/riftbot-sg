import { Bot } from 'grammy';
import { log } from '../log.js';
import type { Ctx } from '../services/events.js';
import * as users from '../services/users.js';
import { isAllowed } from '../db/repos/users.js';
import { kvGet, kvSet } from '../db/repos/kv.js';
import { listUpcoming } from '../db/repos/events.js';
import { OPS, DEFAULT_HASHES } from '../riot/hashes.js';
import { REGION_ID } from '../services/events.js';
import { encodeCb } from './callbacks.js';
import { createRouter, type Router } from './router.js';
import { perChat } from './polling.js';
import { answerCb, showScreen, type BotContext } from './ui.js';
import { setUi } from '../db/repos/uiState.js';
import { registerFindScreens } from './screens/find.js';
import { registerResultsScreens } from './screens/results.js';
import { registerEventScreens } from './screens/event.js';
import { registerPlayerScreens } from './screens/players.js';
import { registerStoreScreens } from './screens/stores.js';
import { registerMyEventScreens } from './screens/myEvents.js';
import { registerWatchScreens } from './screens/watches.js';
import { registerSettingsScreens } from './screens/settings.js';
import { registerAlertScreens } from './screens/alerts.js';
import { registerAssistant } from './screens/ai.js';
import { registerCalendarScreens } from './screens/calendar.js';
import { registerJudgeScreens, type JudgeScreenDeps } from './screens/judge.js';
import type { AssistantDeps } from '../ai/assistant.js';
import { renderHome, renderHelp } from './screens/home.js';
import {
  renderAdmin, renderAdminInvite, renderAdminUsers, renderAdminConfirmDelete, renderAdminStatus, type AdminStatus,
  renderAdminUser, renderLimitAmount, renderLimitDuration, LIMIT_PRESETS, LIMIT_DAYS, type UserLimitView,
} from './screens/admin.js';
import * as aiUsage from '../db/repos/aiUsage.js';
import { sgtDayKey } from '../time.js';
import { judgeDayKey } from '../ai/judge.js';
import {
  LIMIT_KINDS, clearOverride, defaultLimit, getOverride, liveOverrideUsers, setOverride, type LimitKind,
} from '../services/limits.js';

export const INVITE_ONLY = 'This bot is invite-only.';

export interface BotDeps {
  /** Assistant wiring: the notifier as `sink` (admin alerts), or a fake runner in tests. */
  assistant?: AssistantDeps;
  /** Ask a Judge wiring: the notifier as `sink`, or a fake runner and file download in tests. */
  judge?: JudgeScreenDeps;
}

const SHORTCUTS: Record<string, string> = {
  find: 'f', calendar: 'cal', myevents: 'me', stores: 'sts', watches: 'w', settings: 's',
};

export function adminStatus(ctx: Ctx): AdminStatus {
  let lastSweep: AdminStatus['lastSweep'] = null;
  try { const v = kvGet(ctx.db, 'sweep:lastStatus'); if (v) lastSweep = JSON.parse(v); } catch { /* corrupt */ }
  let errors = 0;
  try {
    const list = JSON.parse(kvGet(ctx.db, 'riot:errors') ?? '[]');
    const cut = Date.parse(ctx.now()) - 24 * 3600_000;
    if (Array.isArray(list)) errors = list.filter((t) => typeof t === 'string' && Date.parse(t) >= cut).length;
  } catch { /* corrupt */ }
  const hashes: Record<string, string> = {};
  for (const op of OPS) hashes[op] = kvGet(ctx.db, `hash:${op}`) ?? `${DEFAULT_HASHES[op]} (default)`;
  return {
    lastSweep,
    lastSuccessAt: kvGet(ctx.db, 'sweep:lastSuccessAt'),
    eventCount: listUpcoming(ctx.db, REGION_ID, ctx.now()).length,
    hashes,
    riotErrors24h: errors,
  };
}

function limitView(ctx: Ctx, uid: number, kind: LimitKind): UserLimitView {
  const day = kind === 'ai' ? sgtDayKey(ctx.now()) : judgeDayKey(ctx.now());
  return { kind, usedToday: aiUsage.get(ctx.db, uid, day), defaultLimit: defaultLimit(ctx, kind), override: getOverride(ctx, uid, kind) };
}

export function createBot(ctx: Ctx, deps: BotDeps = {}): { bot: Bot; router: Router } {
  const bot = new Bot(ctx.config.telegramToken);
  const router = createRouter(ctx.db);
  const isAdmin = (c: BotContext) => c.from?.id === ctx.config.adminTelegramId;

  // 0. per-chat ordering under the concurrent runner (src/bot/polling.ts)
  bot.use(perChat);

  // 1. private chats only
  bot.use(async (c, next) => {
    if (c.chat?.type !== 'private') return;
    await next();
  });

  // 2. /start <code> redemption
  bot.use(async (c, next) => {
    const text = c.message?.text;
    const uid = c.from?.id;
    if (!text || uid == null || !/^\/start(@\w+)?\s+\S+/.test(text)) return next();
    if (isAdmin(c) || isAllowed(ctx.db, uid)) return next();
    const code = text.split(/\s+/)[1]!;
    const name = [c.from?.first_name, c.from?.last_name].filter(Boolean).join(' ') || String(uid);
    if (users.redeem(ctx, code, uid, name)) {
      await showScreen(c, renderHome());
      return;
    }
    await next();
  });

  // 3. allowlist
  bot.use(async (c, next) => {
    const uid = c.from?.id;
    if (uid != null && (isAdmin(c) || isAllowed(ctx.db, uid))) return next();
    if (c.callbackQuery) await answerCb(c);
    await c.reply(INVITE_ONLY);
  });

  // 3b. any slash command abandons a pending text prompt (R15)
  bot.use(async (c, next) => {
    if (c.message?.text?.startsWith('/') && c.from) setUi(ctx.db, c.from.id, { awaiting: null });
    await next();
  });

  // 4. router
  router.register('home', async (c) => {
    if (c.from) setUi(ctx.db, c.from.id, { awaiting: null });
    await showScreen(c, renderHome());
  });
  registerFindScreens(router, ctx);
  registerResultsScreens(router, ctx);
  registerCalendarScreens(router, ctx);
  registerEventScreens(router, ctx);
  registerPlayerScreens(router, ctx);
  registerStoreScreens(router, ctx);
  registerMyEventScreens(router, ctx);
  registerWatchScreens(router, ctx);
  registerSettingsScreens(router, ctx);
  registerAlertScreens(router, ctx);
  registerAssistant(router, ctx, deps.assistant);
  const judge = registerJudgeScreens(router, ctx, deps.judge);

  const adminGuard = (h: (c: BotContext, args: string[]) => Promise<void>) => async (c: BotContext, args: string[]) => {
    if (!isAdmin(c)) return router.stale(c);
    await h(c, args);
  };
  router.register('adm', adminGuard(async (c, args) => {
    const [sub, id, kindArg, amountArg, daysArg] = args;
    const findUser = () => users.listUsers(ctx).find((x) => String(x.tgId) === id);
    const kind = (LIMIT_KINDS as readonly string[]).includes(kindArg ?? '') ? (kindArg as LimitKind) : null;
    const userScreen = (u: users.UserRow) => renderAdminUser(u, LIMIT_KINDS.map((k) => limitView(ctx, u.tgId, k)));
    switch (sub) {
      case undefined: return showScreen(c, renderAdmin());
      case 'inv': {
        const code = users.invite(ctx);
        return showScreen(c, renderAdminInvite(`https://t.me/${bot.botInfo.username}?start=${code}`));
      }
      case 'users': return showScreen(c, renderAdminUsers(users.listUsers(ctx), liveOverrideUsers(ctx)));
      case 'u': {
        const u = findUser();
        return u ? showScreen(c, userScreen(u)) : router.stale(c);
      }
      case 'lk': {
        const u = findUser();
        return u && kind ? showScreen(c, renderLimitAmount(u, limitView(ctx, u.tgId, kind))) : router.stale(c);
      }
      case 'lv': {
        const u = findUser();
        const amount = amountArg === 'u' ? null : Number(amountArg);
        if (!u || !kind || (amount != null && !(LIMIT_PRESETS as readonly number[]).includes(amount))) return router.stale(c);
        return showScreen(c, renderLimitDuration(u, kind, amount));
      }
      case 'ls': {
        const u = findUser();
        const amount = amountArg === 'u' ? null : Number(amountArg);
        const days = Number(daysArg);
        if (!u || !kind || (amount != null && !(LIMIT_PRESETS as readonly number[]).includes(amount))
          || !(LIMIT_DAYS as readonly number[]).includes(days)) return router.stale(c);
        setOverride(ctx, u.tgId, kind, amount, days);
        await answerCb(c, 'Limit set');
        return showScreen(c, userScreen(u));
      }
      case 'lc': {
        const u = findUser();
        if (!u || !kind) return router.stale(c);
        clearOverride(ctx, u.tgId, kind);
        await answerCb(c, 'Back to the default');
        return showScreen(c, userScreen(u));
      }
      case 'del': {
        const u = users.listUsers(ctx).find((x) => String(x.tgId) === id);
        return u ? showScreen(c, renderAdminConfirmDelete(u)) : router.stale(c);
      }
      case 'delok': {
        const u = users.listUsers(ctx).find((x) => String(x.tgId) === id);
        if (!u) return router.stale(c);
        users.removeUser(ctx, u.tgId);
        return showScreen(c, renderAdminUsers(users.listUsers(ctx), liveOverrideUsers(ctx)));
      }
      case 'status': return showScreen(c, renderAdminStatus(adminStatus(ctx)));
      default: return router.stale(c);
    }
  }));

  bot.command('start', (c) => showScreen(c, renderHome()));
  bot.command('help', (c) => showScreen(c, renderHelp()));
  bot.command('admin', (c) => router.dispatch(c, encodeCb('adm')));
  bot.command('judge', async (c) => {
    const q = c.match.trim();
    if (q) await judge.ask(c, q);
    else await router.dispatch(c, encodeCb('j'));
  });
  for (const [cmd, route] of Object.entries(SHORTCUTS)) {
    bot.command(cmd, (c) => router.dispatch(c, encodeCb(route)));
  }
  bot.command('sethash', async (c) => {
    if (!isAdmin(c)) return router.stale(c);
    const [op, hash] = c.match.trim().split(/\s+/);
    if (!op || !(OPS as readonly string[]).includes(op) || !hash || !/^[0-9a-f]{64}$/i.test(hash)) {
      await c.reply(`Usage: /sethash <op> <sha256 hex>\nOps: ${OPS.join(', ')}`);
      return;
    }
    kvSet(ctx.db, `hash:${op}`, hash.toLowerCase());
    await c.reply(`Hash for ${op} updated.`);
  });

  bot.on('callback_query:data', (c) => router.dispatch(c, c.callbackQuery.data));
  bot.on('message:text', async (c) => {
    if (c.message.text.startsWith('/')) return router.stale(c); // unknown command
    await router.handleText(c, c.message.text);
  });
  bot.on('message:document', (c) => judge.handleDocument(c));
  bot.on('message', (c) => showScreen(c, renderHome()));

  bot.catch((err) => log.error({ err: err.error }, 'bot update failed'));
  return { bot, router };
}
