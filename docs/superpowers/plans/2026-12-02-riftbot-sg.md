# riftbot-sg Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build an invite-only, button-first Telegram bot that searches Singapore Riftbound events from Riot's playriftbound API, with per-user watches, reminders, player search and a Claude-powered assistant. It runs on a Raspberry Pi 5.

**Architecture:** One Node 22 TypeScript process. Background jobs sweep Riot's GraphQL API into SQLite through one global rate limiter. Pure `domain/` functions decide filters, diffs and alerts. The grammY bot renders screens through pure `render*` functions, and its handlers are thin. The assistant calls the same service layer through Zod tools, and any write waits for a confirm button.

**Tech Stack:** Node 22, TypeScript (strict, ESM), grammY, better-sqlite3, zod, luxon, pino, @anthropic-ai/sdk, vitest, Docker (arm64).

**Spec:** `docs/superpowers/specs/2026-12-02-riftbot-sg-design.md`. Read it before starting any task. Section numbers (§) below refer to it.

## Global Constraints

- Riot endpoint `https://events.playriftbound.com/api/gql`, GET, headers `apollo-require-preflight: true`, `apollographql-client-name: riftbot-sg`, `apollographql-client-version: <package.json version>`. Never impersonate Riot's client.
- Bundled default hashes: `CompeteTournamentSearch` = `868030f676276bec926c740aada7129713d4097f6e2dd7c3a0451c4fb43852eb`, `GetCompeteTournamentForRiftboundPlayer` = `420b49ecac6d8601e2059ad31f599d4854938e70e69938e47293c22dc0ea0843`.
- Every Riot request (API, page and chunk fetches) goes through the single `RateLimiter`: at least 1000 ms between requests, globally.
- Singapore region: centre `1.3521, 103.8198`, `distanceMeters: 40000`, page size 100.
- All times are stored as UTC ISO strings and displayed in `Asia/Singapore`. "Today", "weekend" and the AI daily limit all use SGT days.
- Event link: `https://playriftbound.com/en-US/events/<tournamentId>`.
- Show fees in the event's own currency, as listed. A null fee or `pricing: FREE` displays as "Free".
- Indonesian events are always excluded in v1. The default area is Singapore, and "+ Johor" adds MY.
- Registrant display names and tags are stored, shown and searchable. Store only `player.id`, `displayName`, `tagLine`, `status`, `waitlistPosition`.
- Telegram: private chats only (ignore groups). `callback_data` ≤ 64 bytes. Message text ≤ 4096 chars.
- Limits (config, defaults): 25 active watches per user, `AI_DAILY_LIMIT=20` (admin exempt), `AI_MODEL=claude-haiku-5-5`, `AI_EFFORT=low`.
- Intervals (config, defaults): sweep 15 min, watch check 2 min, time job 1 min, detail refresh 6 h for events ≤ 7 days away and 24 h otherwise, live-detail freshness 5 min.
- Reminders: day before at 20:00 SGT, and 2 h before. The user picks either, both (default) or none.
- Exact copy: invite-only reply `This bot is invite-only.`. AI limit reply `You've used today's 20 assistant messages — the buttons still work 🙂` (the number comes from config). AI down reply `The assistant is unavailable right now — use the menu`. Haiku refusal reply `I can't help with that — try the menu`.

## Review Focus

1. **A partial or failed sweep** (hash rotation or a network error mid-pagination) must not mark events missing or send "may be cancelled" alerts. Only a sweep that ran to `hasNextPage=false` counts. Test: Task 6 `diffSweep ignores incomplete sweeps`, Task 8 `sweep job with page-3 failure marks nothing missing`.
2. **SGT day boundaries:** "Today", "This weekend" and the AI daily counter must use SGT, not UTC. An event at 01:00 SGT Saturday is stored as Friday 17:00 UTC. Test: Task 5 `resolveWhen uses SGT boundaries`, Task 13 `ai usage resets at SGT midnight`.
3. **Telegram size limits:** long descriptions, 36-player lists and long event names must not exceed 4096 chars or 64-byte callback data. Test: Task 10 `renderEventDetail truncates to 4096`, Task 9 `all callback data ≤ 64 bytes`.
4. **Stale buttons:** tapping an old message's button after the event or watch is gone must show "No longer available" and Home, not crash. Test: Task 11 `stale watch callback answers gracefully`, Task 10 `unknown event id shows not available`.
5. **Null/odd Riot fields** (`entryFee: null`, an empty `registrantCounts`, missing `tournamentLocation`, `participantCapacity` 0) must map to safe values, not throw. Test: Task 3 `mapSearchNode tolerates nulls`.

---

## File Structure

```
package.json, tsconfig.json, vitest.config.ts, .env.example, Dockerfile, docker-compose.yml, README.md
docs/deployment.md          deployment guide (Pi, EC2, VPS, operations, troubleshooting)
scripts/setup.sh            on-host interactive setup + deploy (idempotent)
scripts/deploy-remote.sh    laptop → host over SSH, runs setup.sh there
scripts/update.sh, scripts/backup-now.sh, scripts/logs.sh
scripts/lib/env.sh          shared helpers: prompt, read/write .env, validate
assets/branding/PROMPT.md   brief for generating avatar / description picture / banner
src/
  config.ts                 env → Config (zod)
  log.ts                    pino logger
  time.ts                   SGT helpers (luxon)
  main.ts                   wires db, riot, jobs, bot; starts long polling
  health.ts                 container healthcheck (exit 0 if last good sweep ≤ 45 min old)
  domain/
    types.ts                shared domain types (Event, Filters, Watch, …)
    area.ts                 country / area classification
    filters.ts              resolveWhen, matchesFilters, badges, summarizeFilters
    players.ts              player text matching
    diff.ts                 diffSweep
    alerts.ts               watch evaluation, dedupe keys, quiet hours, reminders
  db/
    db.ts                   open + migrations (PRAGMA user_version)
    migrations.ts           SQL migration list
    repos/*.ts              one file per aggregate (see Task 2)
  riot/
    limiter.ts              RateLimiter
    client.ts               RiotClient (gql GET, backoff, hash retry)
    hashes.ts               discoverHashes (manifest crawl)
    map.ts                  raw GraphQL → domain types
  services/
    events.ts               search, get (with live refresh), players
    watches.ts, users.ts, settings.ts, registrations.ts, favourites.ts
  jobs/
    scheduler.ts            interval runner with no-overlap
    sweep.ts, details.ts, watchCheck.ts, timeJob.ts, cleanup.ts
    notifier.ts             AlertSink: batching, quiet-hours queue, admin alerts
  bot/
    bot.ts                  grammY setup, access middleware, router
    callbacks.ts            encode/decode callback data
    ui.ts                   Screen type, keyboard helpers
    screens/*.ts            home, find, results, event, players, stores, myEvents, watches, settings, admin
  ai/
    tools.ts                zod tools → services; pending actions
    assistant.ts            message loop, history, limits
scripts/record-fixtures.ts  records live Riot fixtures into test/fixtures
test/…                      mirrors src/
```

Shared types (Task 1 defines them in `src/domain/types.ts`, and every later task uses these names):

```ts
export type TournamentType = 'NEXUS_NIGHT'|'PRE_RIFT'|'SUMMONER_SKIRMISH'|'NEXUS_CUP'|'CHALLENGE_SERIES'|'LEARN_TO_PLAY'|'OPEN_PLAY'|string;
export type RegPolicy = 'OPEN'|'CLOSED'|null;            // null = detail not fetched yet
export type Country = 'SG'|'MY'|'ID'|'OTHER'|null;
export interface Store { id: string; regionId: string; name: string; address: string|null; city: string|null; lat: number|null; lng: number|null }
export interface RiftEvent {
  id: string; regionId: string; storeId: string; storeName: string; name: string;
  startsAt: string; type: TournamentType; format: string; playerFormat: string;
  capacity: number; waitlistCapacity: number; registered: number; waitlisted: number;
  feeMinor: number|null; currency: string|null; pricing: string|null;
  address: string|null; city: string|null; lat: number|null; lng: number|null;
  country: Country;                                          // from detail countryCode, else inferred (area.ts)
  regPolicy: RegPolicy; detailFetchedAt: string|null;
}
export interface Registrant { playerId: string; displayName: string; tagLine: string|null; status: 'REGISTERED'|'WAITLISTED'; waitlistPosition: number|null }
export interface EventDetail {
  eventId: string; description: string|null; regPolicy: 'OPEN'|'CLOSED'; countryCode: string|null;
  registrationStartAt: string|null; registrationEndAt: string|null; matchFormat: string|null; structure: string|null;
  roundCount: number|null; deckSubmissionPolicy: string|null; status: string|null; endsAt: string|null;
  registered: number; waitlisted: number; capacity: number; waitlistCapacity: number; registrants: Registrant[];
}
export type When = { preset: 'today'|'weekend'|'7d'|'14d'|'all' } | { from: string; to: string };
export interface Filters {
  types?: string[]; formats?: string[]; playerFormats?: string[]; when: When;
  reg: 'open'|'closed'|'any'; spots: 'has'|'full'|'any'; waitlistOnly?: boolean;
  maxRegistered?: number; minSpotsLeft?: number; maxFeeMinor?: number; freeOnly?: boolean;
  storeIds?: string[]; area: 'SG'|'SG_MY'; text?: string; playerId?: string;
}
export const DEFAULT_FILTERS: Filters = { when: { preset: '14d' }, reg: 'any', spots: 'any', area: 'SG' };
export type WatchKind = 'new_events'|'spot'|'reg_open';
export interface Watch { id: number; userId: number; kind: WatchKind; name: string|null; filters: Filters|null; eventId: string|null; paused: boolean; createdAt: string; lastFiredAt: string|null }
export type AlertKind = 'new_event'|'spot_open'|'reg_open'|'event_changed'|'event_missing'|'reminder_day'|'reminder_2h'|'register_followup';
export interface Alert { userId: number; kind: AlertKind; eventId: string; watchId: number|null; payload?: Record<string, unknown> }
export interface UserSettings { reminders: 'both'|'day'|'2h'|'none'; quiet: { enabled: boolean; start: string; end: string }; defaultArea: 'SG'|'SG_MY'; defaultFilters: Filters|null; alertsPaused: boolean }
```

---

### Task 1: Project scaffold, config, time helpers, domain types

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore` (node_modules, data, .env), `.env.example`, `src/config.ts`, `src/log.ts`, `src/time.ts`, `src/domain/types.ts`
- Test: `test/config.test.ts`, `test/time.test.ts`

**Interfaces:**
- Produces: `loadConfig(env: NodeJS.ProcessEnv): Config` with fields `telegramToken, adminTelegramId: number, anthropicApiKey?: string, aiModel, aiEffort, aiDailyLimit, healthcheckUrl?, dataDir ('./data'), sweepMinutes(15), watchCheckMinutes(2), detailNearHours(6), detailFarHours(24), liveDetailFreshMinutes(5), maxWatches(25)`; `SGT = 'Asia/Singapore'`; `toSgt(iso): DateTime`; `sgtDayKey(iso): string` (yyyy-MM-dd); `formatSgt(iso, fmt?): string` (default `ccc d LLL h:mma`); all types above.

- [ ] **Step 1:** `npm init`, add deps `grammy better-sqlite3 zod luxon pino @anthropic-ai/sdk` and dev deps `typescript vitest @types/node @types/better-sqlite3 @types/luxon tsx`. Scripts: `build: tsc`, `start: node dist/main.js`, `dev: tsx src/main.ts`, `test: vitest run`. tsconfig: `strict`, `module/moduleResolution: NodeNext`, `target ES2022`, `outDir dist`.
- [ ] **Step 2: Write failing tests**

```ts
test('loadConfig applies defaults and requires token+admin', () => {
  const c = loadConfig({ TELEGRAM_BOT_TOKEN: 't', ADMIN_TELEGRAM_ID: '42' });
  expect(c.aiModel).toBe('claude-haiku-5-5'); expect(c.aiEffort).toBe('low'); expect(c.aiDailyLimit).toBe(20);
  expect(c.maxWatches).toBe(25); expect(c.sweepMinutes).toBe(15); expect(c.adminTelegramId).toBe(42);
  expect(() => loadConfig({})).toThrow();
});
test('sgtDayKey crosses UTC midnight correctly', () => {
  expect(sgtDayKey('2026-12-04T17:00:00Z')).toBe('2026-12-05');
  expect(formatSgt('2026-12-02T11:30:00Z')).toBe('Wed 2 Dec 7:30PM');
});
```
- [ ] **Step 3:** Run `npx vitest run test/config.test.ts test/time.test.ts`. Expected: FAIL (modules missing).
- [ ] **Step 4:** Implement `config.ts` (zod schema over env, numeric coercion), `time.ts` (luxon), `log.ts` (pino, level from `LOG_LEVEL`), `types.ts` (verbatim from File Structure). `.env.example` lists every env var with its default and no secrets.
- [ ] **Step 5:** Run the tests. Expected: PASS. Then `npx tsc --noEmit`. Expected: no errors.
- [ ] **Step 6:** Commit `chore: scaffold project, config, time helpers, domain types`.

---

### Task 2: SQLite schema and repositories

**Files:**
- Create: `src/db/db.ts`, `src/db/migrations.ts`, `src/db/repos/{events,stores,players,users,invites,favourites,watches,registrations,alerts,aiUsage,settings,kv,uiState}.ts`
- Test: `test/db/repos.test.ts`

**Interfaces:**
- Produces: `openDb(path: string): Database` (`':memory:'` allowed; runs migrations; WAL; foreign keys on). Repos are plain functions taking `db` first:
  - events: `upsertEvents(db, events: RiftEvent[], seenAt: string): void` (sets `first_seen_at` on insert, `last_seen_at`, clears `missing_since`, keeps `raw_json`); `getEvent(db, id): RiftEvent|null`; `listUpcoming(db, regionId, nowIso): RiftEvent[]`; `markMissing(db, ids: string[], at: string): void`; `getMissingSince(db, id): string|null`; `applyDetail(db, d: EventDetail, fetchedAt: string): void` (updates regPolicy, country, counts; replaces `event_registrants` for the event; upserts `players`); `getDetail(db, id): EventDetail|null`; `eventsNeedingDetail(db, nowIso, nearHours, farHours, limit): string[]` (never-fetched first, by soonest start; then stale near; then stale far); `deletePast(db, beforeIso): number`.
  - stores: `upsertStores(db, stores: Store[])`, `listStores(db, regionId): Store[]`, `searchStores(db, q): Store[]`, `getStore(db, id)`.
  - players: `searchPlayers(db, q: string, nowIso): {playerId, displayName, tagLine, upcomingCount}[]`; `eventsForPlayer(db, playerId, nowIso): {event: RiftEvent, status, waitlistPosition}[]`; `registrantsFor(db, eventId): Registrant[]`.
  - users: `isAllowed(db, tgId): boolean`, `addUser(db, tgId, name)`, `removeUser(db, tgId)` (cascade deletes the user's rows), `listUsers(db)`.
  - invites: `createInvite(db, nowIso): string` (10-char base32 code, 7-day expiry), `redeemInvite(db, code, tgId, nowIso): boolean` (single use).
  - favourites: `add/remove/list(db, userId, storeId)`.
  - watches: `createWatch(db, w: Omit<Watch,'id'|'createdAt'|'lastFiredAt'>, nowIso): Watch`, `listWatches(db, userId)`, `listActiveWatches(db, kind?)`, `setPaused`, `deleteWatch(db, userId, id): boolean`, `touchFired(db, id, at)`, `countActive(db, userId)`; plus a `watch_baseline(watch_id, event_id)` table: `addBaseline(db, watchId, eventIds)`, `isBaseline(db, watchId, eventId)`.
  - registrations: `mark(db, userId, eventId)`, `unmark`, `listForUser(db, userId, nowIso)`, `usersRegisteredFor(db, eventId)`.
  - alerts: `wasSent(db, key: string): boolean`, `recordSent(db, key, at)`; `queueHeld(db, userId, text)`, `takeHeld(db, userId): string[]`.
  - aiUsage: `incr(db, userId, dayKey): number`, `get(db, userId, dayKey): number`.
  - settings: `getSettings(db, userId): UserSettings` (defaults: reminders `both`, quiet off `23:00–08:00`, area `SG`), `saveSettings`.
  - kv: `kvGet(db, key)`, `kvSet(db, key, value)`.
  - uiState: `getUi(db, userId): { draft: Filters; awaiting: null|'text'|'player'|'store'|'watchName'; page?: number; lastQuery?: Filters }`, `setUi(db, userId, patch)`.

- [ ] **Step 1: Write failing tests**, one per behaviour:

```ts
test('upsertEvents sets first_seen once and clears missing', ...);       // insert, markMissing, upsert again → missing null, first_seen unchanged
test('applyDetail replaces registrants and upserts renamed player', ...); // same playerId, new displayName → searchPlayers finds new name only
test('searchPlayers: partial, name#tag, case-insensitive, same name different tags', ...);
test('eventsNeedingDetail orders never-fetched by soonest start, then stale near, then stale far', ...);
test('redeemInvite is single-use and expires after 7 days', ...);
test('removeUser deletes their watches, favourites, registrations', ...);
test('getSettings returns defaults for new user', () => expect(getSettings(db, 1).reminders).toBe('both'));
```
- [ ] **Step 2:** Run `npx vitest run test/db`. Expected: FAIL.
- [ ] **Step 3:** Implement the migrations (one `CREATE TABLE` per spec §8 table plus `watch_baseline`, `held_alerts`, `ui_state`, `admin_alerts`), indices on `events(region_id, starts_at)`, `event_registrants(player_id)`, and `players(lower(display_name))`, then the repos. Player text match: lower-cased `display_name || '#' || coalesce(tag_line,'')` LIKE `%q%`.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(db): schema, migrations and repositories`.

---

### Task 3: Riot client, rate limiter, mappers, fixtures

**Files:**
- Create: `src/riot/limiter.ts`, `src/riot/client.ts`, `src/riot/map.ts`, `scripts/record-fixtures.ts`, `test/fixtures/{search-page.json,detail-waitlist.json,detail-closed.json,unknown-hash.json}`
- Test: `test/riot/map.test.ts`, `test/riot/client.test.ts`

**Interfaces:**
- Produces:
  - `class RateLimiter { constructor(minGapMs = 1000, now = Date.now, sleep?); schedule<T>(fn: () => Promise<T>): Promise<T> }`: serial, with ≥ minGap between starts.
  - `class RiotClient { constructor(opts: { limiter: RateLimiter; fetch?: typeof fetch; getHash(op: Op): string; onHashRejected(op: Op): Promise<string|null>; version: string }); searchPage(region: {lat,lng,radiusM}, after: string|null): Promise<{nodes: unknown[]; endCursor: string|null; hasNextPage: boolean}>; detail(id: string): Promise<unknown|null>; fetchText(url: string): Promise<string> }`, with `type Op = 'CompeteTournamentSearch'|'GetCompeteTournamentForRiftboundPlayer'` and `class RiotError extends Error { kind: 'hash'|'http'|'graphql'|'network'; status?: number }`.
  - Behaviour: on a GraphQL error code `PERSISTED_QUERY_NOT_IN_LIST` or `PERSISTED_QUERY_ID_REQUIRED`, call `onHashRejected(op)`. If it returns a hash, retry once; otherwise throw `RiotError('hash')`. On 429/5xx, back off 2s/4s/8s (honour `Retry-After`), up to 3 attempts.
  - `mapSearchNode(node, regionId): { event: RiftEvent; store: Store }` and `mapDetail(raw): EventDetail`. Counts come from `registrantCounts` (missing status = 0). Store id = `organizer.id`. Location = `tournamentLocation`. `country` is set by `area.ts` in Task 5, so the mapper sets `null` here.

- [ ] **Step 1:** Write `scripts/record-fixtures.ts`: one search page (SG, first 100), detail for one event with WAITLISTED > 0, detail for one CLOSED event, and one call with hash `'0'.repeat(64)`. It writes to `test/fixtures/`. Run `npx tsx scripts/record-fixtures.ts`. Expected: 4 files written. (This needs network access to events.playriftbound.com.)
- [ ] **Step 2: Write failing tests**

```ts
test('mapSearchNode maps counts, fee and location', ...);     // first node of search-page.json: registered/capacity match registrantCounts
test('mapSearchNode tolerates nulls', () => {                  // entryFee null, registrantCounts [], tournamentLocation null, capacity 0
  const { event } = mapSearchNode(nullishNode, 'sg');
  expect(event).toMatchObject({ feeMinor: null, currency: null, registered: 0, waitlisted: 0, address: null, capacity: 0 });
});
test('mapDetail keeps registrants with waitlist positions and only allowed fields', ...); // keys of registrants[0] exactly playerId,displayName,tagLine,status,waitlistPosition
test('RateLimiter spaces calls ≥1000ms', ...);                 // fake clock
test('client retries once with rediscovered hash', ...);       // fetch mock returns unknown-hash.json then search-page.json
test('client throws RiotError(hash) when rediscovery returns null', ...);
test('client backs off on 429 then succeeds', ...);
```
- [ ] **Step 3:** Run `npx vitest run test/riot`. Expected: FAIL.
- [ ] **Step 4:** Implement it. Build the URL with `URLSearchParams({ variables: JSON.stringify(v), extensions: JSON.stringify({ persistedQuery: { version: 1, sha256Hash } }) })`. Search variables are exactly as in spec §5.1. Detail variables are `{ tournamentId, includeAdminFields: false }`.
- [ ] **Step 5:** Run the tests. Expected: PASS.
- [ ] **Step 6:** Commit `feat(riot): rate-limited GraphQL client, mappers, recorded fixtures`.

---

### Task 4: Persisted-query hash discovery

**Files:**
- Create: `src/riot/hashes.ts`, `test/fixtures/hash/{page.html,chunk-a.js,chunk-b.js}` (synthetic: the page references chunk-a, chunk-a references `chunk-b.js` by name, and chunk-b holds the manifest entries)
- Test: `test/riot/hashes.test.ts`

**Interfaces:**
- Consumes: `RiotClient.fetchText`.
- Produces: `discoverHashes(fetchText: (url) => Promise<string>, opts?: { maxChunks?: number /*80*/ }): Promise<Partial<Record<Op, string>>>`; `HashStore` with `get(op): string` (kv `hash:<op>`, else the bundled default) and `set(op, hash)`; `makeOnHashRejected(db, client, notifyAdmin): (op) => Promise<string|null>`. That last function runs discovery at most once per 10 minutes, saves both hashes, and notifies the admin with "hash rotated, recovered" or "hash rotation: recovery failed".

- [ ] **Step 1: Write failing tests**

```ts
test('finds manifest through a nested chunk reference', async () => {
  const h = await discoverHashes(fakeFetchFromFixtures);
  expect(h.CompeteTournamentSearch).toMatch(/^[0-9a-f]{64}$/);
  expect(h.GetCompeteTournamentForRiftboundPlayer).toMatch(/^[0-9a-f]{64}$/);
});
test('stops after maxChunks and returns {}', ...);
test('HashStore falls back to bundled defaults', ...);
test('onHashRejected throttles discovery to once per 10 minutes', ...);
```
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement a breadth-first crawl. Start from `https://events.playriftbound.com/en-US/events`. Seed URLs: `/_next/static/chunks/[\w.~-]+\.js`. Nested references: any `[\w-]{8,20}\.js` string in a chunk, resolved under `/_next/static/chunks/`. Stop when both ops are found. Manifest regex: `"id":"([0-9a-f]{64})","name":"(Op)"`.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(riot): persisted-query hash discovery and storage`.

---

### Task 5: Domain filters, area, badges, player matching

**Files:**
- Create: `src/domain/area.ts`, `src/domain/filters.ts`, `src/domain/players.ts`
- Test: `test/domain/filters.test.ts`, `test/domain/area.test.ts`

**Interfaces:**
- Produces:
  - `classifyCountry(e: Pick<RiftEvent,'address'|'city'|'lat'|'lng'>, countryCode?: string|null): Country`. Rules in order: a `countryCode` (SG/MY/ID) wins. Otherwise address/city matches `/singapore|singapura/i` → SG, `/malaysia|johor|iskandar|skudai|masai/i` → MY, `/indonesia|batam|kepulauan riau/i` → ID. Otherwise, inside the bbox lat 1.20–1.48 and lng 103.60–104.05 → SG. Otherwise null.
  - `inArea(country: Country, area: 'SG'|'SG_MY'): boolean`. Null counts as SG for `SG` and `SG_MY`. ID is always false.
  - `resolveWhen(w: When, nowIso): { from: string; to: string }` (SGT; `weekend` = the upcoming Sat 00:00 to Sun 23:59:59, or the current weekend if today is Sat/Sun; `all` = now to +180 d).
  - `matchesFilters(e: RiftEvent, f: Filters, nowIso, ctx: { playerEventIds?: Set<string> }): boolean`. The `reg` and `spots` dimensions are independent (spec §6.3): `reg:'open'` → `regPolicy !== 'CLOSED'`; `reg:'closed'` → `regPolicy === 'CLOSED'`; `spots:'has'` → `registered < capacity`; `spots:'full'` → `capacity > 0 && registered >= capacity`. Text matches name, storeName and address, case-insensitive. `playerId` requires `ctx.playerEventIds.has(e.id)`.
  - `badges(e): string` → a combination of `🟢 open` / `🔒 closed` and `⛔ full` (e.g. `🔒 closed · ⛔ full`).
  - `summarizeFilters(f, storeNames: Map<string,string>): string`, e.g. `Skirmish · Abyss Collectibles · open · has spots`.

- [ ] **Step 1: Write failing tests**

```ts
test.each([
  ['OPEN', 10, 16, {reg:'open', spots:'has'}, true],
  ['CLOSED', 10, 16, {reg:'closed', spots:'has'}, true],
  ['OPEN', 16, 16, {reg:'open', spots:'full'}, true],
  ['CLOSED', 16, 16, {reg:'closed', spots:'full'}, true],
  [null, 3, 16, {reg:'open', spots:'has'}, true],
  ['CLOSED', 3, 16, {reg:'open', spots:'any'}, false],
  ['OPEN', 16, 16, {reg:'any', spots:'has'}, false],
])('reg × spots: %s %d/%d', ...);
test('badges shows closed and full together', () => expect(badges(ev({regPolicy:'CLOSED', registered:16, capacity:16}))).toBe('🔒 closed · ⛔ full'));
test('resolveWhen uses SGT boundaries', () => {           // now = Fri 2026-12-04T16:30Z (Sat 00:30 SGT)
  const r = resolveWhen({preset:'today'}, '2026-12-04T16:30:00Z');
  expect(r.from).toBe('2026-12-04T16:30:00.000Z'); expect(r.to).toBe('2026-12-05T15:59:59.999Z');
});
test('classifyCountry: Batam address → ID, Johor → MY, Singapore postal → SG, unknown inside bbox → SG', ...);
test('inArea excludes ID always', ...);
test('maxRegistered, minSpotsLeft, freeOnly, maxFeeMinor, storeIds, text, playerId filters', ...);
```
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement it.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(domain): filters, area classification, badges`.

---

### Task 6: Domain diff and alert rules

**Files:**
- Create: `src/domain/diff.ts`, `src/domain/alerts.ts`
- Test: `test/domain/diff.test.ts`, `test/domain/alerts.test.ts`

**Interfaces:**
- Produces:
  - `diffSweep(prev: Map<string, RiftEvent>, next: RiftEvent[], complete: boolean, prevMissing: Map<string,string>): { added: RiftEvent[]; changed: { before: RiftEvent; after: RiftEvent; fields: ('startsAt'|'address'|'storeId')[] }[]; newlyMissing: string[]; confirmedMissing: string[] }`. If `complete` is false: `added`/`changed` are computed from the nodes seen, but `newlyMissing` and `confirmedMissing` stay empty. `confirmedMissing` = ids missing now that were already in `prevMissing` (the second consecutive complete sweep). Only events with `startsAt` in the future are considered.
  - `newEventAlerts(watches: Watch[], added: RiftEvent[], isBaseline: (watchId, eventId) => boolean, matches: (e, f) => boolean): Alert[]`.
  - `spotAlert(w: Watch, before: {registered, capacity}, after: {registered, capacity}, nowIso): Alert|null`: fires on full → has spots, if `lastFiredAt` is null or ≥ 30 min ago.
  - `regOpenAlert(w: Watch, before: RegPolicy, after: RegPolicy): Alert|null`: fires on `CLOSED` → `OPEN`.
  - `dueReminders(regs: {userId, event: RiftEvent, settings: UserSettings}[], nowIso): Alert[]`. `reminder_day` is due once now ≥ the SGT day before at 20:00 and the event hasn't started. `reminder_2h` is due once now ≥ start − 2 h and the event hasn't started. Both respect the `settings.reminders` choice.
  - `alertKey(a: Alert): string` = `${userId}:${watchId ?? '-'}:${eventId}:${kind}` (spot alerts append `:${floor(now/30min)}` so re-arms get a fresh key).
  - `inQuietHours(s: UserSettings, nowIso): boolean` (SGT, handles windows that cross midnight). `holdable(kind): boolean`: every kind except `reminder_2h`.

- [ ] **Step 1: Write failing tests**

```ts
test('diffSweep ignores incomplete sweeps', () => { const d = diffSweep(prev3, [e1], false, new Map()); expect(d.newlyMissing).toEqual([]); });
test('missing confirmed only on second consecutive complete sweep', ...);
test('changed detects startsAt / address / store moves', ...);
test('new-event watch skips baseline events and non-matching', ...);
test('spot alert fires on full→spots and throttles re-arm to 30 min', ...);
test('regOpen fires only CLOSED→OPEN', ...);
test('dueReminders honours both/day/2h/none and 20:00 SGT previous day', ...);
test('inQuietHours handles 23:00–08:00 across midnight', ...);
```
- [ ] **Step 2:** Run `npx vitest run test/domain`. Expected: FAIL.
- [ ] **Step 3:** Implement it.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(domain): sweep diff, watch and reminder rules`.

---

### Task 7: Services layer

**Files:**
- Create: `src/services/{events,watches,users,settings,registrations,favourites}.ts`
- Test: `test/services/*.test.ts`

**Interfaces:**
- Consumes: repos (Task 2), `matchesFilters`/`resolveWhen`/`classifyCountry` (Task 5), `RiotClient.detail` + `mapDetail` (Task 3).
- Produces (each takes a `Ctx = { db; riot: RiotClient; config: Config; now: () => string }`):
  - `searchEvents(ctx, f: Filters): RiftEvent[]` (sorted by startsAt; resolves `playerId` → event id set).
  - `getEventFresh(ctx, id): Promise<{ event: RiftEvent; detail: EventDetail|null; asOf: string|null }|null>`: live-refreshes through the client if the detail is older than `liveDetailFreshMinutes`. If Riot fails, it returns the stored data and logs a warning.
  - `findPlayers(ctx, q)`, `playerEvents(ctx, playerId)`.
  - `createWatch(ctx, userId, spec: { kind; filters?; eventId?; name? }): { ok: true; watch } | { ok: false; reason: 'limit'|'invalid' }`. This enforces `maxWatches`. For `new_events` it adds a baseline of every currently stored event id. For `spot` it requires a full event, and for `reg_open` an event with `regPolicy === 'CLOSED'`.
  - `pauseWatch`, `resumeWatch`, `deleteWatch`, `listWatches`.
  - `markRegistered(ctx, userId, eventId)`: also deletes the user's spot watch on that event. `unmarkRegistered`, `myEvents(ctx, userId)` (hides events that started more than 6 h ago).
  - `addFavourite`, `removeFavourite`, `listFavourites`; `getSettings`, `updateSettings(ctx, userId, patch: Partial<UserSettings>)`.
  - `invite(ctx): string` (deep-link code), `redeem(ctx, code, tgId, name): boolean`, `removeUser`, `listUsers`.

- [ ] **Step 1: Write failing tests**

```ts
test('createWatch enforces 25-watch limit', ...);
test('createWatch(new_events) baselines existing events', ...);
test('createWatch(spot) rejects non-full event', ...);
test('markRegistered removes the spot watch for that event', ...);
test('getEventFresh refreshes when older than 5 min and falls back on Riot error', ...);
test('searchEvents with playerId returns only that player\'s events', ...);
```
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement it.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(services): events, watches, registrations, users, settings`.

---

### Task 8: Jobs: scheduler, sweep, details, watch check, time, cleanup, notifier

**Files:**
- Create: `src/jobs/{scheduler,sweep,details,watchCheck,timeJob,cleanup,notifier}.ts`
- Test: `test/jobs/*.test.ts`

**Interfaces:**
- Consumes: services (Task 7), domain (Task 6), `RiotClient`, repos.
- Produces:
  - `startScheduler(jobs: { name: string; everyMs: number; run: () => Promise<void> }[]): () => void`. Jobs don't overlap: a tick is skipped if the previous run is still going. Each job runs once at startup.
  - `interface AlertSink { deliver(alerts: Alert[]): Promise<void>; admin(issue: string, message: string): Promise<void>; adminRecovered(issue: string): Promise<void> }`. `createNotifier(ctx, send: (tgId: number, text: string, keyboard?) => Promise<void>): AlertSink`. It dedupes with `alertKey`/`wasSent`, and combines several `new_event` alerts per user into one message (≤ 10 listed + "and N more" + a "See all" button). Holdable alerts in quiet hours go to `held_alerts`, and a user with `alertsPaused` gets none. `admin()` sends at most once per hour per issue; `adminRecovered()` sends once, and only after an issue was raised.
  - `flushHeld(ctx, sink)`: when a user's quiet hours end, sends their held alerts as one summary.
  - `runSweep(ctx, sink): Promise<void>`: pages through until `hasNextPage=false`, upserts stores/events (country via `classifyCountry`), runs `diffSweep` with `complete`, marks missing, sends `new_event`, `event_changed` (registered users) and `event_missing` (registered users, confirmed only) alerts, records the sweep status in kv, and pings `healthcheckUrl` on success. After 3 consecutive failures it calls `sink.admin('sweep', …)`.
  - `runDetails(ctx, budget = 120)`: calls `eventsNeedingDetail` then fetches each through the limiter.
  - `runWatchCheck(ctx, sink)`: one detail request per distinct event under an active spot/reg_open watch, then evaluates `spotAlert`/`regOpenAlert`. It ends watches whose event has started, and ends reg_open watches after they fire.
  - `runTimeJob(ctx, sink)`: `dueReminders`, `flushHeld`, and `register_followup` alerts that are due (§6.4: 5 min after the link tap, recorded in kv as `followup:<user>:<event>`).
  - `runCleanup(ctx)`: `deletePast(now − 1 d)`, expired invites, ended watches, and `db.backup('data/backups/riftbot-YYYYMMDD.db')` keeping 7.

- [ ] **Step 1: Write failing tests** (fake RiotClient serving fixtures, in-memory db, recording sink):

```ts
test('sweep with page-3 failure marks nothing missing', ...);
test('sweep sends one batched new-event message per user', ...);
test('event_missing only after two complete sweeps', ...);
test('watch check: spot fires once, re-arms after 30 min', ...);
test('reg_open watch fires on CLOSED→OPEN then is removed', ...);
test('quiet hours hold new_event but not reminder_2h; flushHeld sends one summary', ...);
test('admin issue throttled to once per hour, recovery sent once', ...);
test('scheduler skips overlapping run', ...);
```
- [ ] **Step 2:** Run `npx vitest run test/jobs`. Expected: FAIL.
- [ ] **Step 3:** Implement it.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(jobs): scheduler, sweep, details, watch check, reminders, notifier`.

---

### Task 9: Bot core: access, callbacks, home, admin

**Files:**
- Create: `src/bot/{bot,callbacks,ui}.ts`, `src/bot/screens/{home,admin}.ts`
- Test: `test/bot/callbacks.test.ts`, `test/bot/access.test.ts`, `test/bot/admin.test.ts`

**Interfaces:**
- Produces:
  - `type Screen = { text: string; keyboard: InlineKeyboard; parseMode?: 'HTML' }`. Renderers are pure: `renderHome(): Screen`, `renderAdmin(status): Screen`, etc. Every screen except Home has a final row `⬅ Back` / `🏠 Home`.
  - `encodeCb(route: string, ...args: (string|number)[]): string` and `decodeCb(s): { route; args }`. The format is `route:arg1:arg2`. Encoding throws if the result exceeds 64 bytes. Routes: `home, f (find panel), fs (set filter), r (results page), e (event), ep (event players), pl (player), st (store), sts (stores list), me (my events), w (watches), wa (watch action), s (settings), ss (set setting), ai (confirm/cancel), adm`.
  - `createBot(ctx, services): Bot`. Middleware order: drop non-private chats → `/start <code>` redemption → allowlist check (otherwise reply `This bot is invite-only.`) → router. On any `editMessageText` failure ("message is not modified" or a deleted message), send a fresh message.
  - Admin (only `adminTelegramId`): `/admin` → Invite (shows `https://t.me/<botUsername>?start=<code>`), Users (list + 🗑), Status (last sweep, event count, hashes, 24 h Riot errors), and `/sethash <op> <hash>`.
  - Slash shortcuts `/find /myevents /stores /watches /settings /help` open the matching screens.

- [ ] **Step 1: Write failing tests**

```ts
test('all callback data ≤ 64 bytes', () => {               // longest realistic: encodeCb('pl', uuid, 99), encodeCb('wa','del',99999)
  expect(Buffer.byteLength(encodeCb('pl', '019ffd01-5760-75a4-8ddb-bb3705490b5b', 99))).toBeLessThanOrEqual(64);
  expect(() => encodeCb('x', 'a'.repeat(70))).toThrow();
});
test('non-allowlisted user gets invite-only reply and no AI call', ...);   // grammY handleUpdate with fake api transformer
test('start with valid code allowlists the user and shows home', ...);
test('group chat updates are ignored', ...);
test('non-admin cannot open admin', ...);
```
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement it. Test through `bot.handleUpdate` with `bot.api.config.use` capturing outgoing calls and `bot.botInfo` preset.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(bot): access control, callback routing, home and admin`.

---

### Task 10: Bot: find panel, results, event detail, players

**Files:**
- Create: `src/bot/screens/{find,results,event,players}.ts`
- Test: `test/bot/find.test.ts`, `test/bot/event.test.ts`

**Interfaces:**
- Consumes: `getUi/setUi`, `searchEvents`, `getEventFresh`, `findPlayers`, `playerEvents`, `createWatch`, `markRegistered`, `badges`, `summarizeFilters`, `formatSgt`.
- Produces:
  - `renderFindPanel(draft: Filters, resultCount: number, asOf: string|null): Screen`. Rows as in spec §6.3: Type, Format, Players, When, Reg. (Open/Closed/Any), Spots (Has spots/Full/Any) + Waitlist toggle, Size, Fee, Stores, Area, then `🔤 Text`, `👤 Player`, `♻ Reset`, `Show N results →`, `💾 Save as watch`. Tapping a row cycles its value with `fs:<field>:<value>`, and the panel re-renders in place. The draft is saved in `ui_state` and starts from the last query or the settings defaults.
  - Text and player prompts: set `awaiting='text'|'player'`. The next plain message fills the field instead of going to the AI. If a player query matches more than one player, show a list to pick from (`pl:<playerId>`) first.
  - `renderResults(events, page, total, asOf): Screen` with 5 per page. Button label: `${formatSgt(startsAt,'ccc d LLL h:mma')} · ${name} · ${registered}/${capacity}`, truncated to fit Telegram's button limit (64 chars on the visible label). `◀ ▶`.
  - `renderEventDetail(e, d|null, opts: { isRegistered; hasSpotWatch; hasRegWatch; asOf }): Screen` with the spec §6.4 fields, fee in the event's currency, `badges(e)`, and the description truncated so the whole text is ≤ 4096. Buttons: `🌐 Open on playriftbound ↗` (a URL button; on tap the bot also records the follow-up via a separate `e:open` callback that answers with the URL), `👥 Players (R + W waitlisted)`, `✅ I'm registered`/`✖ Unmark`, `🔔 Alert me if a spot opens` (only when full), `🔔 Alert me when registration opens` (only when CLOSED), `⭐ Favourite store`, `🔔 Watch this store`, `📍 Map` (`https://www.google.com/maps/search/?api=1&query=<address>`).
  - `renderPlayers(regs: Registrant[], page): Screen`: registered players A–Z, then waitlisted players by position as `#1 name#tag`, 20 per page. Each name is a button `pl:<playerId>`.
  - `renderPlayerEvents(player, rows): Screen`: shows the player's upcoming events with `registered` / `waitlisted #n`.

- [ ] **Step 1: Write failing tests**

```ts
test('find panel cycles reg and spots independently', ...);
test('Show results count matches searchEvents', ...);
test('text prompt captures next message, not AI', ...);
test('renderEventDetail truncates to 4096', () => expect(renderEventDetail(ev, detail({description: 'x'.repeat(9000)}), opts).text.length).toBeLessThanOrEqual(4096));
test('detail shows spot button only when full, reg button only when CLOSED, both when closed+full', ...);
test('fee shows event currency (MYR 25.00) and Free for null fee', ...);
test('players list orders registered A–Z then waitlist by position', ...);
test('unknown event id shows not available', ...);
```
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement it.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(bot): find panel, results, event detail, player lists`.

---

### Task 11: Bot: stores, my events, watches, settings

**Files:**
- Create: `src/bot/screens/{stores,myEvents,watches,settings}.ts`
- Test: `test/bot/screens.test.ts`

**Interfaces:**
- Consumes: favourites, registrations, watches and settings services.
- Produces:
  - `renderStores(stores, favIds, page)`: favourites first, then A–Z, 8 per page, plus a `🔤 Search` prompt. `renderStore(store, events, isFav, page)` has `⭐`/`☆` and `🔔 Watch new events` (creates a `new_events` watch with `storeIds:[id]`).
  - `renderMyEvents(rows)`: each row opens the event and has `✖`.
  - `renderWatches(watches, storeNames)`: one line per watch, using its name or `summarizeFilters`, with `⏸/▶` and `🗑`. Kind labels: `🆕` new events, `🎟` spot, `🔓` registration opens.
  - `renderSettings(s)`: reminders (Day before / 2h before toggles; both off = none), quiet hours on/off and start/end (preset choices 21:00–01:00 and 06:00–10:00, hourly), default area, `Use current search as default`, and `Pause all alerts`.

- [ ] **Step 1: Write failing tests**

```ts
test('store watch button creates new_events watch with storeIds', ...);
test('watch limit reached shows friendly message', ...);
test('stale watch callback answers gracefully', ...);   // delete watch, then tap its pause button → "No longer available" + Home
test('reminder toggles map to both/day/2h/none', ...);
```
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement it.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(bot): stores, my events, watches, settings screens`.

---

### Task 12: Alert message rendering and delivery wiring

**Files:**
- Create: `src/bot/screens/alerts.ts`; modify `src/main.ts` (wire `createNotifier` with a `send` that uses `bot.api.sendMessage`)
- Test: `test/bot/alerts.test.ts`

**Interfaces:**
- Produces: `renderAlert(a: Alert, e: RiftEvent): Screen` and `renderNewEventBatch(alerts: Alert[], events: RiftEvent[], watchName: string): Screen`. Every alert has an `Open event` button (`e:<id>`). Copy:
  - `new_event`: `🆕 New events for “{watch}”`
  - `spot_open`: `🎟 A spot opened: {name} ({registered}/{capacity})`
  - `reg_open`: `🔓 Registration is now open: {name}`
  - `event_changed`: `⚠️ {name} changed: {fields}`
  - `event_missing`: `⚠️ {name} is no longer listed — it may be cancelled`
  - `reminder_day`: `⏰ Tomorrow: {name} at {time}`
  - `reminder_2h`: `⏰ In 2 hours: {name} at {store}`
  - `register_followup`: `Did you register for {name}?` with `[Yes] [No]`
- When a send to a user fails with 403 (they blocked the bot), log it and pause their alerts.

- [ ] **Step 1: Write failing tests**: one rendering test per kind, the batch with 14 events showing 10 lines + `and 4 more` + `See all`, and the 403 handling.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement it.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(bot): alert messages and delivery`.

---

### Task 13: AI assistant

**Files:**
- Create: `src/ai/tools.ts`, `src/ai/assistant.ts`; modify `src/bot/bot.ts` (plain text that isn't awaited input → assistant; `ai:ok:<id>` / `ai:no:<id>` callbacks)
- Test: `test/ai/tools.test.ts`, `test/ai/assistant.test.ts`

**Interfaces:**
- Consumes: services (Task 7), renderers (Tasks 10–11).
- Produces:
  - `buildTools(ctx, userId, out: { pending: PendingAction[]; shownEvents: string[] })`: an array of `betaZodTool` definitions (`@anthropic-ai/sdk/helpers/beta/zod`) named exactly as in spec §6.8. Read tools return compact JSON (≤ 20 events, each with id, name, start (SGT), store, counts, badges, fee). Write tools push a `PendingAction { id: string; kind; args; summary: string }` and return `"Pending user confirmation: <summary>"`. They never touch the db.
  - `applyPending(ctx, userId, action): Promise<string>` runs the matching service call.
  - `runAssistant(ctx, userId, text): Promise<{ reply: string; pending: PendingAction[]; eventIds: string[] }>`:
    - check the daily limit (`aiUsage` keyed by `sgtDayKey`; the admin is exempt) before calling the API;
    - history: the last 10 turns kept in memory per user, reset after 30 min idle;
    - system prompt: today's SGT date and time, the user's favourites, the filter vocabulary (`reg` vs `spots` are independent), and the instruction that writes need confirmation;
    - `client.beta.messages.toolRunner({ model: config.aiModel, max_tokens: 2048, output_config: { effort: config.aiEffort }, system, messages, tools })`;
    - `stop_reason === 'refusal'` → the Haiku refusal copy;
    - API or auth errors → the AI-down copy, and `sink.admin('anthropic', …)` after 3 consecutive failures.
    - When `config.aiModel` is not a Haiku model, also pass `betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default'`.
  - Bot: the reply text, then result buttons for `eventIds` (up to 5), then one confirm card per pending action (`✅ Confirm` / `✖ Cancel`). Pending actions are stored in memory with a 15-min TTL.
  - Missing `ANTHROPIC_API_KEY` → the AI-down copy, without calling anything.

- [ ] **Step 1: Write failing tests**

```ts
test('write tools create pending actions and do not change db until confirmed', ...);
test('applyPending(create_watch) creates the watch', ...);
test('daily limit: 21st message returns limit copy without API call; admin exempt', ...);
test('ai usage resets at SGT midnight', ...);              // 2026-12-04T15:59Z vs 16:01Z
test('missing API key returns unavailable copy', ...);
test('refusal stop_reason returns refusal copy', ...);    // mocked client
test('expired pending action shows not available', ...);
```
Mock the Anthropic client by injecting a `createRunner` dependency into `runAssistant`. No network calls in tests.
- [ ] **Step 2:** Run `npx vitest run test/ai`. Expected: FAIL.
- [ ] **Step 3:** Implement it. Check the SDK's `toolRunner` and `betaZodTool` signatures against the installed `@anthropic-ai/sdk` types before writing, and don't guess.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(ai): assistant with confirm-before-change tools and daily limit`.

---

### Task 14: Main wiring, Docker, healthcheck, live smoke test

**Files:**
- Create/modify: `src/main.ts`, `src/health.ts`, `Dockerfile`, `docker-compose.yml`
- Test: `test/health.test.ts`
- Test: manual smoke test (below)

**Interfaces:**
- Consumes: everything.
- Produces:
  - `main()`: `loadConfig` → `openDb(dataDir/riftbot.db)` → seed the SG region → `RateLimiter` → `RiotClient` with `HashStore` + `makeOnHashRejected` → notifier → `startScheduler` (sweep, details after sweep, watchCheck, timeJob, daily cleanup at 04:00 SGT) → `bot.start()` (long polling, `allowed_updates: ['message','callback_query']`). On SIGTERM, stop the scheduler and the bot and close the db.
  - `health.ts`: `checkHealth(db, nowIso, maxAgeMin = 45): boolean`, which reads kv `sweep:lastSuccessAt`. Run as `node dist/health.js`, it exits 0 or 1. During the first 20 minutes after start (kv `process:startedAt`) it exits 0, so the first sweep has time to finish.
  - Dockerfile: `node:22-slim` multi-stage, with build tools only in the build stage (better-sqlite3), `npm ci`, `npm run build`. The runtime stage runs `node dist/main.js` as a non-root user, with `HEALTHCHECK --interval=5m CMD node dist/health.js`. No architecture-specific base images, so it builds on arm64 and amd64.
  - docker-compose: service `riftbot`, `restart: unless-stopped`, `env_file: .env`, volume `./data:/app/data`, logging `json-file` with `max-size: 10m, max-file: 3`.

- [ ] **Step 1: Write failing test** `checkHealth`: true when the last success was 10 min ago, false at 50 min, true during the startup grace period when there's no success yet.
- [ ] **Step 2:** Implement `main.ts`, `health.ts` and the Docker files.
- [ ] **Step 3:** Run `npm run build && npx vitest run`. Expected: build OK, all tests PASS.
- [ ] **Step 4: Live smoke test** (needs a test bot token): run `npm run dev`, then check:
  - the first sweep logs `pages=14±3 events≈1400 complete=true`;
  - `/start` as the admin shows Home;
  - Find → Skirmish, This weekend, Reg. open, Has spots returns results whose counts match playriftbound.com;
  - an event detail shows the player list;
  - a player search for a name from that list finds the event;
  - creating a spot watch on a full event, then deleting it, works;
  - an AI message "skirmishes this weekend with under 8 players" returns events (needs `ANTHROPIC_API_KEY`).
- [ ] **Step 5:** `docker build .` (amd64 here). If `docker buildx` is available, also `docker buildx build --platform linux/arm64 .`. Expected: the image builds.
- [ ] **Step 6:** Commit `feat: main wiring, Docker image, healthcheck`.

---

### Task 15: Setup and deploy scripts, deployment guide, branding brief

**Files:**
- Create: `scripts/lib/env.sh`, `scripts/setup.sh`, `scripts/deploy-remote.sh`, `scripts/update.sh`, `scripts/backup-now.sh`, `scripts/logs.sh`, `docs/deployment.md`, `assets/branding/PROMPT.md` (the PNGs in `assets/branding/` already exist); modify `README.md`
- Test: `test/scripts/setup.test.ts` (vitest runs bash via `child_process`)

**Interfaces:**
- Consumes: `docker-compose.yml` and `dist/health.js` (Task 14); the env var names in `.env.example` (Task 1).
- Produces (bash, `set -euo pipefail`, shellcheck-clean):
  - `scripts/lib/env.sh`: `env_get FILE KEY`, `env_set FILE KEY VALUE` (replace or append, no other lines touched, quoting-safe), `prompt VAR "Label" DEFAULT [--secret] [--required] [--pattern REGEX]` (hidden input via `read -s`; a secret's default shows as `••••1234`; Enter keeps the current value).
  - `scripts/setup.sh [--non-interactive] [--dry-run] [--yes]` does the steps in spec §9.1 in order:
    1. OS/arch detection from `/etc/os-release` + `uname -m`
    2. Docker/Compose check and install offer (`--yes` auto-accepts)
    3. Prompts:
       - `TELEGRAM_BOT_TOKEN` (pattern `^[0-9]+:[A-Za-z0-9_-]{35,}$`, then `curl -s https://api.telegram.org/bot$TOKEN/getMe` must return `"ok":true`; the token goes through a curl config on stdin, never on the command line)
       - `ADMIN_TELEGRAM_ID` (`^[0-9]+$`)
       - `ANTHROPIC_API_KEY` (optional)
       - `AI_MODEL` (default `claude-haiku-5-5`)
       - `AI_DAILY_LIMIT` (default 20)
       - `HEALTHCHECK_URL` (optional)
    4. Write `.env` with `umask 077`, `mkdir -p data/backups`
    5. `docker compose up -d --build`
    6. Poll `docker inspect --format '{{.State.Health.Status}}'` for up to 3 min, print `docker compose logs --tail 20`, and end with `✅ riftbot is running — open https://t.me/<username> and send /start`.

    `--non-interactive` reads the same variables from the environment and fails listing any missing required ones. `--dry-run` skips Docker and the getMe check.
  - `scripts/deploy-remote.sh [-i KEY] [--branch B] [--repo URL] user@host`: `ssh -t` to the host. It installs git if missing (apt or dnf), clones `--repo` (default: `git remote get-url origin` locally, converted to https) into `~/riftbot-sg` or runs `git pull`, then `cd ~/riftbot-sg && scripts/setup.sh`.
  - `update.sh`: `git pull --ff-only && docker compose up -d --build && docker image prune -f`. `backup-now.sh`: `docker compose exec riftbot node dist/backup.js` (reuse the Task 8 backup function behind a tiny entry point `src/backup.ts`). `logs.sh`: `docker compose logs -f --tail 100`.

- [ ] **Step 1: Write failing tests** (temp dir copy of `scripts/`, `PATH` stub for `docker`/`curl`):

```ts
test('setup --non-interactive --dry-run writes .env with 600 perms and all keys', ...);
test('setup --non-interactive fails listing missing TELEGRAM_BOT_TOKEN and ADMIN_TELEGRAM_ID', ...);
test('re-running keeps existing values and only changes provided ones', ...);   // env_set preserves other lines
test('invalid token format is rejected', ...);
test('env_set handles values containing = and quotes', ...);
```
- [ ] **Step 2:** Run `npx vitest run test/scripts`. Expected: FAIL.
- [ ] **Step 3:** Implement the scripts (`chmod +x`). Run `shellcheck scripts/*.sh scripts/lib/*.sh`. Expected: no warnings. Install shellcheck via apt if it's missing.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** README.md already exists and describes the intended product. Keep it accurate: adjust any command, flag or variable name that differs from what was built. Write `docs/deployment.md` with the sections in spec §9.2, in this order: Before you start (BotFather: `/newbot`, `/setdescription`, `/setabouttext`, `/setcommands` with the list `find - Find events`, `myevents - My registered events`, `stores - Browse stores`, `watches - My watches`, `settings - Settings`, `help - Help`, then `/setuserpic` and `/setdescriptionpic` using `assets/branding/`); Raspberry Pi 5; AWS EC2; Other VPS; Day-2 operations; Troubleshooting. Every command is in its own fenced block. The README Deployment section links to it.
- [ ] **Step 6:** Write `assets/branding/PROMPT.md` with the text from the "Branding prompt" appendix below, verbatim, followed by the file names and sizes to save the results as.
- [ ] **Step 7:** Manual check: on a clean Ubuntu container with Docker-in-Docker unavailable, `scripts/setup.sh --dry-run` walks through the prompts and writes `.env`. Expected: correct `.env`, no secrets printed.
- [ ] **Step 8:** Commit `feat(deploy): interactive setup and remote deploy scripts, deployment guide, branding brief`.

---

## Self-review notes

- Spec coverage:
  - Data source and hashes: §5 → Tasks 3–4
  - Filters including reg × spots, area and players: §6.3/6.3a → Tasks 5, 7, 10
  - Event detail, players and live refresh: §6.4 → Tasks 7, 10
  - Stores, My events and Settings: §6.5/6.6/6.9 → Task 11
  - Watches and alerts: §6.7 → Tasks 6, 8, 12
  - AI assistant: §6.8 → Task 13
  - Admin and access: §6.1/6.10 → Tasks 8, 9
  - Schedule: §7 → Task 8
  - Deployment, scripts, guide and branding: §9, §9.1–9.3 → Tasks 14–15
- More regions and Indonesian events are roadmap items (§11) and are not in this plan. Player watches are explicitly out of scope (§2).

---

## Appendix: Branding prompt (copy into `assets/branding/PROMPT.md`)

> I'm making an unofficial, fan-made Telegram bot called **riftbot-sg** that helps players in Singapore find local Riftbound trading-card-game events (tournaments at game stores). Please design original branding — **do not use any Riot Games or Riftbound logos, card art, champions, or trademarked symbols.**
>
> Style: clean, modern flat vector illustration; a friendly little robot/compass mascot holding a glowing card, with a subtle swirling "rift" portal behind it; a nod to Singapore via a minimal Marina Bay or Merlion-inspired silhouette (optional, keep it subtle). Palette: deep navy (#0F2A44) background, warm orange accent (#F08A24), teal glow (#2EC4B6), off-white (#F7F7F2). Bold, simple shapes that stay readable at small sizes; no small text.
>
> Please produce:
> 1. **Bot avatar** — 512×512 PNG, mascot centred, works when cropped to a circle, no text.
> 2. **Bot description picture** — 640×360 PNG, mascot on the left, the words "riftbot-sg" and "Find Riftbound events near you" on the right.
> 3. **GitHub README banner** — 1280×640 PNG, wide composition with the mascot, the name "riftbot-sg", and the tagline "Unofficial Riftbound event finder for Singapore".
>
> Keep all three visually consistent (same mascot, palette and line weight).

Save the results as `assets/branding/avatar-512.png`, `assets/branding/description-640x360.png` and `assets/branding/banner-1280x640.png`.
