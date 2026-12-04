import type { Db } from '../db.js';

export function isAllowed(db: Db, tgId: number): boolean {
  return !!db.prepare('SELECT 1 FROM users WHERE tg_id = ?').get(tgId);
}
export function addUser(db: Db, tgId: number, name: string): void {
  db.prepare('INSERT INTO users (tg_id, name) VALUES (?, ?) ON CONFLICT(tg_id) DO UPDATE SET name = excluded.name').run(tgId, name);
}
/** Deletes the user and every row keyed to them. Their Ask a Judge log entries are kept, anonymised. */
export function removeUser(db: Db, tgId: number): void {
  db.transaction(() => {
    db.prepare('DELETE FROM watches WHERE user_id = ?').run(tgId); // baseline cascades
    for (const t of ['favourites', 'registrations', 'ai_usage', 'settings', 'ui_state', 'held_alerts', 'user_limits'])
      db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).run(tgId);
    db.prepare('UPDATE judge_log SET user_id = 0 WHERE user_id = ?').run(tgId); // kept for review, without the user
    db.prepare('DELETE FROM users WHERE tg_id = ?').run(tgId);
  })();
}
export function listUsers(db: Db): { tgId: number; name: string; addedAt: string }[] {
  return db.prepare('SELECT tg_id tgId, name, added_at addedAt FROM users ORDER BY added_at, tg_id').all() as any[];
}
