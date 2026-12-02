import type { Db } from '../db.js';
import { iso } from '../db.js';
import type { Watch, WatchKind } from '../../domain/types.js';

const COLS = 'id, user_id, kind, name, filters_json, event_id, paused, created_at, last_fired_at';
function row(r: any): Watch {
  return {
    id: r.id, userId: r.user_id, kind: r.kind, name: r.name, filters: r.filters_json ? JSON.parse(r.filters_json) : null,
    eventId: r.event_id, paused: !!r.paused, createdAt: r.created_at, lastFiredAt: r.last_fired_at,
  };
}

export function createWatch(db: Db, w: Omit<Watch, 'id' | 'createdAt' | 'lastFiredAt'>, nowIso: string): Watch {
  const res = db.prepare('INSERT INTO watches (user_id, kind, name, filters_json, event_id, paused, created_at) VALUES (?,?,?,?,?,?,?)')
    .run(w.userId, w.kind, w.name, w.filters ? JSON.stringify(w.filters) : null, w.eventId, w.paused ? 1 : 0, nowIso);
  return row(db.prepare(`SELECT ${COLS} FROM watches WHERE id = ?`).get(res.lastInsertRowid));
}
export function listWatches(db: Db, userId: number): Watch[] {
  return (db.prepare(`SELECT ${COLS} FROM watches WHERE user_id = ? ORDER BY id`).all(userId) as any[]).map(row);
}
export function listActiveWatches(db: Db, kind?: WatchKind): Watch[] {
  const rows = kind
    ? db.prepare(`SELECT ${COLS} FROM watches WHERE paused = 0 AND kind = ? ORDER BY id`).all(kind)
    : db.prepare(`SELECT ${COLS} FROM watches WHERE paused = 0 ORDER BY id`).all();
  return (rows as any[]).map(row);
}
export function setPaused(db: Db, userId: number, id: number, paused: boolean): boolean {
  return db.prepare('UPDATE watches SET paused = ? WHERE id = ? AND user_id = ?').run(paused ? 1 : 0, id, userId).changes > 0;
}
export function deleteWatch(db: Db, userId: number, id: number): boolean {
  return db.prepare('DELETE FROM watches WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
}
export function touchFired(db: Db, id: number, at: string): void {
  db.prepare('UPDATE watches SET last_fired_at = ? WHERE id = ?').run(at, id);
}
/** Counts non-paused watches. */
export function countActive(db: Db, userId: number): number {
  return (db.prepare('SELECT count(*) c FROM watches WHERE user_id = ? AND paused = 0').get(userId) as { c: number }).c;
}
export function addBaseline(db: Db, watchId: number, eventIds: string[]): void {
  const stmt = db.prepare('INSERT OR IGNORE INTO watch_baseline (watch_id, event_id) VALUES (?, ?)');
  db.transaction(() => { for (const id of eventIds) stmt.run(watchId, id); })();
}
export function isBaseline(db: Db, watchId: number, eventId: string): boolean {
  return !!db.prepare('SELECT 1 FROM watch_baseline WHERE watch_id = ? AND event_id = ?').get(watchId, eventId);
}
export function deleteById(db: Db, id: number): void {
  db.prepare('DELETE FROM watches WHERE id = ?').run(id);
}
/** Deletes spot/reg_open watches (paused or not) whose event has started or no longer exists. */
export function deleteEnded(db: Db, nowIso: string): number {
  return db.prepare(`DELETE FROM watches WHERE kind IN ('spot', 'reg_open') AND (
      event_id IS NULL OR NOT EXISTS (SELECT 1 FROM events e WHERE e.id = watches.event_id AND e.starts_at > ?))`).run(iso(nowIso)).changes;
}
/** Drops baseline rows for events that no longer exist. */
export function pruneBaseline(db: Db): number {
  return db.prepare('DELETE FROM watch_baseline WHERE event_id NOT IN (SELECT id FROM events)').run().changes;
}
