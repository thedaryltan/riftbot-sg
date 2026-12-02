import type { Db } from '../db/db.js';
import type { Config } from '../config.js';
import type { RiotClient } from '../riot/client.js';
import { mapDetail } from '../riot/map.js';
import { log } from '../log.js';
import * as eventsRepo from '../db/repos/events.js';
import * as playersRepo from '../db/repos/players.js';
import { matchesFilters } from '../domain/filters.js';
import type { EventDetail, Filters, RiftEvent } from '../domain/types.js';

export const REGION_ID = 'sg';
const REFRESH_TIMEOUT_MS = 6_000;

export interface Ctx { db: Db; riot: RiotClient; config: Config; now: () => string }

export interface FreshEvent { event: RiftEvent; detail: EventDetail | null; asOf: string | null }
export interface PlayerHit { playerId: string; displayName: string; tagLine: string | null; upcomingCount: number }
export interface PlayerEvent { event: RiftEvent; status: 'REGISTERED' | 'WAITLISTED'; waitlistPosition: number | null }

/** Upcoming stored events matching the filters, sorted by start time. */
export function searchEvents(ctx: Ctx, f: Filters): RiftEvent[] {
  const now = ctx.now();
  const playerEventIds = f.playerId
    ? new Set(playersRepo.eventsForPlayer(ctx.db, f.playerId, now).map((r) => r.event.id))
    : undefined;
  return eventsRepo.listUpcoming(ctx.db, REGION_ID, now)
    .filter((e) => matchesFilters(e, f, now, { playerEventIds }))
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id));
}

/** Event plus detail, refreshed live when the stored detail is older than the freshness window. */
export async function getEventFresh(ctx: Ctx, id: string): Promise<FreshEvent | null> {
  let event = eventsRepo.getEvent(ctx.db, id);
  if (!event) return null;
  const now = ctx.now();
  const staleMs = ctx.config.liveDetailFreshMinutes * 60_000;
  const fetched = event.detailFetchedAt;
  if (!fetched || Date.parse(now) - Date.parse(fetched) > staleMs) {
    const refresh = (async () => {
      try {
        const raw = await ctx.riot.detail(id);
        if (raw != null) {
          const d = mapDetail(raw);
          d.eventId = id;
          eventsRepo.applyDetail(ctx.db, d, ctx.now());
        }
      } catch (e) {
        log.warn({ err: (e as Error).message, eventId: id }, 'live detail refresh failed; serving stored data');
      }
    })();
    // Behind the shared rate limiter the refresh can queue; after 6 s serve stored data and let it finish.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((r) => { timer = setTimeout(r, REFRESH_TIMEOUT_MS); });
    await Promise.race([refresh, timeout]);
    clearTimeout(timer);
    event = eventsRepo.getEvent(ctx.db, id) ?? event;
  }
  return { event, detail: eventsRepo.getDetail(ctx.db, id), asOf: event.detailFetchedAt };
}

export function findPlayers(ctx: Ctx, q: string): PlayerHit[] {
  return playersRepo.searchPlayers(ctx.db, q, ctx.now());
}

export function playerEvents(ctx: Ctx, playerId: string): PlayerEvent[] {
  return playersRepo.eventsForPlayer(ctx.db, playerId, ctx.now());
}

export interface PlayerInfo { playerId: string; displayName: string; tagLine: string | null }
export function getPlayer(ctx: Ctx, playerId: string): PlayerInfo | null {
  return playersRepo.getPlayer(ctx.db, playerId);
}
