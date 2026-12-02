import { InlineKeyboard } from 'grammy';
import { encodeCb } from '../callbacks.js';
import { answerCb, backHomeRow, clip, esc, showScreen, truncateSafe, type BotContext, type Screen } from '../ui.js';
import type { Router } from '../router.js';
import { addNumberButtons, eventListText, RESULTS_PER_PAGE } from './results.js';
import { getUi, setUi } from '../../db/repos/uiState.js';
import { getStore, listStores, searchStores } from '../../db/repos/stores.js';
import { REGION_ID, searchEvents, type Ctx } from '../../services/events.js';
import { addFavourite, listFavourites, removeFavourite } from '../../services/favourites.js';
import { createWatch } from '../../services/watches.js';
import { DEFAULT_FILTERS, type Filters, type RiftEvent, type Store } from '../../domain/types.js';

export const STORES_PER_PAGE = 8;

/** Favourites first, then A–Z; `query` is the active text search, if any. */
export function renderStores(stores: Store[], favIds: string[], page: number, query?: string): Screen {
  const fav = new Set(favIds);
  const sorted = [...stores].sort((a, b) =>
    Number(fav.has(b.id)) - Number(fav.has(a.id)) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id));
  const pages = Math.max(1, Math.ceil(sorted.length / STORES_PER_PAGE));
  const p = Math.min(Math.max(0, page), pages - 1);
  const kb = new InlineKeyboard();
  for (const s of sorted.slice(p * STORES_PER_PAGE, (p + 1) * STORES_PER_PAGE)) {
    kb.text(clip(`${fav.has(s.id) ? '⭐ ' : ''}${s.name}`, 60), encodeCb('st', s.id, 0)).row();
  }
  if (p > 0) kb.text('◀', encodeCb('sts', p - 1));
  if (p < pages - 1) kb.text('▶', encodeCb('sts', p + 1));
  if (pages > 1) kb.row();
  kb.text('🔤 Search', encodeCb('sts', 'q'));
  if (query) kb.text('✖ Clear search', encodeCb('sts'));
  kb.row();
  for (const b of backHomeRow()) kb.text(b.text, b.callback_data);
  const head = query ? `🏪 <b>Stores matching "${esc(query)}"</b>` : '🏪 <b>Stores</b>';
  const body = sorted.length === 0
    ? (query ? 'No stores match that search.' : 'No stores yet — they appear once the first sweep has run.')
    : `${sorted.length} store${sorted.length === 1 ? '' : 's'} · page ${p + 1}/${pages}${favIds.length ? ' · ⭐ first' : ''}`;
  return { text: `${head}\n${body}`, keyboard: kb, parseMode: 'HTML' };
}

export function renderStorePrompt(): Screen {
  return {
    text: '🔤 Type part of a store name.',
    keyboard: new InlineKeyboard().text('⬅ Back', encodeCb('sts')).text('🏠 Home', encodeCb('home')),
  };
}

export function renderStore(store: Store, events: RiftEvent[], isFav: boolean, page: number): Screen {
  const pages = Math.max(1, Math.ceil(events.length / RESULTS_PER_PAGE));
  const p = Math.min(Math.max(0, page), pages - 1);
  const kb = new InlineKeyboard();
  const slice = events.slice(p * RESULTS_PER_PAGE, (p + 1) * RESULTS_PER_PAGE);
  const start = p * RESULTS_PER_PAGE + 1;
  addNumberButtons(kb, slice, start);
  if (p > 0) kb.text('◀ Prev', encodeCb('st', store.id, p - 1));
  if (p < pages - 1) kb.text('Next ▶', encodeCb('st', store.id, p + 1));
  if (pages > 1) kb.row();
  kb.text(isFav ? '⭐ Favourite' : '☆ Favourite', encodeCb('st', store.id, 'f')).row();
  kb.text('🔔 Watch new events', encodeCb('st', store.id, 'w')).row();
  for (const b of backHomeRow(encodeCb('sts'))) kb.text(b.text, b.callback_data);
  const addr = [store.address, store.city].filter(Boolean).join(', ');
  const lines = [`🏪 <b>${esc(store.name)}</b>`, ...(addr ? [`📍 ${esc(addr)}`] : []),
    events.length ? `${events.length} upcoming event${events.length === 1 ? '' : 's'}${pages > 1 ? ` · page ${p + 1}/${pages}` : ''}` : 'No upcoming events.'];
  if (slice.length) lines.push('', eventListText(slice, start), '', 'Tap a number to open the event.');
  return { text: lines.join('\n'), keyboard: kb, parseMode: 'HTML' };
}

export const storeFilters = (storeId: string): Filters =>
  ({ ...DEFAULT_FILTERS, when: { preset: 'all' }, area: 'SG_MY', storeIds: [storeId] });

export function registerStoreScreens(router: Router, ctx: Ctx): void {
  const list = async (c: BotContext, uid: number, page: number) => {
    const q = getUi(ctx.db, uid).storeQuery;
    const stores = q ? searchStores(ctx.db, q).filter((s) => s.regionId === REGION_ID) : listStores(ctx.db, REGION_ID);
    await showScreen(c, renderStores(stores, listFavourites(ctx, uid), page, q));
  };
  const detail = async (c: BotContext, uid: number, storeId: string, page: number) => {
    const store = getStore(ctx.db, storeId);
    if (!store) return router.stale(c);
    const events = searchEvents(ctx, storeFilters(storeId));
    await showScreen(c, renderStore(store, events, listFavourites(ctx, uid).includes(storeId), page));
  };

  router.register('sts', async (c, [arg]) => {
    const uid = c.from?.id;
    if (uid == null) return router.stale(c);
    if (arg === 'q') {
      setUi(ctx.db, uid, { awaiting: 'store' });
      return showScreen(c, renderStorePrompt());
    }
    if (arg === undefined) setUi(ctx.db, uid, { storeQuery: undefined });
    const page = arg === undefined ? 0 : Number(arg);
    if (!Number.isInteger(page) || page < 0) return router.stale(c);
    await list(c, uid, page);
  });

  router.registerTextHandler('store', async (c, text) => {
    const uid = c.from!.id;
    const q = truncateSafe(text.trim(), 100);
    setUi(ctx.db, uid, { storeQuery: q || undefined });
    await list(c, uid, 0);
  });

  router.register('st', async (c, [id, arg]) => {
    const uid = c.from?.id;
    if (uid == null || !id || !getStore(ctx.db, id)) return router.stale(c);
    if (arg === 'f') {
      const isFav = listFavourites(ctx, uid).includes(id);
      if (isFav) removeFavourite(ctx, uid, id); else addFavourite(ctx, uid, id);
      await answerCb(c, isFav ? 'Removed from your stores' : '⭐ Added to your stores');
      return detail(c, uid, id, 0);
    }
    if (arg === 'w') {
      const store = getStore(ctx.db, id)!;
      const r = createWatch(ctx, uid, { kind: 'new_events', name: store.name || undefined, filters: storeFilters(id) });
      await answerCb(c, r.ok ? clip(`🔔 Watching ${store.name} for new events`, 190)
        : r.reason === 'limit' ? `You've reached the ${ctx.config.maxWatches}-watch limit — remove one under 🔔 My watches` : 'Could not create the watch');
      return detail(c, uid, id, 0);
    }
    const page = arg === undefined ? 0 : Number(arg);
    if (!Number.isInteger(page) || page < 0) return router.stale(c);
    await detail(c, uid, id, page);
  });
}
