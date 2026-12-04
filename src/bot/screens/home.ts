import { InlineKeyboard } from 'grammy';
import { encodeCb } from '../callbacks.js';
import type { Screen } from '../ui.js';

export function renderHome(): Screen {
  const keyboard = new InlineKeyboard()
    .text('🔎 Find events', encodeCb('f')).text('📅 Calendar', encodeCb('cal')).row()
    .text('🗓 My events', encodeCb('me')).text('🏪 Stores', encodeCb('sts')).row()
    .text('🔔 My watches', encodeCb('w')).text('⚙️ Settings', encodeCb('s')).row()
    .text('⚖️ Ask a Judge', encodeCb('j'));
  return { text: '🏠 Riftbound Singapore\nWhat would you like to do?', keyboard };
}

export const HELP_TEXT = [
  'Riftbound SG finds Singapore Riftbound events.',
  '',
  '/find - search events',
  '/calendar - month view of upcoming events',
  '/myevents - your registrations and reminders',
  '/stores - browse stores',
  '/watches - your alerts',
  '/judge - ask a rules question',
  '/settings - reminders, quiet hours, area',
  '/start - home menu',
  '',
  'Or just type a question once the assistant is on.',
].join('\n');

export function renderHelp(): Screen {
  return { text: HELP_TEXT, keyboard: new InlineKeyboard().text('🏠 Home', encodeCb('home')) };
}
