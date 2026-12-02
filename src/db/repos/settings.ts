import type { Db } from '../db.js';
import type { UserSettings } from '../../domain/types.js';

export function defaultSettings(): UserSettings {
  return { reminders: 'both', quiet: { enabled: false, start: '23:00', end: '08:00' }, defaultArea: 'SG', defaultFilters: null, alertsPaused: false };
}
export function getSettings(db: Db, userId: number): UserSettings {
  const r = db.prepare('SELECT json FROM settings WHERE user_id = ?').get(userId) as { json: string } | undefined;
  const d = defaultSettings();
  if (!r) return d;
  const s = JSON.parse(r.json) as Partial<UserSettings>;
  return { ...d, ...s, quiet: { ...d.quiet, ...(s.quiet ?? {}) } };
}
export function saveSettings(db: Db, userId: number, s: UserSettings): void {
  db.prepare('INSERT INTO settings (user_id, json) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET json = excluded.json').run(userId, JSON.stringify(s));
}
