import type { Ctx } from '../services/events.js';
import type { Alert, Watch } from '../domain/types.js';
import { regOpenAlert, spotAlert } from '../domain/alerts.js';
import { mapDetail } from '../riot/map.js';
import { isFull } from '../domain/filters.js';
import * as eventsRepo from '../db/repos/events.js';
import * as watchRepo from '../db/repos/watches.js';
import { noteRiotError } from './riotErrors.js';
import type { AlertSink } from './notifier.js';
import { log } from '../log.js';

/**
 * Per spot watch, per ctx: true while the watch is armed, meaning it has seen the event full since its
 * last fire (or has never fired). An armed watch fires as soon as a check sees spots and the 30-min
 * throttle allows, so a free-up suppressed by the throttle still fires once the window has passed.
 * This is kept apart from the stored counts because the sweep, the detail job and the detail screen
 * overwrite those, which would swallow a full -> free transition.
 */
const armedState = new WeakMap<object, Map<number, boolean>>();
/** Stand-in "before" for spotAlert: full. */
const FULL = { registered: 1, capacity: 1 };

/**
 * One detail request per distinct event under an active spot or reg_open watch, sequentially.
 * Ends watches whose event has started or vanished, and reg_open watches once they fire.
 */
export async function runWatchCheck(ctx: Ctx, sink: AlertSink): Promise<void> {
  const { db } = ctx;
  const armed = armedState.get(ctx) ?? new Map<number, boolean>();
  armedState.set(ctx, armed);

  const byEvent = new Map<string, Watch[]>();
  for (const w of [...watchRepo.listActiveWatches(db, 'spot'), ...watchRepo.listActiveWatches(db, 'reg_open')]) {
    if (!w.eventId) { watchRepo.deleteById(db, w.id); continue; }
    byEvent.set(w.eventId, [...(byEvent.get(w.eventId) ?? []), w]);
  }
  const active = new Set([...byEvent.values()].flat().map((w) => w.id));
  for (const id of armed.keys()) if (!active.has(id)) armed.delete(id);

  for (const [eventId, watches] of byEvent) {
    const event = eventsRepo.getEvent(db, eventId);
    if (!event || Date.parse(event.startsAt) <= Date.parse(ctx.now())) {
      for (const w of watches) { watchRepo.deleteById(db, w.id); armed.delete(w.id); }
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
    const after = { registered: d.registered, capacity: d.capacity };

    const alerts: Alert[] = [];
    for (const w of watches) {
      if (w.kind === 'spot') {
        // No state (first check, or after a restart): a never-fired watch was created on a full event;
        // otherwise fall back to the stored counts from before this check.
        const isArmed = armed.get(w.id) ?? (w.lastFiredAt ? isFull(event) : true);
        if (isFull(after)) { armed.set(w.id, true); continue; }
        if (!isArmed) { armed.set(w.id, false); continue; }
        const a = spotAlert(w, FULL, after, now); // null while throttled: stays armed
        if (a) { alerts.push(a); watchRepo.touchFired(db, w.id, now); armed.set(w.id, false); }
        else armed.set(w.id, true);
      } else {
        // An armed reg_open watch means registration was last known CLOSED; it fires once a check sees OPEN.
        const a = regOpenAlert(w, 'CLOSED', d.regPolicy);
        if (a) { alerts.push(a); watchRepo.deleteById(db, w.id); }
      }
    }
    if (alerts.length) await sink.deliver(alerts);
  }
}
