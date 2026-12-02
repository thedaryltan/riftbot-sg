import * as regRepo from '../db/repos/registrations.js';
import * as watchRepo from '../db/repos/watches.js';
import * as eventsRepo from '../db/repos/events.js';
import type { RiftEvent } from '../domain/types.js';
import type { Ctx } from './events.js';

const HIDE_AFTER_MS = 6 * 3600_000;

/** Marks the user as registered and drops their spot watch(es) on that event. False if the event is unknown. */
export function markRegistered(ctx: Ctx, userId: number, eventId: string): boolean {
  if (!eventsRepo.getEvent(ctx.db, eventId)) return false;
  ctx.db.transaction(() => {
    regRepo.mark(ctx.db, userId, eventId);
    for (const w of watchRepo.listWatches(ctx.db, userId)) {
      if (w.kind === 'spot' && w.eventId === eventId) watchRepo.deleteWatch(ctx.db, userId, w.id);
    }
  })();
  return true;
}

export function unmarkRegistered(ctx: Ctx, userId: number, eventId: string): void {
  regRepo.unmark(ctx.db, userId, eventId);
}

/** The user's registered events, hiding those that started more than 6 h ago. */
export function myEvents(ctx: Ctx, userId: number): RiftEvent[] {
  return regRepo.listForUser(ctx.db, userId, new Date(Date.parse(ctx.now()) - HIDE_AFTER_MS).toISOString());
}
