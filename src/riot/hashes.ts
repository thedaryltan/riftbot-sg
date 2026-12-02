import type { Db } from '../db/db.js';
import { kvGet, kvSet } from '../db/repos/kv.js';
import type { Op } from './client.js';
import { log } from '../log.js';

export const EVENTS_PAGE = 'https://events.playriftbound.com/en-US/events';
const ORIGIN = 'https://events.playriftbound.com';
const CHUNK_DIR = `${ORIGIN}/_next/static/chunks/`;

export const OPS: readonly Op[] = ['CompeteTournamentSearch', 'GetCompeteTournamentForRiftboundPlayer'];

export const DEFAULT_HASHES: Record<Op, string> = {
  CompeteTournamentSearch: '868030f676276bec926c740aada7129713d4097f6e2dd7c3a0451c4fb43852eb',
  GetCompeteTournamentForRiftboundPlayer: '420b49ecac6d8601e2059ad31f599d4854938e70e69938e47293c22dc0ea0843',
};

const SEED_RE = /\/_next\/static\/chunks\/[\w.~-]+\.js/g;
const NESTED_RE = /[\w-]{8,20}\.js/g;

/**
 * Breadth-first crawl: the page's chunk URLs first, then chunk filenames mentioned inside chunks
 * (the manifest lives in a lazily loaded chunk). Stops when every op is found or after maxChunks fetches.
 * A failing chunk fetch is skipped; a failing page fetch propagates.
 */
export async function discoverHashes(
  fetchText: (url: string) => Promise<string>,
  opts: { maxChunks?: number } = {},
): Promise<Partial<Record<Op, string>>> {
  const maxChunks = opts.maxChunks ?? 80;
  const found: Partial<Record<Op, string>> = {};
  const seen = new Set<string>();
  const queue: string[] = [];
  const enqueue = (url: string) => { if (!seen.has(url)) { seen.add(url); queue.push(url); } };

  const page = await fetchText(EVENTS_PAGE);
  for (const m of page.matchAll(SEED_RE)) enqueue(ORIGIN + m[0]);

  let fetched = 0;
  while (queue.length && fetched < maxChunks && OPS.some((op) => !found[op])) {
    const url = queue.shift()!;
    fetched++;
    let text: string;
    try { text = await fetchText(url); } catch { continue; }
    for (const op of OPS) {
      const m = new RegExp(`"id":"([0-9a-f]{64})","name":"${op}"`).exec(text);
      if (m) found[op] = m[1];
    }
    for (const m of text.matchAll(NESTED_RE)) enqueue(CHUNK_DIR + m[0]);
  }
  return found;
}

export class HashStore {
  constructor(private readonly db: Db) {}
  get(op: Op): string { return kvGet(this.db, `hash:${op}`) ?? DEFAULT_HASHES[op]; }
  set(op: Op, hash: string): void { kvSet(this.db, `hash:${op}`, hash); }
}

const THROTTLE_MS = 10 * 60_000;

/** Discovery runs at most once per 10 minutes; calls inside the window hand out each newly found hash once, else null. */
export function makeOnHashRejected(
  db: Db,
  client: { fetchText(url: string): Promise<string> },
  notifyAdmin: (message: string) => Promise<void>,
  now: () => number = Date.now,
): (op: Op) => Promise<string | null> {
  const store = new HashStore(db);
  let lastRun: number | null = null;
  let unclaimed: Partial<Record<Op, string>> = {};

  const notify = async (msg: string) => {
    try { await notifyAdmin(msg); } catch (e) { log.warn({ err: e }, 'admin notify failed'); }
  };

  return async (op) => {
    if (lastRun !== null && now() - lastRun < THROTTLE_MS) {
      const h = unclaimed[op] ?? null;
      delete unclaimed[op];
      return h;
    }
    lastRun = now();
    unclaimed = {};
    let found: Partial<Record<Op, string>> = {};
    try {
      found = await discoverHashes((u) => client.fetchText(u));
    } catch (e) {
      log.warn({ err: e }, 'hash discovery failed');
    }
    for (const o of OPS) if (found[o]) store.set(o, found[o]!);
    const hash = found[op] ?? null;
    if (hash) {
      unclaimed = { ...found };
      delete unclaimed[op];
      await notify(`hash rotated, recovered (${OPS.filter((o) => found[o]).join(', ')})`);
    } else {
      await notify(`hash rotation: recovery failed for ${op}; keeping last known hashes (use /sethash)`);
    }
    return hash;
  };
}
