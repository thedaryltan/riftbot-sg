import { describe, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { RateLimiter } from '../../src/riot/limiter.js';
import { RiotClient, RiotError, type Op } from '../../src/riot/client.js';

const load = (n: string) => JSON.parse(readFileSync(new URL(`../fixtures/${n}`, import.meta.url), 'utf8'));
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const REGION = { lat: 1.3521, lng: 103.8198, radiusM: 40000 };

function fakeLimiter() {
  let t = 0;
  const starts: number[] = [];
  const sleep = async (ms: number) => { t += ms; };
  const limiter = new RateLimiter(1000, () => t, sleep);
  return { limiter, starts, now: () => t, sleep };
}

describe('RateLimiter', () => {
  test('spaces calls >=1000ms', async () => {
    let t = 0;
    const starts: number[] = [];
    const l = new RateLimiter(1000, () => t, async (ms) => { t += ms; });
    await Promise.all([1, 2, 3].map(() => l.schedule(async () => { starts.push(t); })));
    expect(starts).toEqual([0, 1000, 2000]);
    t += 5000;
    await l.schedule(async () => { starts.push(t); });
    expect(starts[3]).toBe(7000);
  });

  test('runs serially and survives a failing task', async () => {
    const l = new RateLimiter(0);
    const order: string[] = [];
    const a = l.schedule(async () => { order.push('a'); throw new Error('x'); });
    const b = l.schedule(async () => { order.push('b'); return 1; });
    await expect(a).rejects.toThrow('x');
    await expect(b).resolves.toBe(1);
    expect(order).toEqual(['a', 'b']);
  });
});

describe('RiotClient', () => {
  const mk = (fetchMock: any, over: Partial<ConstructorParameters<typeof RiotClient>[0]> = {}) => {
    const f = fakeLimiter();
    const client = new RiotClient({
      limiter: f.limiter, fetch: fetchMock, version: '0.1.0',
      getHash: (op: Op) => (op === 'CompeteTournamentSearch' ? 'hashS' : 'hashD'),
      onHashRejected: async () => null, sleep: f.sleep, ...over,
    });
    return { client, ...f };
  };

  test('builds the GET request with headers and variables', async () => {
    const fetchMock = vi.fn(async () => json(load('search-page.json')));
    const { client } = mk(fetchMock);
    const page = await client.searchPage(REGION, 'CUR');
    expect(page.nodes.length).toBe(20);
    expect(page.hasNextPage).toBe(true);
    expect(typeof page.endCursor).toBe('string');
    const [url, init] = fetchMock.mock.calls[0] as any;
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe('https://events.playriftbound.com/api/gql');
    expect(JSON.parse(u.searchParams.get('variables')!)).toEqual({
      sport: 'rb', first: 100, after: 'CUR',
      filter: { rb: { coords: { latitude: 1.3521, longitude: 103.8198 }, distanceMeters: 40000 } },
      sortBy: { rb: 'DATE' },
    });
    expect(JSON.parse(u.searchParams.get('extensions')!)).toEqual({ persistedQuery: { version: 1, sha256Hash: 'hashS' } });
    expect(init.headers).toMatchObject({
      'apollo-require-preflight': 'true', 'apollographql-client-name': 'riftbot-sg', 'apollographql-client-version': '0.1.0',
    });
  });

  test('omits after on the first page; detail variables', async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.includes('tournamentId') ? json(load('detail-closed.json')) : json(load('search-page.json')));
    const { client } = mk(fetchMock);
    await client.searchPage(REGION, null);
    expect('after' in JSON.parse(new URL((fetchMock.mock.calls[0] as any)[0]).searchParams.get('variables')!)).toBe(false);
    const d: any = await client.detail('abc');
    expect(d.registrationPolicy).toBe('CLOSED');
    expect(JSON.parse(new URL((fetchMock.mock.calls[1] as any)[0]).searchParams.get('variables')!)).toEqual({ tournamentId: 'abc', includeAdminFields: false });
  });

  test('retries once with rediscovered hash', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(load('unknown-hash.json'), 404))
      .mockResolvedValueOnce(json(load('search-page.json')));
    const onHashRejected = vi.fn(async () => 'newHash');
    const { client } = mk(fetchMock, { onHashRejected });
    const page = await client.searchPage(REGION, null);
    expect(page.nodes.length).toBe(20);
    expect(onHashRejected).toHaveBeenCalledWith('CompeteTournamentSearch');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(new URL((fetchMock.mock.calls[1] as any)[0]).searchParams.get('extensions')!).persistedQuery.sha256Hash).toBe('newHash');
  });

  test('does not retry twice when the new hash is also rejected', async () => {
    const fetchMock = vi.fn(async () => json(load('unknown-hash.json'), 404));
    const { client } = mk(fetchMock, { onHashRejected: async () => 'again' });
    await expect(client.searchPage(REGION, null)).rejects.toMatchObject({ kind: 'hash' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('throws RiotError(hash) when rediscovery returns null', async () => {
    const fetchMock = vi.fn(async () => json(load('unknown-hash.json'), 404));
    const { client } = mk(fetchMock);
    const err = await client.searchPage(REGION, null).catch((e) => e);
    expect(err).toBeInstanceOf(RiotError);
    expect(err.kind).toBe('hash');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('backs off on 429 then succeeds', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('slow down', { status: 429 }))
      .mockResolvedValueOnce(new Response('oops', { status: 503 }))
      .mockResolvedValueOnce(json(load('search-page.json')));
    const sleeps: number[] = [];
    const sleep = async (ms: number) => { sleeps.push(ms); };
    const { client } = mk(fetchMock, { sleep, limiter: new RateLimiter(0) });
    const page = await client.searchPage(REGION, null);
    expect(page.nodes.length).toBe(20);
    expect(sleeps).toEqual([2000, 4000]);
  });

  test('honours Retry-After and gives up after 3 attempts', async () => {
    const fetchMock = vi.fn(async () => new Response('x', { status: 429, headers: { 'retry-after': '7' } }));
    const sleeps: number[] = [];
    const { client } = mk(fetchMock, { sleep: async (ms: number) => { sleeps.push(ms); }, limiter: new RateLimiter(0) });
    const err = await client.detail('x').catch((e) => e);
    expect(err).toMatchObject({ kind: 'http', status: 429 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([7000, 7000]);
  });

  test('network failure -> RiotError(network); graphql error -> RiotError(graphql)', async () => {
    const { client } = mk(vi.fn(async () => { throw new TypeError('fetch failed'); }), { limiter: new RateLimiter(0), sleep: async () => {} });
    await expect(client.detail('x')).rejects.toMatchObject({ kind: 'network' });
    const { client: c2 } = mk(vi.fn(async () => json({ errors: [{ message: 'boom', extensions: { code: 'INTERNAL' } }] })));
    await expect(c2.detail('x')).rejects.toMatchObject({ kind: 'graphql' });
  });

  test('detail returns null when the event is not found', async () => {
    const { client } = mk(vi.fn(async () => json({ data: { competeTournaments: [] } })));
    expect(await client.detail('x')).toBeNull();
  });

  test('fetchText goes through the limiter', async () => {
    const fetchMock = vi.fn(async () => new Response('<html>', { status: 200 }));
    const { client, now } = mk(fetchMock);
    await client.fetchText('https://events.playriftbound.com/en-US/events');
    await client.fetchText('https://events.playriftbound.com/en-US/events');
    expect(now()).toBe(1000);
  });
});
