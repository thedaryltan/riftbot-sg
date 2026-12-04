import type { Bot } from 'grammy';
import { run, sequentialize, type RunnerHandle } from '@grammyjs/runner';
import type { BotContext } from './ui.js';

export const ALLOWED_UPDATES = ['message', 'callback_query'] as const;

/**
 * Updates from one chat run in order; different chats run concurrently. Install first, before any
 * middleware that reads or writes per-user state (ui_state, pending prompts).
 */
export const perChat = sequentialize((c: BotContext) => (c.chat ? String(c.chat.id) : undefined));

/**
 * Long polling with concurrent update handling (grammY's `bot.start()` handles one update at a time, so
 * one user's slow assistant turn would stall everyone). Stop with `handle.stop()`.
 */
export function startPolling(bot: Bot): RunnerHandle {
  return run(bot, { runner: { fetch: { allowed_updates: ALLOWED_UPDATES } } });
}
