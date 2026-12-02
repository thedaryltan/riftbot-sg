import type { Db } from '../db.js';
import { iso } from '../db.js';
import type { RiftEvent } from '../../domain/types.js';
import { EVENT_COLS, rowToEvent } from './events.js';

export function mark(db: Db, userId: number, eventId: string): void {
  db.prepare('INSERT OR IGNORE INTO registrations (user_id, event_id) VALUES (?, ?)').run(userId, eventId);
}
export function unmark(db: Db, userId: number, eventId: string): void {
  db.prepare('DELETE FROM registrations WHERE user_id = ? AND event_id = ?').run(userId, eventId);
}
export function listForUser(db: Db, userId: number, nowIso: string): RiftEvent[] {
  const rows = db.prepare(`SELECT ${EVENT_COLS} FROM registrations g JOIN events e ON e.id = g.event_id
    WHERE g.user_id = ? AND e.starts_at >= ? ORDER BY e.starts_at, e.id`).all(userId, iso(nowIso)) as any[];
  return rows.map(rowToEvent);
}
export function usersRegisteredFor(db: Db, eventId: string): number[] {
  return (db.prepare('SELECT user_id u FROM registrations WHERE event_id = ? ORDER BY user_id').all(eventId) as { u: number }[]).map(r => r.u);
}
/** Every registration for an event that has not started yet. */
export function listAllUpcoming(db: Db, nowIso: string): { userId: number; event: RiftEvent }[] {
  const rows = db.prepare(`SELECT g.user_id guser, ${EVENT_COLS} FROM registrations g JOIN events e ON e.id = g.event_id
    WHERE e.starts_at > ? ORDER BY g.user_id, e.starts_at, e.id`).all(iso(nowIso)) as any[];
  return rows.map(r => ({ userId: r.guser, event: rowToEvent(r) }));
}
export function isRegistered(db: Db, userId: number, eventId: string): boolean {
  return !!db.prepare('SELECT 1 FROM registrations WHERE user_id = ? AND event_id = ?').get(userId, eventId);
}
