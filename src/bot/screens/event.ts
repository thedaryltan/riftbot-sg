import { InlineKeyboard } from 'grammy';
import { encodeCb } from '../callbacks.js';
import { answerCb, backHomeRow, clip, esc, showScreen, truncateSafe, type BotContext, type Screen } from '../ui.js';
import type { Router } from '../router.js';
import { codeLabel, eventTime, feeLabel } from './results.js';
import { formatSgt } from '../../time.js';
import { kvSet } from '../../db/repos/kv.js';
import * as eventsRepo from '../../db/repos/events.js';
import { isRegistered } from '../../db/repos/registrations.js';
import { getUi } from '../../db/repos/uiState.js';
import { getEventFresh, type Ctx } from '../../services/events.js';
import { markRegistered, unmarkRegistered } from '../../services/registrations.js';
import { createWatch, deleteWatch, listWatches } from '../../services/watches.js';
import { addFavourite } from '../../services/favourites.js';
import { badges, isFull } from '../../domain/filters.js';
import { DEFAULT_FILTERS, type EventDetail, type RiftEvent } from '../../domain/types.js';

const MAX_TEXT = 4096;

export interface DetailOpts { isRegistered: boolean; hasSpotWatch: boolean; hasRegWatch: boolean; asOf: string | null; back?: string }

export const eventUrl = (id: string) => `https://playriftbound.com/en-US/events/${id}`;

export function mapUrl(e: Pick<RiftEvent, 'address' | 'lat' | 'lng'>): string | null {
  const q = e.address ?? (e.lat != null && e.lng != null ? `${e.lat},${e.lng}` : null);
  return q ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}` : null;
}

export function renderEventDetail(e: RiftEvent, d: EventDetail | null, opts: DetailOpts): Screen {
  const game = [d?.matchFormat ? codeLabel(d.matchFormat) : null, d?.structure ? codeLabel(d.structure) : null,
    d?.roundCount ? `${d.roundCount} rounds` : null].filter(Boolean);
  const lines = [
    `<b>${esc(e.name || '(unnamed event)')}</b>`,
    badges(e),
    esc([codeLabel(e.type), codeLabel(e.format), codeLabel(e.playerFormat)].join(' · ')),
    ...(game.length ? [esc(game.join(' · '))] : []),
    `🗓 ${eventTime(e.startsAt)} SGT`,
    `🏪 ${esc(e.storeName || 'Unknown store')}`,
    ...(e.address ? [`📍 ${esc(e.address)}`] : []),
    `💵 ${esc(feeLabel(e))}`,
    `👥 ${e.registered}/${e.capacity} registered · waitlist ${e.waitlisted}/${e.waitlistCapacity}`,
    ...(d?.deckSubmissionPolicy ? [`🃏 Deck list: ${esc(codeLabel(d.deckSubmissionPolicy))}`] : []),
    ...(d?.registrationStartAt ? [`Registration opens ${eventTime(d.registrationStartAt)}`] : []),
    ...(e.regPolicy === 'CLOSED' ? ['🔒 Registration is closed on playriftbound — check the description for how to join.'] : []),
    `<i>${opts.asOf ? `Details as of ${formatSgt(opts.asOf, 'd LLL HH:mm')}` : 'Details not fetched yet'}</i>`,
  ];
  let text = lines.join('\n');
  if (d?.description) {
    const body = esc(d.description.trim());
    const room = MAX_TEXT - text.length - 2;
    if (body.length <= room) text += `\n\n${body}`;
    else if (room > 20) text += `\n\n${truncateSafe(body, room - 1).replace(/&[a-z#0-9]*$/i, '')}…`;
  }

  const kb = new InlineKeyboard()
    .text('🌐 Open on playriftbound ↗', encodeCb('e', 'open', e.id)).row()
    .text(`👥 Players (${e.registered}${e.waitlisted ? ` + ${e.waitlisted} waitlisted` : ''})`, encodeCb('ep', e.id, 0)).row()
    .text(opts.isRegistered ? '✖ Unmark' : "✅ I'm registered", encodeCb('e', opts.isRegistered ? 'unreg' : 'reg', e.id)).row();
  if (isFull(e)) kb.text(opts.hasSpotWatch ? '🔕 Stop spot alert' : '🔔 Alert me if a spot opens', encodeCb('e', 'spot', e.id)).row();
  if (e.regPolicy === 'CLOSED') {
    kb.text(opts.hasRegWatch ? '🔕 Stop registration alert' : '🔔 Alert me when registration opens', encodeCb('e', 'rego', e.id)).row();
  }
  kb.text('⭐ Favourite store', encodeCb('e', 'fav', e.id)).text('🔔 Watch this store', encodeCb('e', 'ws', e.id)).row();
  const map = mapUrl(e);
  if (map) kb.url('📍 Map', map).row();
  for (const b of backHomeRow(opts.back)) kb.text(b.text, b.callback_data);
  return { text, keyboard: kb.row(), parseMode: 'HTML' };
}

const limitMsg = (ctx: Ctx) => `You've reached the ${ctx.config.maxWatches}-watch limit — remove one under 🔔 My watches`;

export function registerEventScreens(router: Router, ctx: Ctx): void {
  const findWatch = (uid: number, kind: 'spot' | 'reg_open', eventId: string) =>
    listWatches(ctx, uid).find((w) => w.kind === kind && w.eventId === eventId);

  const show = async (c: BotContext, uid: number, id: string, live: boolean) => {
    let event: RiftEvent | null;
    let detail: EventDetail | null;
    if (live) {
      const fresh = await getEventFresh(ctx, id);
      if (!fresh) return router.stale(c);
      ({ event, detail } = fresh);
    } else {
      event = eventsRepo.getEvent(ctx.db, id);
      if (!event) return router.stale(c);
      detail = eventsRepo.getDetail(ctx.db, id);
    }
    const ui = getUi(ctx.db, uid);
    await showScreen(c, renderEventDetail(event, detail, {
      isRegistered: isRegistered(ctx.db, uid, id),
      hasSpotWatch: !!findWatch(uid, 'spot', id),
      hasRegWatch: !!findWatch(uid, 'reg_open', id),
      asOf: event.detailFetchedAt,
      back: ui.lastQuery ? encodeCb('r', ui.page ?? 0) : undefined,
    }));
  };

  router.register('e', async (c, args) => {
    const uid = c.from?.id;
    if (uid == null || !args[0]) return router.stale(c);
    if (args.length === 1) return show(c, uid, args[0], true);
    const [action, id] = args;
    const event = id ? eventsRepo.getEvent(ctx.db, id) : null;
    if (!event || !id) return router.stale(c);
    switch (action) {
      case 'open': {
        // R2: URL buttons cannot fire callbacks, so this callback records the follow-up and hands over the link.
        kvSet(ctx.db, `followup:${uid}:${id}`, ctx.now());
        await answerCb(c);
        await c.reply(`Open <b>${esc(event.name || 'this event')}</b> on playriftbound:`, {
          parse_mode: 'HTML', reply_markup: new InlineKeyboard().url('Open on playriftbound ↗', eventUrl(id)),
        });
        return;
      }
      case 'reg':
        markRegistered(ctx, uid, id);
        await answerCb(c, "✅ Marked as registered — I'll remind you before it starts");
        return show(c, uid, id, false);
      case 'unreg':
        unmarkRegistered(ctx, uid, id);
        return show(c, uid, id, false);
      case 'spot':
      case 'rego': {
        const kind = action === 'spot' ? 'spot' : 'reg_open';
        const existing = findWatch(uid, kind, id);
        if (existing) {
          deleteWatch(ctx, uid, existing.id);
          await answerCb(c, 'Alert removed');
        } else {
          const r = createWatch(ctx, uid, { kind, eventId: id });
          await answerCb(c, r.ok
            ? (kind === 'spot' ? "🔔 I'll tell you if a spot opens" : "🔔 I'll tell you when registration opens")
            : r.reason === 'limit' ? limitMsg(ctx) : kind === 'spot' ? 'This event is no longer full' : 'Registration is no longer closed');
        }
        return show(c, uid, id, false);
      }
      case 'fav':
        addFavourite(ctx, uid, event.storeId);
        return answerCb(c, clip(`⭐ ${event.storeName || 'Store'} added to your stores`, 190));
      case 'ws': {
        const r = createWatch(ctx, uid, {
          kind: 'new_events', name: event.storeName || undefined,
          filters: { ...DEFAULT_FILTERS, when: { preset: 'all' }, area: 'SG_MY', storeIds: [event.storeId] },
        });
        return answerCb(c, r.ok ? clip(`🔔 Watching ${event.storeName || 'this store'} for new events`, 190) : r.reason === 'limit' ? limitMsg(ctx) : 'Could not create the watch');
      }
      default:
        return router.stale(c);
    }
  });
}
