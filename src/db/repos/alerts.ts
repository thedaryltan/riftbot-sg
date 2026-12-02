import type { Db } from '../db.js';

export function wasSent(db: Db, key: string): boolean {
  return !!db.prepare('SELECT 1 FROM alerts_sent WHERE key = ?').get(key);
}
export function recordSent(db: Db, key: string, at: string): void {
  db.prepare('INSERT OR IGNORE INTO alerts_sent (key, sent_at) VALUES (?, ?)').run(key, at);
}
export function queueHeld(db: Db, userId: number, text: string): void {
  db.prepare('INSERT INTO held_alerts (user_id, text) VALUES (?, ?)').run(userId, text);
}
export function takeHeld(db: Db, userId: number): string[] {
  return db.transaction(() => {
    const rows = db.prepare('SELECT text FROM held_alerts WHERE user_id = ? ORDER BY id').all(userId) as { text: string }[];
    db.prepare('DELETE FROM held_alerts WHERE user_id = ?').run(userId);
    return rows.map(r => r.text);
  })();
}
export function usersWithHeld(db: Db): number[] {
  return (db.prepare('SELECT DISTINCT user_id u FROM held_alerts ORDER BY user_id').all() as { u: number }[]).map(r => r.u);
}
export function pruneSent(db: Db, beforeIso: string): number {
  return db.prepare('DELETE FROM alerts_sent WHERE sent_at < ?').run(beforeIso).changes;
}
export function adminLastSent(db: Db, issue: string): string | null {
  return ((db.prepare('SELECT last_sent_at t FROM admin_alerts WHERE key = ?').get(issue) as { t: string } | undefined)?.t) ?? null;
}
export function adminMarkSent(db: Db, issue: string, at: string): void {
  db.prepare('INSERT INTO admin_alerts (key, last_sent_at) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET last_sent_at = excluded.last_sent_at').run(issue, at);
}
/** Clears a raised issue; true if one was raised. */
export function adminClear(db: Db, issue: string): boolean {
  return db.prepare('DELETE FROM admin_alerts WHERE key = ?').run(issue).changes > 0;
}
