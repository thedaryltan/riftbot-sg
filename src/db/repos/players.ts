import type { Db } from '../db.js';
import { iso } from '../db.js';
import type { RiftEvent, Registrant } from '../../domain/types.js';
import { EVENT_COLS, rowToEvent } from './events.js';

export function searchPlayers(db: Db, q: string, nowIso: string): { playerId: string; displayName: string; tagLine: string | null; upcomingCount: number }[] {
  const like = `%${q.trim().toLowerCase().replace(/[\\%_]/g, m => '\\' + m)}%`;
  return db.prepare(`
    SELECT p.id playerId, p.display_name displayName, p.tag_line tagLine,
      (SELECT count(*) FROM event_registrants r JOIN events e ON e.id = r.event_id
        WHERE r.player_id = p.id AND e.starts_at >= @now AND e.missing_since IS NULL) upcomingCount
    FROM players p
    WHERE lower(p.display_name || '#' || coalesce(p.tag_line, '')) LIKE @like ESCAPE '\\'
    ORDER BY upcomingCount DESC, lower(p.display_name), p.id LIMIT 50`).all({ now: iso(nowIso), like }) as any[];
}

export function eventsForPlayer(db: Db, playerId: string, nowIso: string): { event: RiftEvent; status: 'REGISTERED' | 'WAITLISTED'; waitlistPosition: number | null }[] {
  const rows = db.prepare(`SELECT ${EVENT_COLS}, r.status rstatus, r.waitlist_position rpos
    FROM event_registrants r JOIN events e ON e.id = r.event_id
    WHERE r.player_id = ? AND e.starts_at >= ? AND e.missing_since IS NULL ORDER BY e.starts_at, e.id`).all(playerId, iso(nowIso)) as any[];
  return rows.map(r => ({ event: rowToEvent(r), status: r.rstatus, waitlistPosition: r.rpos }));
}

export function registrantsFor(db: Db, eventId: string): Registrant[] {
  return db.prepare(`SELECT p.id playerId, p.display_name displayName, p.tag_line tagLine, r.status status, r.waitlist_position waitlistPosition
    FROM event_registrants r JOIN players p ON p.id = r.player_id WHERE r.event_id = ?
    ORDER BY r.status = 'WAITLISTED', r.waitlist_position, lower(p.display_name), p.id`).all(eventId) as Registrant[];
}

export function getPlayer(db: Db, id: string): { playerId: string; displayName: string; tagLine: string | null } | null {
  return (db.prepare('SELECT id playerId, display_name displayName, tag_line tagLine FROM players WHERE id = ?').get(id) as
    { playerId: string; displayName: string; tagLine: string | null } | undefined) ?? null;
}
