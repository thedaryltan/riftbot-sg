import { DateTime } from 'luxon';
import { SGT, toSgt } from '../time.js';
import type { Alert, AlertKind, Filters, RegPolicy, RiftEvent, UserSettings, Watch } from './types.js';

const SPOT_THROTTLE_MS = 30 * 60_000;
const HOUR_MS = 3_600_000;

export function newEventAlerts(
  watches: Watch[],
  added: RiftEvent[],
  isBaseline: (watchId: number, eventId: string) => boolean,
  matches: (e: RiftEvent, f: Filters) => boolean,
): Alert[] {
  const out: Alert[] = [];
  for (const w of watches) {
    if (w.kind !== 'new_events' || w.paused || !w.filters) continue;
    for (const e of added) {
      if (isBaseline(w.id, e.id) || !matches(e, w.filters)) continue;
      out.push({ userId: w.userId, kind: 'new_event', eventId: e.id, watchId: w.id });
    }
  }
  return out;
}

const isFullCap = (x: { registered: number; capacity: number }) => x.capacity > 0 && x.registered >= x.capacity;
const hasSpots = (x: { registered: number; capacity: number }) => x.capacity > 0 && x.registered < x.capacity;

/** Fires on full -> has spots, unless the watch fired less than 30 minutes ago. */
export function spotAlert(
  w: Watch,
  before: { registered: number; capacity: number },
  after: { registered: number; capacity: number },
  nowIso: string,
): Alert | null {
  if (w.kind !== 'spot' || w.paused || !w.eventId) return null;
  if (!isFullCap(before) || !hasSpots(after)) return null;
  if (w.lastFiredAt && Date.parse(nowIso) - Date.parse(w.lastFiredAt) < SPOT_THROTTLE_MS) return null;
  return {
    userId: w.userId, kind: 'spot_open', eventId: w.eventId, watchId: w.id,
    payload: { at: nowIso, registered: after.registered, capacity: after.capacity },
  };
}

/** Fires only on CLOSED -> OPEN. */
export function regOpenAlert(w: Watch, before: RegPolicy, after: RegPolicy): Alert | null {
  if (w.kind !== 'reg_open' || w.paused || !w.eventId) return null;
  if (before !== 'CLOSED' || after !== 'OPEN') return null;
  return { userId: w.userId, kind: 'reg_open', eventId: w.eventId, watchId: w.id };
}

/**
 * Reminders that are due now. An alert is emitted on every call while one is due and the event
 * has not started; deduplication is the caller's job (via `alertKey`).
 */
export function dueReminders(
  regs: { userId: number; event: RiftEvent; settings: UserSettings }[],
  nowIso: string,
): Alert[] {
  const now = Date.parse(nowIso);
  const out: Alert[] = [];
  for (const { userId, event, settings } of regs) {
    const start = Date.parse(event.startsAt);
    if (start <= now) continue;
    const mode = settings.reminders;
    if (mode === 'none') continue;
    if (mode === 'both' || mode === 'day') {
      // Due from 20:00 SGT the day before until 00:00 SGT on the event day, so "Tomorrow" is always true.
      // Registering later than that gets no day-before reminder (the 2-hour one still applies).
      const eventDay = toSgt(event.startsAt).startOf('day');
      const dayBefore8pm = eventDay.minus({ days: 1 }).set({ hour: 20 }).toMillis();
      if (now >= dayBefore8pm && now < eventDay.toMillis()) out.push({ userId, kind: 'reminder_day', eventId: event.id, watchId: null });
    }
    if (mode === 'both' || mode === '2h') {
      if (now >= start - 2 * HOUR_MS) out.push({ userId, kind: 'reminder_2h', eventId: event.id, watchId: null });
    }
  }
  return out;
}

/**
 * Dedupe key. Spot alerts append a 30-minute bucket so a re-arm gets a fresh key; the time comes from
 * `payload.at` (ISO), else `nowIso`, else the current clock.
 */
export function alertKey(a: Alert, nowIso?: string): string {
  const base = `${a.userId}:${a.watchId ?? '-'}:${a.eventId}:${a.kind}`;
  if (a.kind !== 'spot_open') return base;
  const at = typeof a.payload?.at === 'string' ? a.payload.at : nowIso;
  const ms = at ? Date.parse(at) : Date.now();
  return `${base}:${Math.floor(ms / SPOT_THROTTLE_MS)}`;
}

const toMin = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

export function inQuietHours(s: UserSettings, nowIso: string): boolean {
  if (!s.quiet.enabled) return false;
  const start = toMin(s.quiet.start);
  const end = toMin(s.quiet.end);
  if (start === end) return false;
  const t = DateTime.fromISO(nowIso, { zone: 'utc' }).setZone(SGT);
  const cur = t.hour * 60 + t.minute;
  return start < end ? cur >= start && cur < end : cur >= start || cur < end;
}

/**
 * Whether quiet hours may hold this kind as text in the morning summary. The 2-hour reminder is urgent;
 * the register follow-up needs its Yes/No buttons, so the time job defers it until quiet hours end.
 */
export function holdable(kind: AlertKind): boolean {
  return kind !== 'reminder_2h' && kind !== 'register_followup';
}
