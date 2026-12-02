import type { RateLimiter, Sleep } from './limiter.js';

export type Op = 'CompeteTournamentSearch' | 'GetCompeteTournamentForRiftboundPlayer';
export const ENDPOINT = 'https://events.playriftbound.com/api/gql';

export class RiotError extends Error {
  constructor(public kind: 'hash' | 'http' | 'graphql' | 'network', message: string, public status?: number) {
    super(message);
    this.name = 'RiotError';
  }
}

export interface RiotClientOpts {
  limiter: RateLimiter;
  fetch?: typeof fetch;
  getHash(op: Op): string;
  onHashRejected(op: Op): Promise<string | null>;
  version: string;
  sleep?: Sleep;
}

export interface SearchPage { nodes: unknown[]; endCursor: string | null; hasNextPage: boolean }
export interface Region { lat: number; lng: number; radiusM: number }

const HASH_CODES = new Set(['PERSISTED_QUERY_NOT_IN_LIST', 'PERSISTED_QUERY_ID_REQUIRED']);
const MAX_ATTEMPTS = 3;

export class RiotClient {
  private readonly doFetch: typeof fetch;
  private readonly sleep: Sleep;

  constructor(private readonly o: RiotClientOpts) {
    this.doFetch = o.fetch ?? ((...a) => fetch(...a));
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private headers(): Record<string, string> {
    return {
      'apollo-require-preflight': 'true',
      'apollographql-client-name': 'riftbot-sg',
      'apollographql-client-version': this.o.version,
    };
  }

  /** One rate-limited request with 429/5xx backoff (2s, 4s; Retry-After wins), max 3 attempts. */
  private async request(url: string, headers: Record<string, string>): Promise<Response> {
    for (let attempt = 1; ; attempt++) {
      let res: Response;
      try {
        res = await this.o.limiter.schedule(() => this.doFetch(url, { headers }));
      } catch (e) {
        if (attempt >= MAX_ATTEMPTS) throw new RiotError('network', (e as Error).message);
        await this.sleep(2000 * 2 ** (attempt - 1));
        continue;
      }
      if (res.status !== 429 && res.status < 500) return res;
      if (attempt >= MAX_ATTEMPTS) throw new RiotError('http', `HTTP ${res.status}`, res.status);
      const ra = Number(res.headers.get('retry-after'));
      await this.sleep(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 2000 * 2 ** (attempt - 1));
    }
  }

  private async gql(op: Op, variables: unknown): Promise<any> {
    let hash = this.o.getHash(op);
    for (let round = 0; ; round++) {
      const url = `${ENDPOINT}?${new URLSearchParams({
        variables: JSON.stringify(variables),
        extensions: JSON.stringify({ persistedQuery: { version: 1, sha256Hash: hash } }),
      })}`;
      const res = await this.request(url, this.headers());
      let body: any = null;
      try { body = await res.json(); } catch { /* non-JSON body */ }
      const errors: any[] = Array.isArray(body?.errors) ? body.errors : [];
      if (errors.some((e) => HASH_CODES.has(e?.extensions?.code))) {
        if (round > 0) throw new RiotError('hash', `${op}: hash still rejected after rediscovery`);
        const fresh = await this.o.onHashRejected(op);
        if (!fresh) throw new RiotError('hash', `${op}: persisted query hash rejected and not recoverable`);
        hash = fresh;
        continue;
      }
      if (!res.ok) throw new RiotError('http', `HTTP ${res.status}`, res.status);
      if (errors.length && body?.data == null) {
        throw new RiotError('graphql', errors.map((e) => e?.message ?? 'error').join('; '));
      }
      if (body == null || typeof body !== 'object') throw new RiotError('graphql', 'invalid response body');
      return body.data;
    }
  }

  async searchPage(region: Region, after: string | null): Promise<SearchPage> {
    const variables: Record<string, unknown> = {
      sport: 'rb', first: 100,
      ...(after ? { after } : {}),
      filter: { rb: { coords: { latitude: region.lat, longitude: region.lng }, distanceMeters: region.radiusM } },
      sortBy: { rb: 'DATE' },
    };
    const data = await this.gql('CompeteTournamentSearch', variables);
    const conn = data?.competeTournamentSearch;
    if (!conn || !Array.isArray(conn.edges)) throw new RiotError('graphql', 'search response missing competeTournamentSearch');
    return {
      nodes: conn.edges.map((e: any) => e?.node).filter((n: unknown) => n != null),
      endCursor: conn.pageInfo?.endCursor ?? null,
      hasNextPage: conn.pageInfo?.hasNextPage === true,
    };
  }

  async detail(id: string): Promise<unknown | null> {
    const data = await this.gql('GetCompeteTournamentForRiftboundPlayer', { tournamentId: id, includeAdminFields: false });
    return data?.competeTournaments?.[0] ?? null;
  }

  /** Rate-limited plain GET (event page, JS chunks) for hash discovery. */
  async fetchText(url: string): Promise<string> {
    const res = await this.request(url, { 'user-agent': `riftbot-sg/${this.o.version}` });
    if (!res.ok) throw new RiotError('http', `HTTP ${res.status} for ${url}`, res.status);
    return res.text();
  }
}
