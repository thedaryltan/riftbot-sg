import type { Db } from '../db.js';

export function incr(db: Db, userId: number, dayKey: string): number {
  return (db.prepare(`INSERT INTO ai_usage (user_id, day, count) VALUES (?, ?, 1)
    ON CONFLICT(user_id, day) DO UPDATE SET count = count + 1 RETURNING count`).get(userId, dayKey) as { count: number }).count;
}
export function get(db: Db, userId: number, dayKey: string): number {
  return ((db.prepare('SELECT count FROM ai_usage WHERE user_id = ? AND day = ?').get(userId, dayKey) as { count: number } | undefined)?.count) ?? 0;
}
