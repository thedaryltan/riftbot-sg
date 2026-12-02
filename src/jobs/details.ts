import type { Ctx } from '../services/events.js';
import { mapDetail } from '../riot/map.js';
import { RiotError } from '../riot/client.js';
import * as eventsRepo from '../db/repos/events.js';
import { noteRiotError } from './riotErrors.js';
import type { AlertSink } from './notifier.js';
import { log } from '../log.js';

const STOP_AFTER_FAILURES = 3;

/**
 * Fetches up to `budget` event details (never-fetched first, then stale), one request at a time.
 * Stops after 3 consecutive failures (alerting the admin when a sink is given) or on a hash error.
 */
export async function runDetails(ctx: Ctx, budget = 120, sink?: AlertSink): Promise<void> {
  const { db, config } = ctx;
  const ids = eventsRepo.eventsNeedingDetail(db, ctx.now(), config.detailNearHours, config.detailFarHours, budget);
  let streak = 0;
  let ok = 0;
  for (const id of ids) {
    try {
      const raw = await ctx.riot.detail(id);
      streak = 0;
      if (raw == null) {
        log.warn({ eventId: id }, 'detail not found');
        continue;
      }
      const d = mapDetail(raw);
      d.eventId = id;
      eventsRepo.applyDetail(db, d, ctx.now());
      ok++;
    } catch (e) {
      noteRiotError(db, e, ctx.now());
      streak++;
      log.warn({ err: (e as Error).message, eventId: id }, 'detail fetch failed');
      if (streak >= STOP_AFTER_FAILURES) {
        await sink?.admin('details', `Detail fetch failed ${streak} times in a row: ${(e as Error).message}`);
        return;
      }
      if (e instanceof RiotError && e.kind === 'hash') return;
    }
  }
  if (ok > 0) await sink?.adminRecovered('details');
}
