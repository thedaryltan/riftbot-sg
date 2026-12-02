import * as watchRepo from '../db/repos/watches.js';
import * as eventsRepo from '../db/repos/events.js';
import { isFull } from '../domain/filters.js';
import { DEFAULT_FILTERS, type Filters, type Watch, type WatchKind } from '../domain/types.js';
import { REGION_ID, type Ctx } from './events.js';

export interface WatchSpec { kind: WatchKind; filters?: Filters; eventId?: string; name?: string }
export type CreateWatchResult = { ok: true; watch: Watch } | { ok: false; reason: 'limit' | 'invalid' };
export type ResumeWatchResult = { ok: true } | { ok: false; reason: 'limit' | 'not_found' };

export function createWatch(ctx: Ctx, userId: number, spec: WatchSpec): CreateWatchResult {
  let filters: Filters | null = null;
  let eventId: string | null = null;
  if (spec.kind === 'new_events') {
    // Player watches are out of scope (spec §2): the sweep has no registrant data for new events.
    if (spec.filters?.playerId) return { ok: false, reason: 'invalid' };
    // A watch checks each new event once, when it first appears, so a search window would hide
    // events that are announced early. Watches always cover every upcoming date.
    filters = { ...(spec.filters ?? DEFAULT_FILTERS), when: { preset: 'all' } };
  } else {
    const event = spec.eventId ? eventsRepo.getEvent(ctx.db, spec.eventId) : null;
    if (!event) return { ok: false, reason: 'invalid' };
    if (spec.kind === 'spot' && !isFull(event)) return { ok: false, reason: 'invalid' };
    if (spec.kind === 'reg_open' && event.regPolicy !== 'CLOSED') return { ok: false, reason: 'invalid' };
    eventId = event.id;
  }
  if (watchRepo.countActive(ctx.db, userId) >= ctx.config.maxWatches) return { ok: false, reason: 'limit' };
  const now = ctx.now();
  const watch = ctx.db.transaction(() => {
    const w = watchRepo.createWatch(ctx.db, { userId, kind: spec.kind, name: spec.name ?? null, filters, eventId, paused: false }, now);
    if (spec.kind === 'new_events') {
      watchRepo.addBaseline(ctx.db, w.id, eventsRepo.listUpcoming(ctx.db, REGION_ID, now).map((e) => e.id));
    }
    return w;
  })();
  return { ok: true, watch };
}

export function pauseWatch(ctx: Ctx, userId: number, watchId: number): boolean {
  return watchRepo.setPaused(ctx.db, userId, watchId, true);
}

/** Resuming counts against maxWatches, since paused watches are not counted. */
export function resumeWatch(ctx: Ctx, userId: number, watchId: number): ResumeWatchResult {
  const w = watchRepo.listWatches(ctx.db, userId).find((x) => x.id === watchId);
  if (!w) return { ok: false, reason: 'not_found' };
  if (!w.paused) return { ok: true };
  if (watchRepo.countActive(ctx.db, userId) >= ctx.config.maxWatches) return { ok: false, reason: 'limit' };
  watchRepo.setPaused(ctx.db, userId, watchId, false);
  return { ok: true };
}

export function deleteWatch(ctx: Ctx, userId: number, watchId: number): boolean {
  return watchRepo.deleteWatch(ctx.db, userId, watchId);
}

export function listWatches(ctx: Ctx, userId: number): Watch[] {
  return watchRepo.listWatches(ctx.db, userId);
}
