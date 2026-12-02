import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { DateTime } from 'luxon';
import { betaZodTool } from '@anthropic-ai/sdk/helpers/beta/zod';
import { SGT } from '../time.js';
import { badges, isFull, summarizeFilters } from '../domain/filters.js';
import { DEFAULT_FILTERS, type Filters, type RiftEvent, type UserSettings, type Watch, type When } from '../domain/types.js';
import * as eventsRepo from '../db/repos/events.js';
import * as storesRepo from '../db/repos/stores.js';
import { REGION_ID, findPlayers, getEventFresh, searchEvents, type Ctx } from '../services/events.js';
import { createWatch, deleteWatch, listWatches, pauseWatch, type WatchSpec } from '../services/watches.js';
import { addFavourite, listFavourites, removeFavourite } from '../services/favourites.js';
import { markRegistered, myEvents, unmarkRegistered } from '../services/registrations.js';
import { getSettings, updateSettings } from '../services/settings.js';
import { FORMATS, PLAYER_FORMATS, TYPES } from '../bot/screens/find.js';
import { codeLabel, eventTime, feeLabel, playerName } from '../bot/screens/results.js';
import { sortRegistrants } from '../bot/screens/players.js';
import { eventUrl } from '../bot/screens/event.js';

/** A change the model proposed. Nothing happens until the user taps ✅ Confirm (see `applyPending`). */
export type PendingAction = { id: string; summary: string } & (
  | { kind: 'create_watch'; args: WatchSpec }
  | { kind: 'delete_watch' | 'pause_watch'; args: { watchId: number } }
  | { kind: 'add_favourite' | 'remove_favourite'; args: { storeId: string } }
  | { kind: 'mark_registered' | 'unmark_registered'; args: { eventId: string } }
  | { kind: 'update_settings'; args: Partial<UserSettings> }
);
type NewPending = PendingAction extends infer P ? (P extends PendingAction ? Omit<P, 'id'> : never) : never;

export interface ToolOut { pending: PendingAction[]; shownEvents: string[] }

const MAX_EVENTS = 20;
const MAX_SHOWN = 5;
const MAX_PENDING = 5;
const MAX_LIST = 20;
const MAX_PLAYERS = 40;
const MAX_DESC = 1500;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const json = (v: unknown) => JSON.stringify(v);

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('A date in Singapore time, YYYY-MM-DD');
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).describe('HH:MM, 24-hour, Singapore time');

export const filterSchema = z.object({
  types: z.array(z.enum(TYPES as [string, ...string[]])).optional().describe('Event types (any of). Omit for all types.'),
  formats: z.array(z.enum(FORMATS as [string, ...string[]])).optional().describe('Game formats (any of). Omit for all.'),
  playerFormats: z.array(z.enum(PLAYER_FORMATS as [string, ...string[]])).optional().describe('1v1 or 2v2. Omit for both.'),
  when: z.union([
    z.enum(['today', 'weekend', '7d', '14d', 'all']),
    z.object({ from: date, to: date }).describe('Inclusive date range in Singapore time'),
  ]).optional().describe('Time window, starting now. Default 14d. "weekend" is the coming (or current) Saturday and Sunday.'),
  reg: z.enum(['open', 'closed', 'any']).optional()
    .describe('Registration policy. open = registration open (unknown counts as open); closed = organiser closed it (join via the description). Independent of spots. Default any.'),
  spots: z.enum(['has', 'full', 'any']).optional()
    .describe('has = registered < capacity; full = registered >= capacity. Counts only, independent of reg. Default any.'),
  waitlistOnly: z.boolean().optional().describe('Only events that have a waitlist'),
  maxRegistered: z.number().int().min(0).optional()
    .describe('Inclusive upper bound on registered players: events with at most this many registered. "Fewer than 8" means 7.'),
  minSpotsLeft: z.number().int().min(1).optional().describe('At least this many open spots (capacity - registered)'),
  maxFee: z.number().min(0).optional().describe('Maximum entry fee in the event currency major units (15 = SGD 15). Free events always pass.'),
  freeOnly: z.boolean().optional().describe('Only free events'),
  storeIds: z.array(z.string()).optional().describe('Store ids from find_stores or list_favourites'),
  area: z.enum(['SG', 'SG_MY']).optional().describe("SG = Singapore; SG_MY = Singapore plus Johor. Default: the user's setting."),
  text: z.string().min(1).optional().describe('Case-insensitive text in the event name, store name or address'),
  player: z.string().min(1).optional().describe('Only events where this player is registered or waitlisted: a display name or name#tag'),
});
type FilterInput = z.infer<typeof filterSchema>;

function dayBounds(from: string, to: string): { from: string; to: string } {
  const f = DateTime.fromISO(from, { zone: SGT });
  const t = DateTime.fromISO(to, { zone: SGT });
  if (!f.isValid || !t.isValid) throw new Error('Invalid date');
  if (t < f) throw new Error('"to" is before "from"');
  return { from: f.startOf('day').toUTC().toISO()!, to: t.endOf('day').toUTC().toISO()! };
}

/** Tool filter input → domain Filters. Returns an error string the model can act on when the player is ambiguous. */
function toFilters(ctx: Ctx, userId: number, input: FilterInput): Filters | string {
  const when: When = input.when == null ? DEFAULT_FILTERS.when
    : typeof input.when === 'string' ? { preset: input.when } : dayBounds(input.when.from, input.when.to);
  const f: Filters = {
    when,
    reg: input.reg ?? 'any',
    spots: input.spots ?? 'any',
    area: input.area ?? getSettings(ctx, userId).defaultArea,
  };
  if (input.types?.length) f.types = input.types;
  if (input.formats?.length) f.formats = input.formats;
  if (input.playerFormats?.length) f.playerFormats = input.playerFormats;
  if (input.waitlistOnly) f.waitlistOnly = true;
  if (input.maxRegistered != null) f.maxRegistered = input.maxRegistered;
  if (input.minSpotsLeft != null) f.minSpotsLeft = input.minSpotsLeft;
  if (input.maxFee != null) f.maxFeeMinor = Math.round(input.maxFee * 100);
  if (input.freeOnly) f.freeOnly = true;
  if (input.storeIds?.length) f.storeIds = input.storeIds;
  if (input.text) f.text = input.text;
  if (input.player) {
    const q = input.player.toLowerCase();
    const hits = findPlayers(ctx, input.player);
    const exact = hits.filter((h) => h.displayName.toLowerCase() === q || playerName(h).toLowerCase() === q);
    const pick = exact.length === 1 ? exact[0] : hits.length === 1 ? hits[0] : undefined;
    if (!pick) {
      if (hits.length === 0) return `No player matches "${input.player}".`;
      return `Several players match "${input.player}": ${json(hits.slice(0, MAX_LIST).map((h) => playerName(h)))}. Ask the user which one, or pass player as name#tag.`;
    }
    f.playerId = pick.playerId;
  }
  return f;
}

function compactEvent(e: RiftEvent) {
  return {
    id: e.id, name: e.name, start: eventTime(e.startsAt), store: e.storeName,
    registered: e.registered, capacity: e.capacity, waitlisted: e.waitlisted, badges: badges(e), fee: feeLabel(e),
  };
}

function storeNameMap(ctx: Ctx): Map<string, string> {
  return new Map(storesRepo.listStores(ctx.db, REGION_ID).map((s) => [s.id, s.name] as const));
}

function describeWatch(ctx: Ctx, w: Pick<Watch, 'kind' | 'name' | 'filters' | 'eventId'>): string {
  const base = w.kind === 'new_events'
    ? `new events: ${w.filters ? summarizeFilters(w.filters, storeNameMap(ctx)) : 'any event'}`
    : `${w.kind === 'spot' ? 'a spot opening' : 'registration opening'} for ${(w.eventId && eventsRepo.getEvent(ctx.db, w.eventId)?.name) || w.eventId}`;
  return w.name ? `“${w.name}” (${base})` : base;
}

function eventLabel(e: RiftEvent): string {
  return `${e.name} (${eventTime(e.startsAt)}, ${e.storeName})`;
}

const HELP: Record<string, string> = {
  general: 'Riftbound SG finds Singapore Riftbound events from playriftbound.com. Use the menu (/start) for 🔎 Find events, 🗓 My events, 🏪 Stores, 🔔 My watches and ⚙️ Settings, or ask the assistant in plain words.',
  filters: 'Filters: type, format, 1v1/2v2, when (today, weekend, 7/14 days, dates), registration (open/closed), spots (has spots/full), waitlist, size (at most N registered, or at least N spots left), fee (free or a maximum), stores, area (Singapore, or + Johor), text and player. Registration and spots are independent: a closed event can have spots (contact the organiser) and a full event can be open.',
  watches: 'Watches alert you: 🆕 new events matching filters, 🎟 a spot opening in a full event, 🔓 registration opening on a closed event. Up to 25 active watches; pause or delete them under 🔔 My watches.',
  reminders: 'Reminders for events you marked as registered: the day before at 20:00 and 2 hours before (or either, or none) — set under ⚙️ Settings. Quiet hours hold alerts overnight.',
  registration: 'Register on playriftbound.com (the event has an "Open on playriftbound" button), then mark it as registered here to get reminders. Closed events take sign-ups another way: check the description.',
};

/** The assistant's tools (spec §6.8). Read tools run now; write tools only record a PendingAction in `out`. */
export function buildTools(ctx: Ctx, userId: number, out: ToolOut) {
  const show = (ids: string[], replace: boolean) => {
    if (replace) out.shownEvents.splice(0, out.shownEvents.length);
    for (const id of ids) if (!out.shownEvents.includes(id)) out.shownEvents.push(id);
    out.shownEvents.splice(MAX_SHOWN);
  };
  const propose = (p: NewPending): string => {
    if (out.pending.length >= MAX_PENDING) return 'Too many changes in one message. Ask the user to confirm the ones already proposed first.';
    out.pending.push({ ...p, id: randomBytes(6).toString('base64url'), summary: clip(p.summary, 500) } as PendingAction);
    return `Pending user confirmation: ${p.summary}`;
  };
  const ownWatch = (id: number) => listWatches(ctx, userId).find((w) => w.id === id);

  return [
    betaZodTool({
      name: 'search_events',
      description: 'Search upcoming Singapore Riftbound events. Returns the total and up to 20 events (sorted by start time). The first few are shown to the user as buttons automatically.',
      inputSchema: z.object({ filters: filterSchema }),
      run: ({ filters }) => {
        const f = toFilters(ctx, userId, filters);
        if (typeof f === 'string') return f;
        const events = searchEvents(ctx, f);
        show(events.slice(0, MAX_SHOWN).map((e) => e.id), true);
        return json({ total: events.length, events: events.slice(0, MAX_EVENTS).map(compactEvent) });
      },
    }),
    betaZodTool({
      name: 'get_event',
      description: 'Full detail for one event by id, including the description and the registered/waitlisted player list.',
      inputSchema: z.object({ id: z.string().min(1) }),
      run: async ({ id }) => {
        const fresh = await getEventFresh(ctx, id);
        if (!fresh) return `No event with id ${id}.`;
        const { event: e, detail: d } = fresh;
        show([e.id], false);
        const regs = d ? sortRegistrants(d.registrants) : [];
        return json({
          ...compactEvent(e),
          type: codeLabel(e.type), format: codeLabel(e.format), players: codeLabel(e.playerFormat),
          address: e.address, link: eventUrl(e.id), registration: d?.regPolicy ?? 'unknown',
          matchFormat: d?.matchFormat ?? null, structure: d?.structure ?? null, rounds: d?.roundCount ?? null,
          description: d?.description ? clip(d.description, MAX_DESC) : null,
          playerList: regs.slice(0, MAX_PLAYERS).map((r) => (r.status === 'WAITLISTED' ? `${playerName(r)} (waitlist #${r.waitlistPosition ?? '?'})` : playerName(r))),
          playerListTotal: regs.length,
        });
      },
    }),
    betaZodTool({
      name: 'find_players',
      description: 'Find players by display name or name#tag among registrants of upcoming events.',
      inputSchema: z.object({ query: z.string().min(1) }),
      run: ({ query }) => json(findPlayers(ctx, query).slice(0, MAX_LIST).map((h) => ({ name: playerName(h), upcomingEvents: h.upcomingCount }))),
    }),
    betaZodTool({
      name: 'find_stores',
      description: 'Find stores by name (empty query lists stores). Returns store ids for filters and favourites.',
      inputSchema: z.object({ query: z.string() }),
      run: ({ query }) => {
        const stores = query.trim() ? storesRepo.searchStores(ctx.db, query.trim()) : storesRepo.listStores(ctx.db, REGION_ID);
        return json(stores.slice(0, MAX_LIST).map((s) => ({ id: s.id, name: s.name, city: s.city })));
      },
    }),
    betaZodTool({
      name: 'list_favourites',
      description: "The user's favourite stores.",
      inputSchema: z.object({}),
      run: () => json(listFavourites(ctx, userId).map((id) => ({ id, name: storesRepo.getStore(ctx.db, id)?.name ?? id }))),
    }),
    betaZodTool({
      name: 'add_favourite',
      description: 'Propose adding a store to favourites (needs user confirmation).',
      inputSchema: z.object({ storeId: z.string().min(1) }),
      run: ({ storeId }) => {
        const s = storesRepo.getStore(ctx.db, storeId);
        if (!s) return `No store with id ${storeId}. Use find_stores.`;
        return propose({ kind: 'add_favourite', args: { storeId }, summary: `Add ${s.name} to your favourite stores` });
      },
    }),
    betaZodTool({
      name: 'remove_favourite',
      description: 'Propose removing a store from favourites (needs user confirmation).',
      inputSchema: z.object({ storeId: z.string().min(1) }),
      run: ({ storeId }) => {
        if (!listFavourites(ctx, userId).includes(storeId)) return `Store ${storeId} is not a favourite.`;
        const name = storesRepo.getStore(ctx.db, storeId)?.name ?? storeId;
        return propose({ kind: 'remove_favourite', args: { storeId }, summary: `Remove ${name} from your favourite stores` });
      },
    }),
    betaZodTool({
      name: 'list_watches',
      description: "The user's watches (alerts).",
      inputSchema: z.object({}),
      run: () => json(listWatches(ctx, userId).map((w) => ({ id: w.id, kind: w.kind, description: describeWatch(ctx, w), paused: w.paused }))),
    }),
    betaZodTool({
      name: 'create_watch',
      description: 'Propose a watch (needs user confirmation). kind new_events: alert on new events matching filters, on any upcoming date (when is ignored; player is not allowed). kind spot: alert when a spot opens in a full event (eventId). kind reg_open: alert when a closed event opens registration (eventId).',
      inputSchema: z.object({
        kind: z.enum(['new_events', 'spot', 'reg_open']),
        filters: filterSchema.optional().describe('For new_events'),
        eventId: z.string().min(1).optional().describe('For spot and reg_open'),
        name: z.string().min(1).max(60).optional().describe('Optional short name'),
      }),
      run: ({ kind, filters, eventId, name }) => {
        if (kind === 'new_events') {
          if (filters?.player) return "Watches can't filter by player. Offer a watch without the player filter instead.";
          const f = toFilters(ctx, userId, filters ?? {});
          if (typeof f === 'string') return f;
          const spec: WatchSpec = { kind, filters: f, ...(name ? { name } : {}) };
          return propose({ kind: 'create_watch', args: spec, summary: `Create a watch for ${describeWatch(ctx, { kind, name: name ?? null, filters: f, eventId: null })}` });
        }
        const e = eventId ? eventsRepo.getEvent(ctx.db, eventId) : null;
        if (!e) return `No event with id ${eventId ?? '(missing)'}.`;
        if (kind === 'spot' && !isFull(e)) return 'That event is not full, so a spot watch is not needed: the user can register now.';
        if (kind === 'reg_open' && e.regPolicy !== 'CLOSED') return 'Registration for that event is not closed.';
        const spec: WatchSpec = { kind, eventId: e.id, ...(name ? { name } : {}) };
        return propose({ kind: 'create_watch', args: spec, summary: `Create a watch for ${describeWatch(ctx, { kind, name: name ?? null, filters: null, eventId: e.id })}` });
      },
    }),
    betaZodTool({
      name: 'delete_watch',
      description: 'Propose deleting a watch by id (needs user confirmation).',
      inputSchema: z.object({ watchId: z.number().int() }),
      run: ({ watchId }) => {
        const w = ownWatch(watchId);
        if (!w) return `No watch with id ${watchId}. Use list_watches.`;
        return propose({ kind: 'delete_watch', args: { watchId }, summary: `Delete the watch for ${describeWatch(ctx, w)}` });
      },
    }),
    betaZodTool({
      name: 'pause_watch',
      description: 'Propose pausing a watch by id (needs user confirmation).',
      inputSchema: z.object({ watchId: z.number().int() }),
      run: ({ watchId }) => {
        const w = ownWatch(watchId);
        if (!w) return `No watch with id ${watchId}. Use list_watches.`;
        if (w.paused) return 'That watch is already paused.';
        return propose({ kind: 'pause_watch', args: { watchId }, summary: `Pause the watch for ${describeWatch(ctx, w)}` });
      },
    }),
    betaZodTool({
      name: 'list_my_events',
      description: 'Events the user marked as registered.',
      inputSchema: z.object({}),
      run: () => {
        const events = myEvents(ctx, userId);
        show(events.slice(0, MAX_SHOWN).map((e) => e.id), true);
        return json(events.slice(0, MAX_EVENTS).map(compactEvent));
      },
    }),
    betaZodTool({
      name: 'mark_registered',
      description: 'Propose marking an event as registered, which turns on reminders (needs user confirmation).',
      inputSchema: z.object({ eventId: z.string().min(1) }),
      run: ({ eventId }) => {
        const e = eventsRepo.getEvent(ctx.db, eventId);
        if (!e) return `No event with id ${eventId}.`;
        return propose({ kind: 'mark_registered', args: { eventId }, summary: `Mark as registered: ${eventLabel(e)}` });
      },
    }),
    betaZodTool({
      name: 'unmark_registered',
      description: 'Propose unmarking an event as registered (needs user confirmation).',
      inputSchema: z.object({ eventId: z.string().min(1) }),
      run: ({ eventId }) => {
        const e = eventsRepo.getEvent(ctx.db, eventId);
        if (!e) return `No event with id ${eventId}.`;
        return propose({ kind: 'unmark_registered', args: { eventId }, summary: `Unmark as registered: ${eventLabel(e)}` });
      },
    }),
    betaZodTool({
      name: 'get_settings',
      description: "The user's settings: reminders, quiet hours, default area, alerts paused.",
      inputSchema: z.object({}),
      run: () => {
        const { defaultFilters: _df, ...s } = getSettings(ctx, userId);
        return json(s);
      },
    }),
    betaZodTool({
      name: 'update_settings',
      description: 'Propose settings changes (needs user confirmation). Pass only the fields to change.',
      inputSchema: z.object({
        reminders: z.enum(['both', 'day', '2h', 'none']).optional().describe('day = 20:00 the day before; 2h = 2 hours before'),
        quietEnabled: z.boolean().optional(),
        quietStart: hhmm.optional(),
        quietEnd: hhmm.optional(),
        defaultArea: z.enum(['SG', 'SG_MY']).optional(),
        alertsPaused: z.boolean().optional(),
      }),
      run: (a) => {
        const patch: Partial<UserSettings> = {};
        const parts: string[] = [];
        if (a.reminders) { patch.reminders = a.reminders; parts.push(`reminders → ${a.reminders}`); }
        if (a.quietEnabled != null || a.quietStart || a.quietEnd) {
          const cur = getSettings(ctx, userId).quiet;
          patch.quiet = { enabled: a.quietEnabled ?? cur.enabled, start: a.quietStart ?? cur.start, end: a.quietEnd ?? cur.end };
          parts.push(`quiet hours → ${patch.quiet.enabled ? `on, ${patch.quiet.start}–${patch.quiet.end}` : 'off'}`);
        }
        if (a.defaultArea) { patch.defaultArea = a.defaultArea; parts.push(`default area → ${a.defaultArea === 'SG' ? 'Singapore' : 'Singapore + Johor'}`); }
        if (a.alertsPaused != null) { patch.alertsPaused = a.alertsPaused; parts.push(a.alertsPaused ? 'pause all alerts' : 'resume alerts'); }
        if (parts.length === 0) return 'Nothing to change.';
        return propose({ kind: 'update_settings', args: patch, summary: `Update settings: ${parts.join('; ')}` });
      },
    }),
    betaZodTool({
      name: 'help',
      description: 'How the bot works.',
      inputSchema: z.object({ topic: z.enum(['general', 'filters', 'watches', 'reminders', 'registration']) }),
      run: ({ topic }) => HELP[topic]!,
    }),
  ];
}

/** Runs a confirmed action through the services. Returns the message to show the user. */
export async function applyPending(ctx: Ctx, userId: number, a: PendingAction): Promise<string> {
  switch (a.kind) {
    case 'create_watch': {
      const r = createWatch(ctx, userId, a.args);
      if (r.ok) return `✅ Watch created: ${describeWatch(ctx, r.watch)}`;
      return r.reason === 'limit'
        ? `You already have ${ctx.config.maxWatches} active watches — pause or delete one first.`
        : "That watch can't be created any more: the event changed or is gone.";
    }
    case 'delete_watch':
      return deleteWatch(ctx, userId, a.args.watchId) ? '✅ Watch deleted.' : 'That watch no longer exists.';
    case 'pause_watch':
      return pauseWatch(ctx, userId, a.args.watchId) ? '✅ Watch paused.' : 'That watch no longer exists.';
    case 'add_favourite': {
      const s = storesRepo.getStore(ctx.db, a.args.storeId);
      if (!s) return 'That store no longer exists.';
      addFavourite(ctx, userId, s.id);
      return `✅ Added ${s.name} to your favourite stores.`;
    }
    case 'remove_favourite':
      removeFavourite(ctx, userId, a.args.storeId);
      return '✅ Removed from your favourite stores.';
    case 'mark_registered':
      return markRegistered(ctx, userId, a.args.eventId) ? '✅ Marked as registered. Reminders follow your settings.' : 'That event no longer exists.';
    case 'unmark_registered':
      unmarkRegistered(ctx, userId, a.args.eventId);
      return '✅ No longer marked as registered.';
    case 'update_settings':
      updateSettings(ctx, userId, a.args);
      return '✅ Settings updated.';
  }
}
