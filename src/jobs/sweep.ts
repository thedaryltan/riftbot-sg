import type { Ctx } from '../services/events.js';
import { REGION_ID } from '../services/events.js';
import type { Alert, RiftEvent, Store } from '../domain/types.js';
import { classifyCountry } from '../domain/area.js';
import { diffSweep } from '../domain/diff.js';
import { newEventAlerts } from '../domain/alerts.js';
import { matchesFilters } from '../domain/filters.js';
import { mapSearchNode } from '../riot/map.js';
import * as eventsRepo from '../db/repos/events.js';
import * as storesRepo from '../db/repos/stores.js';
import * as watchRepo from '../db/repos/watches.js';
import * as regRepo from '../db/repos/registrations.js';
import { getRegion } from '../db/repos/regions.js';
import { kvGet, kvSet } from '../db/repos/kv.js';
import { noteRiotError } from './riotErrors.js';
import type { AlertSink } from './notifier.js';
import { log } from '../log.js';

const MAX_PAGES = 200;
const FAIL_ALERT_AFTER = 3;

export interface SweepOpts { fetch?: typeof fetch }

/**
 * Pages through the region search until hasNextPage=false, stores what it saw and sends new-event,
 * change and missing alerts. Only a sweep that reached the last page with every node mapped counts
 * as complete; anything else never marks or confirms events missing. Never throws.
 */
export async function runSweep(ctx: Ctx, sink: AlertSink, opts: SweepOpts = {}): Promise<void> {
  const { db } = ctx;
  const now = ctx.now();
  const swept = new Map<string, RiftEvent>();
  const stores = new Map<string, Store>();
  const raws: Record<string, unknown> = {};
  let pages = 0;
  let unmappable = 0;
  let failure: unknown = null;

  try {
    const region = getRegion(db, REGION_ID);
    if (!region) throw new Error(`region ${REGION_ID} not seeded`);
    let after: string | null = null;
    for (;;) {
      if (pages >= MAX_PAGES) throw new Error(`more than ${MAX_PAGES} pages`);
      const page = await ctx.riot.searchPage(region, after);
      pages++;
      for (const node of page.nodes) {
        try {
          const { event, store } = mapSearchNode(node, REGION_ID);
          event.country = classifyCountry(event);
          swept.set(event.id, event);
          stores.set(store.id, store);
          raws[event.id] = node;
        } catch (e) {
          unmappable++;
          log.warn({ err: (e as Error).message, node: JSON.stringify(node).slice(0, 500) }, 'unmappable search node; sweep incomplete');
        }
      }
      if (!page.hasNextPage) break;
      if (!page.endCursor) throw new Error('hasNextPage without endCursor');
      after = page.endCursor;
    }
  } catch (e) {
    failure = e;
    noteRiotError(db, e, now);
    log.warn({ err: (e as Error).message, pages }, 'sweep failed');
  }

  const complete = failure === null && unmappable === 0;
  const firstSuccess = kvGet(db, 'sweep:lastSuccessAt') === null;
  const next = [...swept.values()];
  const { events: prev, missing } = eventsRepo.listFutureForDiff(db, REGION_ID, now);
  const diff = diffSweep(prev, next, complete, missing, now);

  db.transaction(() => {
    storesRepo.upsertStores(db, [...stores.values()]);
    eventsRepo.upsertEvents(db, next, now, raws);
    eventsRepo.markMissing(db, diff.newlyMissing, now);
  })();

  const alerts: Alert[] = [];
  const newWatches = watchRepo.listActiveWatches(db, 'new_events');
  if (firstSuccess) {
    // Until the first successful sweep, everything seen is baseline: no flood of "new" events.
    for (const w of newWatches) watchRepo.addBaseline(db, w.id, next.map((e) => e.id));
  } else {
    alerts.push(...newEventAlerts(newWatches, diff.added, (wid, eid) => watchRepo.isBaseline(db, wid, eid), (e, f) => matchesFilters(e, f, now)));
  }
  for (const c of diff.changed) {
    for (const userId of regRepo.usersRegisteredFor(db, c.after.id)) {
      alerts.push({ userId, kind: 'event_changed', eventId: c.after.id, watchId: null, payload: { fields: c.fields } });
    }
  }
  for (const id of diff.confirmedMissing) {
    for (const userId of regRepo.usersRegisteredFor(db, id)) {
      alerts.push({ userId, kind: 'event_missing', eventId: id, watchId: null });
    }
  }

  if (failure) {
    const streak = Number(kvGet(db, 'sweep:failStreak') ?? '0') + 1;
    const error = (failure as Error).message ?? String(failure);
    kvSet(db, 'sweep:failStreak', String(streak));
    kvSet(db, 'sweep:lastStatus', JSON.stringify({ at: now, ok: false, complete: false, pages, events: swept.size, error }));
    if (streak >= FAIL_ALERT_AFTER) await sink.admin('sweep', `Sweep failed ${streak} times in a row: ${error}`);
  } else {
    kvSet(db, 'sweep:lastSuccessAt', now);
    kvSet(db, 'sweep:failStreak', '0');
    kvSet(db, 'sweep:lastStatus', JSON.stringify({
      at: now, ok: true, complete, pages, events: swept.size,
      ...(unmappable ? { error: `${unmappable} unmappable node(s)` } : {}),
    }));
    await sink.adminRecovered('sweep');
  }

  if (alerts.length) {
    try { await sink.deliver(alerts); } catch (e) { log.error({ err: (e as Error).message }, 'sweep alert delivery failed'); }
  }

  if (!failure && ctx.config.healthcheckUrl) {
    try {
      await (opts.fetch ?? fetch)(ctx.config.healthcheckUrl, { signal: AbortSignal.timeout(10_000) });
    } catch (e) {
      log.warn({ err: (e as Error).message }, 'healthcheck ping failed');
    }
  }
}
