import { log } from '../log.js';
import { kvGet, kvSet } from '../db/repos/kv.js';
import * as judgeRepo from '../db/repos/judge.js';
import { GALLERY_URL, cardsToSections, parseGallery } from '../riot/cardGallery.js';
import type { Ctx } from './events.js';

/** The judge document that holds the synced gallery. Uploading a file with this title would be replaced on the next sync. */
export const GALLERY_TITLE = 'Card gallery (official)';
export const SYNC_EVERY_DAYS = 7;
/** A page with fewer cards than this, or under half of the last sync, is treated as broken and not stored. */
const MIN_CARDS = 100;
const KV_KEY = 'cards:lastSync';

export type FetchText = (url: string) => Promise<string>;

export interface CardSync { at: string; ok: boolean; printings?: number; cards?: number; tokens?: number; error?: string }

export function lastCardSync(ctx: Ctx): CardSync | null {
  try { const v = kvGet(ctx.db, KV_KEY); return v ? (JSON.parse(v) as CardSync) : null; } catch { return null; }
}

/** The last successful sync's time, kept separately so a failed attempt doesn't hide it. */
export function lastGoodCardSync(ctx: Ctx): string | null {
  return kvGet(ctx.db, `${KV_KEY}:ok`);
}

/** Fetches the official card gallery and stores one judge section per card name. Never throws. */
export async function syncCards(ctx: Ctx, fetchText: FetchText = (u) => ctx.riot.fetchText(u)): Promise<CardSync> {
  const at = ctx.now();
  let res: CardSync;
  try {
    const printings = parseGallery(await fetchText(GALLERY_URL));
    const sections = cardsToSections(printings);
    const prev = lastCardSync(ctx);
    const floor = Math.max(MIN_CARDS, Math.floor((prev?.ok && prev.cards ? prev.cards : 0) / 2));
    if (sections.length < floor) throw new Error(`only ${sections.length} cards in the gallery page (expected at least ${floor})`);
    const chars = sections.reduce((n, s) => n + s.body.length, 0);
    judgeRepo.putDoc(ctx.db, 'cards', GALLERY_TITLE, chars, sections, at);
    const tokens = sections.filter((s) => s.token).length;
    // cards = distinct cards including tokens (stored entries); tokens counted separately for the admin message.
    res = { at, ok: true, printings: printings.length, cards: sections.length, tokens };
    kvSet(ctx.db, `${KV_KEY}:ok`, at);
    log.info(res, 'card gallery synced');
  } catch (e) {
    res = { at, ok: false, error: (e as Error).message };
    log.warn(res, 'card gallery sync failed');
  }
  kvSet(ctx.db, KV_KEY, JSON.stringify(res));
  return res;
}

/** True when the cards have never synced, or the last good sync is SYNC_EVERY_DAYS old, and no attempt ran in the last day. */
export function cardSyncDue(ctx: Ctx): boolean {
  const now = Date.parse(ctx.now());
  const last = lastCardSync(ctx);
  if (last && now - Date.parse(last.at) < 24 * 3600_000) return false; // retry a failure daily, not every tick
  const good = lastGoodCardSync(ctx);
  return !good || now - Date.parse(good) >= SYNC_EVERY_DAYS * 24 * 3600_000;
}
