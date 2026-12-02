import { readFileSync } from 'node:fs';
import { openDb } from '../../src/db/db.js';
import { loadConfig } from '../../src/config.js';
import type { RiotClient, SearchPage } from '../../src/riot/client.js';
import type { Ctx } from '../../src/services/events.js';
import type { RiftEvent } from '../../src/domain/types.js';

export const NOW = '2026-12-02T00:00:00.000Z';
export const at = (min: number) => new Date(Date.parse(NOW) + min * 60_000).toISOString();

const read = (n: string) => JSON.parse(readFileSync(new URL(`../fixtures/${n}.json`, import.meta.url), 'utf8'));
export const SEARCH_NODES: any[] = read('search-page').data.competeTournamentSearch.edges.map((e: any) => e.node);
export const detailFixture = (n: 'detail-closed' | 'detail-waitlist'): any => read(n).data.competeTournaments[0];
export const nodeIds = (nodes: any[]) => nodes.map((n) => String(n.tournament.id));

/** Splits nodes into pages; a page given as an Error makes that searchPage call throw it. */
export function pages(...ps: (any[] | Error)[]): (SearchPage | Error)[] {
  return ps.map((p, i) => (p instanceof Error ? p : { nodes: p, endCursor: `c${i + 1}`, hasNextPage: i < ps.length - 1 }));
}

export interface FakeRiot {
  script: (SearchPage | Error)[][];
  searchCalls: (string | null)[];
  detailCalls: string[];
  detail: (id: string) => Promise<unknown | null>;
  inFlight: number;
  maxInFlight: number;
}

export function makeCtx(): { ctx: Ctx; riot: FakeRiot; setNow: (iso: string) => void } {
  let now = NOW;
  const riot: FakeRiot = {
    script: [], searchCalls: [], detailCalls: [], detail: async () => null, inFlight: 0, maxInFlight: 0,
  };
  let sweepIdx = -1;
  const track = async <T>(fn: () => Promise<T>): Promise<T> => {
    riot.inFlight++;
    riot.maxInFlight = Math.max(riot.maxInFlight, riot.inFlight);
    try { await Promise.resolve(); return await fn(); } finally { riot.inFlight--; }
  };
  const client = {
    async searchPage(_region: unknown, after: string | null) {
      return track(async () => {
        if (after === null) sweepIdx++;
        riot.searchCalls.push(after);
        const run = riot.script[sweepIdx] ?? [];
        const idx = after === null ? 0 : Number(after.slice(1));
        const p = run[idx];
        if (!p) throw new Error(`no scripted page ${idx} for sweep ${sweepIdx}`);
        if (p instanceof Error) throw p;
        return p;
      });
    },
    async detail(id: string) {
      return track(async () => { riot.detailCalls.push(id); return riot.detail(id); });
    },
  } as unknown as RiotClient;
  const config = loadConfig({ TELEGRAM_BOT_TOKEN: 't', ADMIN_TELEGRAM_ID: '1' } as NodeJS.ProcessEnv);
  const ctx: Ctx = { db: openDb(':memory:'), riot: client, config: { ...config, dataDir: '/nonexistent' }, now: () => now };
  return { ctx, riot, setNow: (iso) => { now = iso; } };
}

export interface Sent { tgId: number; text: string; keyboard?: unknown }
export function recorder() {
  const sent: Sent[] = [];
  const send = async (tgId: number, text: string, keyboard?: unknown) => { sent.push({ tgId, text, keyboard }); };
  return { sent, send };
}

export function mkEvent(id: string, over: Partial<RiftEvent> = {}): RiftEvent {
  return {
    id, regionId: 'sg', storeId: 's1', storeName: 'Store One', name: `Event ${id}`, startsAt: at(48 * 60),
    type: 'NEXUS_NIGHT', format: 'CONSTRUCTED', playerFormat: 'ONE_V_ONE', capacity: 16, waitlistCapacity: 4,
    registered: 3, waitlisted: 0, feeMinor: 1000, currency: 'SGD', pricing: 'PAID', address: null, city: 'Singapore',
    lat: 1.3, lng: 103.8, country: 'SG', regPolicy: null, detailFetchedAt: null, ...over,
  };
}
