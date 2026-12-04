import type { Ctx } from '../services/events.js';
import type { Alert, UserSettings } from '../domain/types.js';
import { dueReminders, inQuietHours } from '../domain/alerts.js';
import * as eventsRepo from '../db/repos/events.js';
import * as regRepo from '../db/repos/registrations.js';
import * as settingsRepo from '../db/repos/settings.js';
import { kvDelete, kvList } from '../db/repos/kv.js';
import { flushHeld, type Notifier } from './notifier.js';

const FOLLOWUP_PREFIX = 'followup:';
const FOLLOWUP_DELAY_MS = 5 * 60_000;

/** Due reminders, held-alert summaries for users whose quiet hours ended, and register follow-ups. */
export async function runTimeJob(ctx: Ctx, sink: Notifier): Promise<void> {
  const { db } = ctx;
  const now = ctx.now();
  const settings = new Map<number, UserSettings>();
  const settingsFor = (u: number) => {
    let s = settings.get(u);
    if (!s) { s = settingsRepo.getSettings(db, u); settings.set(u, s); }
    return s;
  };
  const regs = regRepo.listAllUpcoming(db, now).map((r) => ({ ...r, settings: settingsFor(r.userId) }));
  const reminders = dueReminders(regs, now);
  if (reminders.length) await sink.deliver(reminders);

  await flushHeld(ctx, sink);

  const followups: Alert[] = [];
  for (const { key, value } of kvList(db, FOLLOWUP_PREFIX)) {
    const m = /^followup:(\d+):(.+)$/.exec(key);
    const tappedAt = Date.parse(value);
    if (m && Number.isFinite(tappedAt) && Date.parse(now) - tappedAt < FOLLOWUP_DELAY_MS) continue;
    // The follow-up needs its Yes/No buttons, so it is never held as summary text: wait until quiet hours end.
    if (m && inQuietHours(settingsFor(Number(m[1])), now)) continue;
    kvDelete(db, key);
    if (!m) continue;
    const userId = Number(m[1]);
    const eventId = m[2];
    const event = eventsRepo.getEvent(db, eventId);
    if (!event || Date.parse(event.startsAt) <= Date.parse(now) || regRepo.isRegistered(db, userId, eventId)) continue;
    followups.push({ userId, kind: 'register_followup', eventId, watchId: null });
  }
  if (followups.length) await sink.deliver(followups);
}
