import type { Ctx } from '../services/events.js';
import type { Alert, Watch } from '../domain/types.js';
import { regOpenAlert, spotAlert } from '../domain/alerts.js';
import { mapDetail } from '../riot/map.js';
import * as eventsRepo from '../db/repos/events.js';
import * as watchRepo from '../db/repos/watches.js';
import { noteRiotError } from './riotErrors.js';
import type { AlertSink } from './notifier.js';
import { log } from '../log.js';

type Counts = { registered: number; capacity: number };

/**
 * Counts this job saw at its last check of each event, per ctx. The sweep, the detail job and the
 * detail screen also update the stored counts, so comparing against the DB could miss a full -> free
 * transition; comparing against our own last observation does not.
 */
const observed = new WeakMap<object, Map<string, Counts>>();
/** A spot watch that has never fired was created on a full event. */
const FULL: Counts = { registered: 1, capacity: 1 };

/**
 * One detail request per distinct event under an active spot or reg_open watch, sequentially.
 * Ends watches whose event has started or vanished, and reg_open watches once they fire.
 */
export async function runWatchCheck(ctx: Ctx, sink: AlertSink): Promise<void> {
  const { db } = ctx;
  const seen = observed.get(ctx) ?? new Map<string, Counts>();
  observed.set(ctx, seen);

  const byEvent = new Map<string, Watch[]>();
  for (const w of [...watchRepo.listActiveWatches(db, 'spot'), ...watchRepo.listActiveWatches(db, 'reg_open')]) {
    if (!w.eventId) { watchRepo.deleteById(db, w.id); continue; }
    byEvent.set(w.eventId, [...(byEvent.get(w.eventId) ?? []), w]);
  }
  for (const id of seen.keys()) if (!byEvent.has(id)) seen.delete(id);

  for (const [eventId, watches] of byEvent) {
    const event = eventsRepo.getEvent(db, eventId);
    if (!event || Date.parse(event.startsAt) <= Date.parse(ctx.now())) {
      for (const w of watches) watchRepo.deleteById(db, w.id);
      seen.delete(eventId);
      continue;
    }
    let raw: unknown;
    try {
      raw = await ctx.riot.detail(eventId);
    } catch (e) {
      noteRiotError(db, e, ctx.now());
      log.warn({ err: (e as Error).message, eventId }, 'watch check detail failed');
      continue;
    }
    if (raw == null) continue;
    const now = ctx.now();
    const d = mapDetail(raw);
    d.eventId = eventId;
    eventsRepo.applyDetail(db, d, now);
    const after: Counts = { registered: d.registered, capacity: d.capacity };
    const last = seen.get(eventId);
    seen.set(eventId, after);

    const alerts: Alert[] = [];
    for (const w of watches) {
      if (w.kind === 'spot') {
        const before = last ?? (w.lastFiredAt ? { registered: event.registered, capacity: event.capacity } : FULL);
        const a = spotAlert(w, before, after, now);
        if (a) { alerts.push(a); watchRepo.touchFired(db, w.id, now); }
      } else {
        // An armed reg_open watch means registration was last known CLOSED; it fires once a check sees OPEN.
        const a = regOpenAlert(w, 'CLOSED', d.regPolicy);
        if (a) { alerts.push(a); watchRepo.deleteById(db, w.id); }
      }
    }
    if (alerts.length) await sink.deliver(alerts);
  }
}
