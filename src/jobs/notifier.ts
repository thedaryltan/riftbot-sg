import type { Ctx } from '../services/events.js';
import type { Alert, RiftEvent } from '../domain/types.js';
import { alertKey, holdable, inQuietHours } from '../domain/alerts.js';
import { summarizeFilters } from '../domain/filters.js';
import * as alertsRepo from '../db/repos/alerts.js';
import * as eventsRepo from '../db/repos/events.js';
import * as settingsRepo from '../db/repos/settings.js';
import * as storesRepo from '../db/repos/stores.js';
import * as watchRepo from '../db/repos/watches.js';
import { formatSgt } from '../time.js';
import { log } from '../log.js';

export type Send<K = unknown> = (tgId: number, text: string, keyboard?: K) => Promise<void>;
export interface Rendered<K = unknown> { text: string; keyboard?: K }

/** Turns alerts into messages. Task 12 injects the real renderers; `plainRenderer` is the stand-in. */
export interface RenderOpts {
  /** The text goes into the held summary, which may be read on a later day: avoid relative dates. */
  held?: boolean;
}

export interface AlertRenderer<K = unknown> {
  alert(a: Alert, e: RiftEvent, opts?: RenderOpts): Rendered<K>;
  /** All `new_event` alerts for one user from one delivery; `events` is unique and sorted by start time. */
  newEventBatch(alerts: Alert[], events: RiftEvent[], watchName: string): Rendered<K>;
}

export interface AlertSink {
  deliver(alerts: Alert[]): Promise<void>;
  admin(issue: string, message: string): Promise<void>;
  adminRecovered(issue: string): Promise<void>;
}

/** The sink plus the held-summary delivery `flushHeld` needs. */
export interface Notifier extends AlertSink {
  sendHeld(userId: number, texts: string[]): Promise<void>;
}

export type PlainKeyboard = { text: string; data?: string; url?: string }[][];

const MAX_TEXT = 4096;
const BATCH_LIST = 10;
const ADMIN_THROTTLE_MS = 3600_000;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const FIELD_LABEL: Record<string, string> = { startsAt: 'time', address: 'location', storeId: 'store' };
const openBtn = (e: RiftEvent): PlainKeyboard => [[{ text: 'Open event', data: `e:${e.id}` }]];

const time12 = (iso: string) => formatSgt(iso, 'h:mma').replace(/[AP]M$/, (m) => m.toLowerCase());

/**
 * Day-before reminder text, e.g. "⏰ Tomorrow (Sat 19 Dec): Cup at 6:00pm". `name` must already be escaped
 * for the target parse mode. Held text drops "Tomorrow", since the summary can arrive on the event day.
 */
export function dayReminderText(name: string, startsAt: string, held = false): string {
  const day = formatSgt(startsAt, 'ccc d LLL');
  return `⏰ ${held ? day : `Tomorrow (${day})`}: ${name} at ${time12(startsAt)}`;
}

export const plainRenderer: AlertRenderer<PlainKeyboard> = {
  alert(a, e, opts) {
    const name = clip(e.name, 120);
    switch (a.kind) {
      case 'spot_open': {
        const reg = typeof a.payload?.registered === 'number' ? a.payload.registered : e.registered;
        const cap = typeof a.payload?.capacity === 'number' ? a.payload.capacity : e.capacity;
        return { text: `🎟 A spot opened: ${name} (${reg}/${cap})`, keyboard: openBtn(e) };
      }
      case 'reg_open':
        return { text: `🔓 Registration is now open: ${name}`, keyboard: openBtn(e) };
      case 'event_changed': {
        const fields = Array.isArray(a.payload?.fields) ? (a.payload.fields as string[]) : [];
        const what = fields.map((f) => FIELD_LABEL[f] ?? f).join(', ') || 'details';
        return { text: `⚠️ ${name} changed: ${what}\nNow: ${formatSgt(e.startsAt)} at ${e.storeName}`, keyboard: openBtn(e) };
      }
      case 'event_missing':
        return { text: `⚠️ ${name} is no longer listed — it may be cancelled`, keyboard: openBtn(e) };
      case 'reminder_day':
        return { text: dayReminderText(name, e.startsAt, opts?.held), keyboard: openBtn(e) };
      case 'reminder_2h':
        return { text: `⏰ In 2 hours: ${name} at ${e.storeName}`, keyboard: openBtn(e) };
      case 'register_followup':
        return {
          text: `Did you register for ${name}?`,
          keyboard: [[{ text: 'Yes', data: `e:reg:${e.id}` }, { text: 'No', data: `e:noreg:${e.id}` }]],
        };
      case 'new_event':
        return plainRenderer.newEventBatch([a], [e], 'your watch');
    }
  },
  newEventBatch(alerts, events, watchName) {
    const lines = events.slice(0, BATCH_LIST).map((e) => `• ${formatSgt(e.startsAt)} · ${clip(e.name, 80)} · ${clip(e.storeName, 40)}`);
    if (events.length > BATCH_LIST) lines.push(`and ${events.length - BATCH_LIST} more`);
    const watchIds = [...new Set(alerts.map((a) => a.watchId))];
    const seeAll = watchIds.length === 1 && watchIds[0] != null ? `w:res:${watchIds[0]}` : 'w';
    return {
      text: clip(`🆕 New events for “${clip(watchName, 60)}”\n${lines.join('\n')}`, MAX_TEXT),
      keyboard: [[{ text: 'See all', data: seeAll }]],
    };
  },
};

interface Outgoing<K> { keys: string[]; rendered: Rendered<K>; hold: boolean }

export function createNotifier<K = PlainKeyboard>(
  ctx: Ctx,
  send: Send<K>,
  render: AlertRenderer<K> = plainRenderer as unknown as AlertRenderer<K>,
): Notifier {
  const { db } = ctx;

  const watchName = (userId: number, alerts: Alert[]): string => {
    const ids = [...new Set(alerts.map((a) => a.watchId).filter((x): x is number => x != null))];
    if (ids.length > 1) return `${ids.length} watches`;
    const w = ids.length ? watchRepo.listWatches(db, userId).find((x) => x.id === ids[0]) : undefined;
    if (!w) return 'your watch';
    if (w.name) return w.name;
    if (!w.filters) return 'your watch';
    const names = new Map((w.filters.storeIds ?? []).map((id) => [id, storesRepo.getStore(db, id)?.name ?? id] as [string, string]));
    return summarizeFilters(w.filters, names);
  };

  const deliverUser = async (userId: number, items: { a: Alert; key: string; e: RiftEvent }[], nowIso: string) => {
    const settings = settingsRepo.getSettings(db, userId);
    if (settings.alertsPaused) return;
    const quiet = inQuietHours(settings, nowIso);
    const out: Outgoing<K>[] = [];
    const fresh = items.filter((i) => i.a.kind === 'new_event');
    if (fresh.length) {
      const events = [...new Map(fresh.map((i) => [i.e.id, i.e])).values()]
        .sort((x, y) => x.startsAt.localeCompare(y.startsAt) || x.id.localeCompare(y.id));
      const alerts = fresh.map((i) => i.a);
      out.push({ keys: fresh.map((i) => i.key), rendered: render.newEventBatch(alerts, events, watchName(userId, alerts)), hold: quiet && holdable('new_event') });
    }
    for (const i of items) {
      if (i.a.kind === 'new_event') continue;
      const hold = quiet && holdable(i.a.kind);
      out.push({ keys: [i.key], rendered: render.alert(i.a, i.e, { held: hold }), hold });
    }
    for (const o of out) {
      try {
        if (o.hold) alertsRepo.queueHeld(db, userId, o.rendered.text);
        else await send(userId, o.rendered.text, o.rendered.keyboard);
        for (const k of o.keys) alertsRepo.recordSent(db, k, nowIso);
      } catch (e) {
        log.warn({ err: (e as Error).message, userId }, 'alert delivery failed');
      }
    }
  };

  const toAdmin = (text: string) => send(ctx.config.adminTelegramId, text);

  return {
    async deliver(alerts) {
      const nowIso = ctx.now();
      const byUser = new Map<number, { a: Alert; key: string; e: RiftEvent }[]>();
      const seen = new Set<string>();
      for (const a of alerts) {
        const key = alertKey(a, nowIso);
        if (seen.has(key) || alertsRepo.wasSent(db, key)) continue;
        seen.add(key);
        const e = eventsRepo.getEvent(db, a.eventId);
        if (!e) { log.warn({ eventId: a.eventId, kind: a.kind }, 'alert for unknown event dropped'); continue; }
        const list = byUser.get(a.userId) ?? [];
        list.push({ a, key, e });
        byUser.set(a.userId, list);
      }
      for (const [userId, items] of byUser) await deliverUser(userId, items, nowIso);
    },

    async admin(issue, message) {
      const nowIso = ctx.now();
      const last = alertsRepo.adminLastSent(db, issue);
      if (last && Date.parse(nowIso) - Date.parse(last) < ADMIN_THROTTLE_MS) return;
      try {
        await toAdmin(clip(`⚠️ ${message}`, MAX_TEXT));
        alertsRepo.adminMarkSent(db, issue, nowIso);
      } catch (e) {
        log.warn({ err: (e as Error).message, issue }, 'admin alert failed');
      }
    },

    async adminRecovered(issue) {
      if (!alertsRepo.adminLastSent(db, issue)) return;
      try {
        await toAdmin(`✅ Recovered: ${issue}`);
        alertsRepo.adminClear(db, issue);
      } catch (e) {
        log.warn({ err: (e as Error).message, issue }, 'admin recovery alert failed');
      }
    },

    async sendHeld(userId, texts) {
      await send(userId, clip(`🌙 While quiet hours were on:\n\n${texts.join('\n\n')}`, MAX_TEXT));
    },
  };
}

/** Sends each user's held alerts as one summary once their quiet hours are over. Paused users' held alerts are dropped. */
export async function flushHeld(ctx: Ctx, sink: Notifier): Promise<void> {
  const nowIso = ctx.now();
  for (const userId of alertsRepo.usersWithHeld(ctx.db)) {
    const s = settingsRepo.getSettings(ctx.db, userId);
    if (!s.alertsPaused && inQuietHours(s, nowIso)) continue;
    const texts = alertsRepo.takeHeld(ctx.db, userId);
    if (s.alertsPaused || !texts.length) continue;
    try {
      await sink.sendHeld(userId, texts);
    } catch (e) {
      log.warn({ err: (e as Error).message, userId }, 'held summary failed; re-queued');
      for (const t of texts) alertsRepo.queueHeld(ctx.db, userId, t);
    }
  }
}
