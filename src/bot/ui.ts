import { InlineKeyboard, type Context } from 'grammy';
import { log } from '../log.js';
import { encodeCb } from './callbacks.js';

export type BotContext = Context;

const answered = new WeakSet<object>();

/** Answers the callback query once (safe outside callbacks); later calls and the router's central answer are no-ops. */
export async function answerCb(c: BotContext, text?: string): Promise<void> {
  if (!c.callbackQuery || answered.has(c)) return;
  answered.add(c);
  await c.answerCallbackQuery(text ? { text } : undefined).catch(() => {});
}

const HTML_ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
export function esc(s: string): string {
  return s.replace(/[&<>"]/g, (ch) => HTML_ESC[ch]!);
}

/** Truncates to `max` code points, ending with '…' when cut. */
export function clip(s: string, max: number): string {
  const cps = [...s];
  return cps.length <= max ? s : cps.slice(0, Math.max(0, max - 1)).join('') + '…';
}
export type Screen = { text: string; keyboard: InlineKeyboard; parseMode?: 'HTML' };

/** Final row of every screen except Home. `back` is the callback data of the previous screen. */
export function backHomeRow(back?: string): { text: string; callback_data: string }[] {
  return [
    { text: '⬅ Back', callback_data: back ?? encodeCb('home') },
    { text: '🏠 Home', callback_data: encodeCb('home') },
  ];
}

/** Edits the tapped message in place; sends a new message when not from a callback or when the edit fails. */
export async function showScreen(c: BotContext, screen: Screen): Promise<void> {
  const other = { reply_markup: screen.keyboard, ...(screen.parseMode ? { parse_mode: screen.parseMode } : {}) };
  if (c.callbackQuery?.message) {
    try {
      await c.editMessageText(screen.text, other);
      return;
    } catch (e) {
      log.debug({ err: (e as Error).message }, 'edit failed; sending a fresh message');
    }
  }
  await c.reply(screen.text, other);
}
