import { InlineKeyboard } from 'grammy';
import { encodeCb } from '../callbacks.js';
import { backHomeRow, truncateSafe, type Screen } from '../ui.js';
import type { UserRow } from '../../services/users.js';
import { LIMIT_LABELS, type LimitKind, type LimitOverride } from '../../services/limits.js';
import { formatSgt } from '../../time.js';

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

export function renderAdminUsers(users: UserRow[], withLimits: Set<number> = new Set()): Screen {
  const kb = new InlineKeyboard();
  const lines = users.map((u) => `• ${u.name} (${u.tgId})${withLimits.has(u.tgId) ? ' · custom limits' : ''}`);
  for (const u of users) kb.text(truncateSafe(`👤 ${u.name}`, 40), encodeCb('adm', 'u', u.tgId)).row();
  return {
    text: users.length ? `Users (${users.length}):\n${lines.join('\n')}\n\nTap a user for their limits or to remove them.` : 'No users yet.',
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

export interface UserLimitView { kind: LimitKind; usedToday: number; defaultLimit: number; override: LimitOverride | null }

const limitText = (n: number | null) => (n == null ? 'unlimited' : `${n}/day`);

function describeLimit(v: UserLimitView): string {
  const o = v.override;
  const now = `${LIMIT_LABELS[v.kind]}: ${v.usedToday} used today, `;
  if (!o) return `${now}limit ${limitText(v.defaultLimit)} (default)`;
  return `${now}limit ${limitText(o.dailyLimit)} (custom${o.expiresAt ? ` until ${formatSgt(o.expiresAt)}` : ', no end date'}; default ${v.defaultLimit})`;
}

export function renderAdminUser(user: UserRow, limits: UserLimitView[]): Screen {
  const kb = new InlineKeyboard();
  for (const v of limits) kb.text(`${v.kind === 'ai' ? '💬' : '⚖️'} ${LIMIT_LABELS[v.kind]} limit`, encodeCb('adm', 'lk', user.tgId, v.kind));
  kb.row().text('🗑 Remove user', encodeCb('adm', 'del', user.tgId)).row();
  return {
    text: [`👤 ${user.name} (${user.tgId})`, '', ...limits.map(describeLimit)].join('\n'),
    keyboard: withBack(kb, encodeCb('adm', 'users')),
  };
}

/** Preset daily limits offered for an override. */
export const LIMIT_PRESETS = [25, 50, 100, 200] as const;
/** Override lengths in days; 0 = no end date. */
export const LIMIT_DAYS = [1, 7, 30, 0] as const;

export function renderLimitAmount(user: UserRow, v: UserLimitView): Screen {
  const kb = new InlineKeyboard();
  for (const n of LIMIT_PRESETS) kb.text(`${n}/day`, encodeCb('adm', 'lv', user.tgId, v.kind, n));
  kb.row().text('♾ Unlimited', encodeCb('adm', 'lv', user.tgId, v.kind, 'u'));
  if (v.override) kb.text(`↩ Default (${v.defaultLimit})`, encodeCb('adm', 'lc', user.tgId, v.kind));
  kb.row();
  return {
    text: `${LIMIT_LABELS[v.kind]} limit for ${user.name}\n${describeLimit(v)}\n\nPick a new daily limit:`,
    keyboard: withBack(kb, encodeCb('adm', 'u', user.tgId)),
  };
}

export function renderLimitDuration(user: UserRow, kind: LimitKind, amount: number | null): Screen {
  const kb = new InlineKeyboard();
  const a = amount == null ? 'u' : amount;
  for (const d of LIMIT_DAYS) kb.text(d === 0 ? 'No end date' : d === 1 ? '1 day' : `${d} days`, encodeCb('adm', 'ls', user.tgId, kind, a, d));
  kb.row();
  return {
    text: `${LIMIT_LABELS[kind]}: ${limitText(amount)} for ${user.name}. For how long? Afterwards they go back to the default.`,
    keyboard: withBack(kb, encodeCb('adm', 'lk', user.tgId, kind)),
  };
}
