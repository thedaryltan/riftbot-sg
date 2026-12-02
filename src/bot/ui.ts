import { GrammyError, InlineKeyboard, type Context } from 'grammy';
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

export { clip, truncateSafe } from '../text.js';
export type Screen = { text: string; keyboard: InlineKeyboard; parseMode?: 'HTML' };

/** Final row of every screen except Home. `back` is the callback data of the previous screen. */
export function backHomeRow(back?: string): { text: string; callback_data: string }[] {
  return [
    { text: '⬅ Back', callback_data: back ?? encodeCb('home') },
    { text: '🏠 Home', callback_data: encodeCb('home') },
  ];
}

const NOT_MODIFIED = /message is not modified/i;
const NOT_EDITABLE = /message to edit not found|message can't be edited/i;

/**
 * Edits the tapped message in place; sends a new message when not from a callback or when the message can't
 * be edited (deleted or too old). "Not modified" (a double tap) is success. Other errors are rethrown, so a
 * rate limit or bad request does not turn into a duplicate message.
 */
export async function showScreen(c: BotContext, screen: Screen): Promise<void> {
  const other = { reply_markup: screen.keyboard, ...(screen.parseMode ? { parse_mode: screen.parseMode } : {}) };
  if (c.callbackQuery?.message) {
    try {
      await c.editMessageText(screen.text, other);
      return;
    } catch (e) {
      if (!(e instanceof GrammyError)) throw e;
      if (NOT_MODIFIED.test(e.description)) return;
      if (!NOT_EDITABLE.test(e.description)) throw e;
      log.debug({ err: e.description }, 'message not editable; sending a fresh message');
    }
  }
  await c.reply(screen.text, other);
}
