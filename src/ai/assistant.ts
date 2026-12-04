import Anthropic from '@anthropic-ai/sdk';
import { log } from '../log.js';
import { formatSgt, sgtDayKey } from '../time.js';
import * as aiUsage from '../db/repos/aiUsage.js';
import * as storesRepo from '../db/repos/stores.js';
import { listFavourites } from '../services/favourites.js';
import type { Ctx } from '../services/events.js';
import { effectiveLimit } from '../services/limits.js';
import type { AlertSink } from '../jobs/notifier.js';
import { buildTools, type PendingAction, type ToolOut } from './tools.js';

export const AI_DOWN = 'The assistant is unavailable right now — use the menu';
export const AI_REFUSAL = "I can't help with that — try the menu";
export const limitCopy = (n: number) => `You've used today's ${n} assistant messages — the buttons still work 🙂`;

type BetaMessage = Anthropic.Beta.Messages.BetaMessage;
type BetaMessageParam = Anthropic.Beta.Messages.BetaMessageParam;
export type RunnerParams = Anthropic.Beta.Messages.BetaToolRunnerParams;
/** Runs the tool loop to completion and resolves to the final assistant message. Injected in tests. */
export type CreateRunner = (params: RunnerParams, apiKey: string) => PromiseLike<BetaMessage>;

const HISTORY_TURNS = 10;
const IDLE_RESET_MS = 30 * 60_000;
const FAIL_ALERT_AFTER = 3;
const MAX_ITERATIONS = 8;
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
type Effort = (typeof EFFORTS)[number];

export interface AssistantState {
  history: Map<number, { messages: BetaMessageParam[]; lastAt: number }>;
  failStreak: number;
}
export function createAssistantState(): AssistantState {
  return { history: new Map(), failStreak: 0 };
}
const defaultState = createAssistantState();

export interface AssistantDeps {
  createRunner?: CreateRunner;
  sink?: Pick<AlertSink, 'admin' | 'adminRecovered'>;
  state?: AssistantState;
}

export interface AssistantResult {
  status: 'ok' | 'limit' | 'down' | 'refusal';
  reply: string;
  pending: PendingAction[];
  eventIds: string[];
}

const clients = new Map<string, Anthropic>();
export const defaultCreateRunner: CreateRunner = (params, apiKey) => {
  let client = clients.get(apiKey);
  if (!client) { client = new Anthropic({ apiKey }); clients.set(apiKey, client); }
  return client.beta.messages.toolRunner(params).runUntilDone();
};

const isHaiku = (model: string) => /haiku/i.test(model);
function effortOf(s: string): Effort {
  if ((EFFORTS as readonly string[]).includes(s)) return s as Effort;
  log.warn({ effort: s }, 'unknown AI_EFFORT; using low');
  return 'low';
}

function systemPrompt(ctx: Ctx, userId: number): string {
  const favs = listFavourites(ctx, userId).map((id) => `${storesRepo.getStore(ctx.db, id)?.name ?? id} (${id})`);
  return [
    'You are the assistant inside Riftbound SG, a Telegram bot that finds Riftbound TCG events in Singapore (data from playriftbound.com).',
    `Now: ${formatSgt(ctx.now(), 'cccc d LLLL yyyy, HH:mm')} (Singapore time). All times you show are Singapore time.`,
    `The user's favourite stores: ${favs.length ? favs.join(', ') : 'none'}.`,
    '',
    'Filter vocabulary (search_events, create_watch):',
    '- reg: open | closed | any. Registration policy; unknown counts as open. Closed events take sign-ups another way (see the description).',
    '- spots: has | full | any. Based on counts only. reg and spots are independent: closed + has spots means contact the organiser; full with any policy is a candidate for a spot watch.',
    '- maxRegistered is inclusive ("fewer than 8 players" → 7); minSpotsLeft; maxFee in currency units; freeOnly; waitlistOnly.',
    '- when: today | weekend | 7d | 14d (default) | all, or a from/to date range. types, formats, playerFormats, storeIds, area (SG or SG_MY = + Johor), text, player.',
    '- Watches (create_watch new_events) cover every upcoming date, whatever the when filter, and cannot filter by player.',
    '',
    'Rules:',
    '- Use the tools for facts; never invent events, players or stores.',
    '- Changes (watches, favourites, registered marks, settings) go through the write tools only. They do not happen until the user taps ✅ Confirm under your reply, so say they are ready to confirm, never that they are done.',
    '- Events you search for or open appear as buttons under your reply, so summarise briefly instead of listing every detail.',
    '- Reply in plain text (no Markdown or HTML), in a few short lines.',
  ].join('\n');
}

function finalText(m: BetaMessage): string {
  return m.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n').trim();
}

/** One assistant turn for `userId`. Never throws for API failures: they map to the AI-down copy. */
export async function runAssistant(ctx: Ctx, userId: number, text: string, deps: AssistantDeps = {}): Promise<AssistantResult> {
  const state = deps.state ?? defaultState;
  const apiKey = ctx.config.anthropicApiKey;
  const none = { pending: [], eventIds: [] };
  if (!apiKey) return { status: 'down', reply: AI_DOWN, ...none };

  const nowIso = ctx.now();
  const day = sgtDayKey(nowIso);
  const isAdmin = userId === ctx.config.adminTelegramId;
  const limit = isAdmin ? null : effectiveLimit(ctx, userId, 'ai');
  if (limit != null && aiUsage.get(ctx.db, userId, day) >= limit) {
    return { status: 'limit', reply: limitCopy(limit), ...none };
  }
  aiUsage.incr(ctx.db, userId, day);

  const nowMs = Date.parse(nowIso);
  const h = state.history.get(userId);
  const history = h && nowMs - h.lastAt <= IDLE_RESET_MS ? h.messages : [];
  const userMsg: BetaMessageParam = { role: 'user', content: text };

  const out: ToolOut = { pending: [], shownEvents: [] };
  const model = ctx.config.aiModel;
  const params: RunnerParams = {
    model,
    max_tokens: 2048,
    max_iterations: MAX_ITERATIONS,
    output_config: { effort: effortOf(ctx.config.aiEffort) },
    system: systemPrompt(ctx, userId),
    messages: [...history, userMsg],
    tools: buildTools(ctx, userId, out),
    // Haiku has no server-side refusal fallback; other models fall back by refusal category.
    ...(isHaiku(model) ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }),
  };

  let final: BetaMessage;
  try {
    final = await (deps.createRunner ?? defaultCreateRunner)(params, apiKey);
  } catch (e) {
    if (!(e instanceof Anthropic.APIError)) {
      log.error({ err: e }, 'assistant failed');
      return { status: 'down', reply: AI_DOWN, ...none };
    }
    state.failStreak++;
    log.warn({ status: e.status, type: e.type, errorCode: e.errorCode, streak: state.failStreak }, 'Anthropic API error');
    if (state.failStreak >= FAIL_ALERT_AFTER && deps.sink) {
      await deps.sink.admin('anthropic', `Anthropic API failing: ${state.failStreak} consecutive errors (last: ${e.constructor.name}${e.status ? ` ${e.status}` : ''})`)
        .catch((err) => log.error({ err }, 'admin alert failed'));
    }
    return { status: 'down', reply: AI_DOWN, ...none };
  }

  if (state.failStreak >= FAIL_ALERT_AFTER && deps.sink) {
    await deps.sink.adminRecovered('anthropic').catch((err) => log.error({ err }, 'admin recovery alert failed'));
  }
  state.failStreak = 0;

  if (final.stop_reason === 'refusal') return { status: 'refusal', reply: AI_REFUSAL, ...none };

  const reply = finalText(final) || (out.pending.length ? 'Please confirm below.' : 'Done.');
  const messages = [...history, userMsg, { role: 'assistant' as const, content: reply }].slice(-HISTORY_TURNS * 2);
  state.history.set(userId, { messages, lastAt: nowMs });
  return { status: 'ok', reply, pending: out.pending, eventIds: out.shownEvents.slice(0, 5) };
}

export const PENDING_TTL_MS = 15 * 60_000;

/** Pending actions awaiting ✅ Confirm, in memory, per user, for 15 minutes. */
export class PendingStore {
  private readonly items = new Map<string, { userId: number; action: PendingAction; expiresAt: number }>();

  put(userId: number, actions: PendingAction[], nowIso: string): void {
    const now = Date.parse(nowIso);
    for (const [id, it] of this.items) if (it.expiresAt <= now) this.items.delete(id);
    for (const action of actions) this.items.set(action.id, { userId, action, expiresAt: now + PENDING_TTL_MS });
  }

  /** Removes and returns the action; null when unknown, expired or someone else's. */
  take(userId: number, id: string, nowIso: string): PendingAction | null {
    const it = this.items.get(id);
    if (!it || it.userId !== userId) return null;
    this.items.delete(id);
    return it.expiresAt > Date.parse(nowIso) ? it.action : null;
  }
}
