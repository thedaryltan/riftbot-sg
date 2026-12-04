import { InlineKeyboard } from 'grammy';
import { encodeCb } from '../callbacks.js';
import { backHomeRow, truncateSafe, type Screen } from '../ui.js';
import type { UserRow } from '../../services/users.js';

export interface AdminStatus {
  lastSweep: { at: string; ok: boolean; pages?: number; events?: number; error?: string } | null;
  lastSuccessAt: string | null;
  eventCount: number;
  hashes: Record<string, string>;
  riotErrors24h: number;
}

const withBack = (kb: InlineKeyboard, back: string): InlineKeyboard => {
  for (const b of backHomeRow(back)) kb.text(b.text, b.callback_data);
  return kb.row();
};

export function renderAdmin(): Screen {
  const kb = new InlineKeyboard()
    .text('🎟 Invite', encodeCb('adm', 'inv')).text('👥 Users', encodeCb('adm', 'users')).row()
    .text('📊 Status', encodeCb('adm', 'status')).text('⚖️ Judge', encodeCb('ja')).row();
  return { text: '🛠 Admin', keyboard: withBack(kb, encodeCb('home')) };
}

export function renderAdminInvite(link: string): Screen {
  const kb = new InlineKeyboard().text('🎟 New invite', encodeCb('adm', 'inv')).row();
  return {
    text: `Single-use invite, valid for 7 days:\n${link}`,
    keyboard: withBack(kb, encodeCb('adm')),
  };
}

export function renderAdminUsers(users: UserRow[]): Screen {
  const kb = new InlineKeyboard();
  const lines = users.map((u) => `• ${u.name} (${u.tgId})`);
  for (const u of users) kb.text(truncateSafe(`🗑 ${u.name}`, 40), encodeCb('adm', 'del', u.tgId)).row();
  return {
    text: users.length ? `Users (${users.length}):\n${lines.join('\n')}` : 'No users yet.',
    keyboard: withBack(kb, encodeCb('adm')),
  };
}

export function renderAdminConfirmDelete(user: UserRow): Screen {
  const kb = new InlineKeyboard()
    .text('🗑 Yes, remove', encodeCb('adm', 'delok', user.tgId))
    .text('Cancel', encodeCb('adm', 'users')).row();
  return {
    text: `Remove ${user.name} (${user.tgId}) and delete all their data?`,
    keyboard: withBack(kb, encodeCb('adm', 'users')),
  };
}

export function renderAdminStatus(s: AdminStatus): Screen {
  const sweep = s.lastSweep
    ? `${s.lastSweep.ok ? 'ok' : 'FAILED'} at ${s.lastSweep.at}` +
      (s.lastSweep.pages != null ? `, ${s.lastSweep.pages} pages` : '') +
      (s.lastSweep.events != null ? `, ${s.lastSweep.events} events` : '') +
      (s.lastSweep.error ? `, ${s.lastSweep.error}` : '')
    : 'never';
  const lines = [
    '📊 Status',
    `Last sweep: ${sweep}`,
    `Last good sweep: ${s.lastSuccessAt ?? 'never'}`,
    `Upcoming events: ${s.eventCount}`,
    'Hashes:',
    ...Object.entries(s.hashes).map(([op, h]) => `  ${op}: ${h}`),
    `Riot errors (24 h): ${s.riotErrors24h}`,
  ];
  return { text: lines.join('\n'), keyboard: withBack(new InlineKeyboard(), encodeCb('adm')) };
}
