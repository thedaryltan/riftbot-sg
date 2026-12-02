// Records live Riot fixtures into test/fixtures. Run: NODE_USE_ENV_PROXY=1 npx tsx scripts/record-fixtures.ts
// (NODE_USE_ENV_PROXY is only needed behind an HTTPS proxy.) At most 1 request/second.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ENDPOINT = 'https://events.playriftbound.com/api/gql';
const SEARCH_HASH = '868030f676276bec926c740aada7129713d4097f6e2dd7c3a0451c4fb43852eb';
const DETAIL_HASH = '420b49ecac6d8601e2059ad31f599d4854938e70e69938e47293c22dc0ea0843';
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'test', 'fixtures');
const KEEP_NODES = 20;

let last = 0;
async function gql(variables: unknown, hash: string): Promise<any> {
  const wait = last + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  last = Date.now();
  const url = `${ENDPOINT}?${new URLSearchParams({
    variables: JSON.stringify(variables),
    extensions: JSON.stringify({ persistedQuery: { version: 1, sha256Hash: hash } }),
  })}`;
  const res = await fetch(url, {
    headers: {
      'apollo-require-preflight': 'true',
      'apollographql-client-name': 'riftbot-sg',
      'apollographql-client-version': '0.1.0',
    },
  });
  return res.json();
}

function write(name: string, data: unknown): void {
  writeFileSync(join(OUT, name), JSON.stringify(data, null, 2) + '\n');
  console.log('wrote', name);
}

mkdirSync(OUT, { recursive: true });
const searchVars = {
  sport: 'rb', first: 100,
  filter: { rb: { coords: { latitude: 1.3521, longitude: 103.8198 }, distanceMeters: 40000 } },
  sortBy: { rb: 'DATE' },
};
const page = await gql(searchVars, SEARCH_HASH);
const conn = page?.data?.competeTournamentSearch;
const edges: any[] = conn?.edges ?? [];
if (!edges.length) throw new Error('no search results: ' + JSON.stringify(page).slice(0, 300));
const nodeOf = (e: any) => e.node ?? e;
const tourn = (e: any) => nodeOf(e).tournament;
const hasWait = (e: any) => (tourn(e).registrantCounts ?? []).some((c: any) => c.status === 'WAITLISTED' && c.count > 0);
const noFee = (e: any) => tourn(e).entryFee == null;

// Trim to ~20 nodes, keeping a waitlisted one and a null-fee one if present.
const keep = edges.slice(0, KEEP_NODES);
for (const pick of [edges.find(hasWait), edges.find(noFee)]) {
  if (pick && !keep.includes(pick)) keep[keep.length - 1] = pick;
}
const trimmed = JSON.parse(JSON.stringify(page));
const tc = trimmed.data.competeTournamentSearch;
tc.edges = keep;
write('search-page.json', trimmed);

const waitEdge = edges.find(hasWait);
if (!waitEdge) throw new Error('no WAITLISTED event in first page');
const detailVars = (id: string) => ({ tournamentId: id, includeAdminFields: false });
write('detail-waitlist.json', await gql(detailVars(tourn(waitEdge).id), DETAIL_HASH));

let closed: any = null;
for (const e of edges) {
  const d = await gql(detailVars(tourn(e).id), DETAIL_HASH);
  if (d?.data?.competeTournaments?.[0]?.registrationPolicy === 'CLOSED') { closed = d; break; }
}
if (!closed) throw new Error('no CLOSED event found in first page');
write('detail-closed.json', closed);

write('unknown-hash.json', await gql(searchVars, '0'.repeat(64)));
