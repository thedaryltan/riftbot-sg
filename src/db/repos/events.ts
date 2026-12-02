import type { Db } from '../db.js';
import { iso } from '../db.js';
import type { Country, EventDetail, RiftEvent, Registrant } from '../../domain/types.js';

interface EventRow {
  id: string; region_id: string; store_id: string; store_name: string; name: string; starts_at: string;
  type: string; format: string; player_format: string; capacity: number; waitlist_capacity: number;
  registered: number; waitlisted: number; fee_minor: number | null; currency: string | null; pricing: string | null;
  address: string | null; city: string | null; lat: number | null; lng: number | null;
  country: Country; reg_policy: 'OPEN' | 'CLOSED' | null; detail_fetched_at: string | null;
}

export function rowToEvent(r: EventRow): RiftEvent {
  return {
    id: r.id, regionId: r.region_id, storeId: r.store_id, storeName: r.store_name, name: r.name,
    startsAt: r.starts_at, type: r.type, format: r.format, playerFormat: r.player_format,
    capacity: r.capacity, waitlistCapacity: r.waitlist_capacity, registered: r.registered, waitlisted: r.waitlisted,
    feeMinor: r.fee_minor, currency: r.currency, pricing: r.pricing,
    address: r.address, city: r.city, lat: r.lat, lng: r.lng,
    country: r.country, regPolicy: r.reg_policy, detailFetchedAt: r.detail_fetched_at,
  };
}

export const EVENT_COLS = `e.id, e.region_id, e.store_id, e.store_name, e.name, e.starts_at, e.type, e.format, e.player_format,
  e.capacity, e.waitlist_capacity, e.registered, e.waitlisted, e.fee_minor, e.currency, e.pricing, e.address, e.city,
  e.lat, e.lng, e.country, e.reg_policy, e.detail_fetched_at`;

/** `raws` optionally maps event id → raw Riot node to keep as the snapshot; otherwise the event itself is stored. */
export function upsertEvents(db: Db, events: RiftEvent[], seenAt: string, raws?: Record<string, unknown>): void {
  const stmt = db.prepare(`
    INSERT INTO events (id, region_id, store_id, store_name, name, starts_at, type, format, player_format, capacity,
      waitlist_capacity, registered, waitlisted, fee_minor, currency, pricing, address, city, lat, lng, country,
      reg_policy, detail_fetched_at, first_seen_at, last_seen_at, missing_since, raw_json)
    VALUES (@id, @regionId, @storeId, @storeName, @name, @startsAt, @type, @format, @playerFormat, @capacity,
      @waitlistCapacity, @registered, @waitlisted, @feeMinor, @currency, @pricing, @address, @city, @lat, @lng, @country,
      @regPolicy, @detailFetchedAt, @seenAt, @seenAt, NULL, @raw)
    ON CONFLICT(id) DO UPDATE SET
      region_id=excluded.region_id, store_id=excluded.store_id, store_name=excluded.store_name, name=excluded.name,
      starts_at=excluded.starts_at, type=excluded.type, format=excluded.format, player_format=excluded.player_format,
      capacity=excluded.capacity, waitlist_capacity=excluded.waitlist_capacity, registered=excluded.registered,
      waitlisted=excluded.waitlisted, fee_minor=excluded.fee_minor, currency=excluded.currency, pricing=excluded.pricing,
      address=excluded.address, city=excluded.city, lat=excluded.lat, lng=excluded.lng,
      country=CASE WHEN events.detail_fetched_at IS NOT NULL THEN events.country ELSE COALESCE(excluded.country, events.country) END,
      last_seen_at=excluded.last_seen_at, missing_since=NULL, raw_json=excluded.raw_json`);
  db.transaction(() => {
    for (const e of events) {
      stmt.run({ ...e, seenAt, raw: JSON.stringify(raws?.[e.id] ?? e) });
    }
  })();
}

export function getEvent(db: Db, id: string): RiftEvent | null {
  const r = db.prepare(`SELECT ${EVENT_COLS} FROM events e WHERE e.id = ?`).get(id) as EventRow | undefined;
  return r ? rowToEvent(r) : null;
}

export function listUpcoming(db: Db, regionId: string, nowIso: string): RiftEvent[] {
  const rows = db.prepare(
    `SELECT ${EVENT_COLS} FROM events e WHERE e.region_id = ? AND e.starts_at >= ? AND e.missing_since IS NULL ORDER BY e.starts_at, e.id`,
  ).all(regionId, iso(nowIso)) as EventRow[];
  return rows.map(rowToEvent);
}

export function markMissing(db: Db, ids: string[], at: string): void {
  const stmt = db.prepare('UPDATE events SET missing_since = COALESCE(missing_since, ?) WHERE id = ?');
  db.transaction(() => { for (const id of ids) stmt.run(at, id); })();
}

export function getMissingSince(db: Db, id: string): string | null {
  const r = db.prepare('SELECT missing_since m FROM events WHERE id = ?').get(id) as { m: string | null } | undefined;
  return r?.m ?? null;
}

function countryFromCode(code: string | null): Country | undefined {
  if (code === null) return undefined; // keep existing
  return code === 'SG' || code === 'MY' || code === 'ID' ? code : 'OTHER';
}

export function applyDetail(db: Db, d: EventDetail, fetchedAt: string): void {
  db.transaction(() => {
    const exists = db.prepare('SELECT 1 FROM events WHERE id = ?').get(d.eventId);
    if (!exists) return;
    db.prepare(`UPDATE events SET reg_policy=?, country=COALESCE(?, country), registered=?, waitlisted=?,
        capacity=?, waitlist_capacity=?, detail_fetched_at=? WHERE id=?`)
      .run(d.regPolicy, countryFromCode(d.countryCode) ?? null, d.registered, d.waitlisted, d.capacity, d.waitlistCapacity, fetchedAt, d.eventId);
    db.prepare(`INSERT OR REPLACE INTO event_details (event_id, description, reg_policy, country_code, registration_start_at,
        registration_end_at, match_format, structure, round_count, deck_submission_policy, status, ends_at,
        registered, waitlisted, capacity, waitlist_capacity) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(d.eventId, d.description, d.regPolicy, d.countryCode, d.registrationStartAt, d.registrationEndAt, d.matchFormat,
        d.structure, d.roundCount, d.deckSubmissionPolicy, d.status, d.endsAt, d.registered, d.waitlisted, d.capacity, d.waitlistCapacity);
    db.prepare('DELETE FROM event_registrants WHERE event_id = ?').run(d.eventId);
    const up = db.prepare(`INSERT INTO players (id, display_name, tag_line) VALUES (?,?,?)
      ON CONFLICT(id) DO UPDATE SET display_name=excluded.display_name, tag_line=excluded.tag_line`);
    const ins = db.prepare(`INSERT OR REPLACE INTO event_registrants (event_id, player_id, status, waitlist_position, fetched_at) VALUES (?,?,?,?,?)`);
    for (const r of d.registrants) {
      up.run(r.playerId, r.displayName, r.tagLine);
      ins.run(d.eventId, r.playerId, r.status, r.waitlistPosition, fetchedAt);
    }
  })();
}

export function getDetail(db: Db, id: string): EventDetail | null {
  const r = db.prepare('SELECT * FROM event_details WHERE event_id = ?').get(id) as Record<string, any> | undefined;
  if (!r) return null;
  const regs = db.prepare(`SELECT p.id playerId, p.display_name displayName, p.tag_line tagLine, r.status status, r.waitlist_position waitlistPosition
      FROM event_registrants r JOIN players p ON p.id = r.player_id WHERE r.event_id = ?
      ORDER BY r.status = 'WAITLISTED', r.waitlist_position, lower(p.display_name), p.id`).all(id) as Registrant[];
  return {
    eventId: r.event_id, description: r.description, regPolicy: r.reg_policy, countryCode: r.country_code,
    registrationStartAt: r.registration_start_at, registrationEndAt: r.registration_end_at, matchFormat: r.match_format,
    structure: r.structure, roundCount: r.round_count, deckSubmissionPolicy: r.deck_submission_policy, status: r.status,
    endsAt: r.ends_at, registered: r.registered, waitlisted: r.waitlisted, capacity: r.capacity,
    waitlistCapacity: r.waitlist_capacity, registrants: regs,
  };
}

const NEAR_WINDOW_HOURS = 7 * 24;

/** Never-fetched first (soonest start), then stale near events (<= 7 days away), then stale far events. */
export function eventsNeedingDetail(db: Db, nowIso: string, nearHours: number, farHours: number, limit: number): string[] {
  const now = iso(nowIso);
  const base = `FROM events WHERE starts_at >= @now AND missing_since IS NULL`;
  const nearCut = iso(new Date(Date.parse(now) + NEAR_WINDOW_HOURS * 3600_000).toISOString());
  const p = { now, nearCut, nearStale: Date.parse(now) / 86400000 + 2440587.5 - nearHours / 24, farStale: Date.parse(now) / 86400000 + 2440587.5 - farHours / 24 };
  const never = db.prepare(`SELECT id ${base} AND detail_fetched_at IS NULL ORDER BY starts_at, id LIMIT @limit`).all({ ...p, limit }) as { id: string }[];
  const out = never.map(r => r.id);
  if (out.length < limit) {
    const near = db.prepare(`SELECT id ${base} AND starts_at <= @nearCut AND detail_fetched_at IS NOT NULL
      AND julianday(detail_fetched_at) < @nearStale ORDER BY detail_fetched_at, id LIMIT @limit`).all({ ...p, limit: limit - out.length }) as { id: string }[];
    out.push(...near.map(r => r.id));
  }
  if (out.length < limit) {
    const far = db.prepare(`SELECT id ${base} AND starts_at > @nearCut AND detail_fetched_at IS NOT NULL
      AND julianday(detail_fetched_at) < @farStale ORDER BY detail_fetched_at, id LIMIT @limit`).all({ ...p, limit: limit - out.length }) as { id: string }[];
    out.push(...far.map(r => r.id));
  }
  return out;
}

export function deletePast(db: Db, beforeIso: string): number {
  return db.transaction(() => {
    const before = iso(beforeIso);
    db.prepare('DELETE FROM registrations WHERE event_id IN (SELECT id FROM events WHERE starts_at < ?)').run(before);
    return db.prepare('DELETE FROM events WHERE starts_at < ?').run(before).changes;
  })();
}

/** Future events in a region, including those marked missing, with their missing_since. Input for diffSweep. */
export function listFutureForDiff(db: Db, regionId: string, nowIso: string): { events: Map<string, RiftEvent>; missing: Map<string, string> } {
  const rows = db.prepare(`SELECT ${EVENT_COLS}, e.missing_since msince FROM events e WHERE e.region_id = ? AND e.starts_at > ?`)
    .all(regionId, iso(nowIso)) as (EventRow & { msince: string | null })[];
  const events = new Map<string, RiftEvent>();
  const missing = new Map<string, string>();
  for (const r of rows) {
    events.set(r.id, rowToEvent(r));
    if (r.msince) missing.set(r.id, r.msince);
  }
  return { events, missing };
}
