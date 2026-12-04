import type { Ctx } from '../services/events.js';
import type { AlertSink } from './notifier.js';
import { cardSyncDue, syncCards, type FetchText } from '../services/cards.js';

/** Hourly tick: syncs the official card gallery when it is due (weekly). Alerts the admin on failure. */
export async function runCardSync(ctx: Ctx, sink: Pick<AlertSink, 'admin' | 'adminRecovered'>, fetchText?: FetchText): Promise<void> {
  if (!cardSyncDue(ctx)) return;
  const r = await syncCards(ctx, fetchText);
  if (r.ok) await sink.adminRecovered('cards');
  else await sink.admin('cards', `Card gallery sync failed: ${r.error}. Ask a Judge keeps the cards from the last good sync.`);
}
