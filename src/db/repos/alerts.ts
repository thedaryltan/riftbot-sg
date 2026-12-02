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
