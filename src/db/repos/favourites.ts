import type { Db } from '../db.js';

export function add(db: Db, userId: number, storeId: string): void {
  db.prepare('INSERT OR IGNORE INTO favourites (user_id, store_id) VALUES (?, ?)').run(userId, storeId);
}
export function remove(db: Db, userId: number, storeId: string): void {
  db.prepare('DELETE FROM favourites WHERE user_id = ? AND store_id = ?').run(userId, storeId);
}
export function list(db: Db, userId: number): string[] {
  return (db.prepare('SELECT store_id s FROM favourites WHERE user_id = ? ORDER BY store_id').all(userId) as { s: string }[]).map(r => r.s);
}
