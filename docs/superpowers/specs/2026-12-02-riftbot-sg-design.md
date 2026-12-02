# riftbot-sg — Design

Date: 2026-12-02 · Status: approved by user 2026-12-02 (with revisions)

## 1. Intent

Riot's official Riftbound event portal (playriftbound.com/en-US/events) is hard to search: no free-text search, and no filtering by open/full status or player count. A question like "Summoner Skirmish near me, registration open, fewer than 8 players" can't be answered there.

riftbot-sg is a Telegram bot for a small, invite-only group of Singapore Riftbound players. It:

- answers those searches with rich filters,
- watches stores, searches and full events, and sends an alert when something changes,
- reminds players about events they've registered for,
- accepts plain-English requests through an AI assistant.

The interface is built on buttons. Slash commands exist only as shortcuts.

## 2. Goals, non-goals, anti-goals

**Goals**
- Fast, filterable search of upcoming Singapore events, using buttons.
- Per-user favourites, watches and alerts: new events, a spot opening, registration opening.
- Reminders for events the user has marked as registered.
- A natural-language assistant that can do anything the buttons can do.
- Runs unattended on a Raspberry Pi 5, and alerts the admin when fetching breaks.

**Non-goals (for now)**
- Registering for events on the user's behalf. That needs the user's Riot account, so the bot links out instead.
- Group chats. The bot works in private 1:1 chats only.
- Regions other than Singapore. The data model is region-aware so regions can be added later (see §11).
- Public sign-up or scaling to many users.
- Watching specific players, e.g. alerts when player X registers. Player names are for viewing and searching only.

**Anti-goals: failures even if it technically works**
- Spamming users, for example one message per event, or repeated alerts for the same change.
- Hammering Riot's API. We are a guest, so stay well below "one person with the page open" levels.
- The AI changing watches or favourites without the user seeing and confirming it.
- Alerts that arrive too late to act on, for example a spot alert 30 minutes late.
- An interface that feels like a command line.

## 3. Constraints

- **Data source:** Riot's public GraphQL endpoint `https://events.playriftbound.com/api/gql`, which only accepts *persisted queries* (see §5). This is the only source. The UVS Games locator API is being deprecated and is out of scope.
- **Hosting:** the user's Raspberry Pi 5 (arm64), always on. Telegram long polling, so no inbound ports are needed. Tailscale is used only for admin access to the Pi.
- **Scale:** a handful to a few dozen users.
- **Language:** TypeScript on Node.js (chosen by the user).

## 4. Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | TypeScript, one always-on Node process, grammY + SQLite, polling scheduler in-process | Simple to run. grammY's menu plugin suits in-place button panels. One process holds everything. |
| B | Python, python-telegram-bot + SQLite | Equivalent capability. More hand-written button plumbing. The user preferred to try TypeScript. |
| C | Serverless (Cloudflare Workers + D1 + cron) | Nearly free, but multi-step button flows, polling state and AI tool loops fight execution limits. Overkill for a small group. |

Riftfound (github.com/eric-maynard/riftfound) was used only as a reference for the API path. We do not depend on it or copy its code. Its hash-discovery approach is out of date (§5).

## 5. Data source: Riot playriftbound API

All facts below were verified live on 2026-12-02.

### 5.1 Search query
`GET https://events.playriftbound.com/api/gql?variables=<json>&extensions=<json>`

Headers: `apollo-require-preflight: true`, `apollographql-client-name: riftbot-sg`, `apollographql-client-version: <version>`. Identify honestly as riftbot-sg, never as Riot's own client.

```json
variables  = {"sport":"rb","first":100,"after":<cursor|omitted>,
              "filter":{"rb":{"coords":{"latitude":1.3521,"longitude":103.8198},"distanceMeters":40000}},
              "sortBy":{"rb":"DATE"}}
extensions = {"persistedQuery":{"version":1,"sha256Hash":"<hash>"}}
```

- Operation `CompeteTournamentSearch`. The current hash is `868030f676276bec926c740aada7129713d4097f6e2dd7c3a0451c4fb43852eb`. The older `acbcbba6…bec2` is still accepted but returns the older field set.
- Cursor pagination: `pageInfo { endCursor hasNextPage }`, 100 per page. Singapore returned **1,391 events across 14 pages**, from today to about 4.5 months ahead, at **161 organizers**.
- Fields per result (current query): `distanceMeters`; `organizer { id name isFavorited }`; `tournament { id name startsAt pricing entryFee{currency minorUnits} registrantCounts[{status count}] tournamentLocation{city adminArea1 formattedAddress latitude longitude} config{ tournamentType format playerFormat participantCapacity waitlistCapacity } }`.
- Enums seen: `tournamentType` = NEXUS_NIGHT, PRE_RIFT, SUMMONER_SKIRMISH, NEXUS_CUP, CHALLENGE_SERIES, LEARN_TO_PLAY, OPEN_PLAY. `format` = CONSTRUCTED, LIMITED_SEALED, LIMITED_DRAFT. `playerFormat` = ONE_V_ONE, TWO_V_TWO. `registrantCounts.status` = REGISTERED, WAITLISTED. An empty array means 0 registered.
- Registered and capacity numbers match the portal UI (e.g. "ABYSS NEXUS NIGHT BO1 2/12" shows 14/32).
- A 40 km radius around Singapore also returns Johor stores (Johor Bahru, Iskandar Puteri, Skudai, Masai…). The search is limited to Singapore by default (§6.3).
- Public event page: `https://playriftbound.com/en-US/events/<tournament.id>` (verified).

### 5.2 Event detail query (verified live 2026-12-02)
Operation `GetCompeteTournamentForRiftboundPlayer`, hash `420b49ecac6d8601e2059ad31f599d4854938e70e69938e47293c22dc0ea0843`, same GET/headers as search.

```json
variables = {"tournamentId":"<tournament.id>","includeAdminFields":false}
```

Returns `data.competeTournaments[0]`, one event per request. Useful fields:
- `description` (free text, often has prices, prizes, and external sign-up links)
- `registrationPolicy`: `OPEN` | `CLOSED`
- `status` (e.g. `UNSTARTED`)
- `registrantCounts` (live)
- `config.matchFormat` (BO1/BO3), `config.structure` (SWISS, SWISS_PLUS_SINGLE_ELIM…), `config.roundCount`
- `config.waitlistCapacity`, `config.waitlistPromotionPolicy` (AUTOMATIC…)
- `config.deckSubmissionPolicy`, `config.deckSubmissionDueAt`
- `endsAt`, `updatedAt`
- `tournamentLocation` (adds `countryCode`, `postalCode`, `googlePlaceId`)
- `tournamentProgram.programName`

Findings from a 77-event sample across all types:
- `registrationPolicy`: 60 OPEN, 17 CLOSED. CLOSED appears on Skirmish, Pre-Rift, Nexus Cup, Challenge Series and Learn to Play. Some stores keep registration closed and take sign-ups externally, e.g. a Google Form in the description.
- **`registrationStartAt` / `registrationEndAt` were null on all 77.** Stores in this area don't set them, so "registration opens" is detected as a CLOSED→OPEN policy change instead (§6.7).
- Currency is per event: mostly SGD, plus MYR (Johor), IDR (Batam falls inside the 40 km circle), and occasional USD on Singapore stores that set it up wrong. Display the currency as given. The Area filter (§6.3) excludes Indonesia and Johor by default via `countryCode`/address.
- `tournamentRegistrants[]`: `{ id, status (REGISTERED|WAITLISTED), waitlistPosition, checkedIn, player { id displayName tagLine } }`. This is public on the event page. The bot stores and shows it, and supports player search (§6.4, §6.3a). Store only `player.id`, `displayName`, `tagLine`, `status` and `waitlistPosition`, and ignore the rest of the registrant fields.
- `tournamentParticipants` and `stages` (pairings and standings once an event runs) were empty for unstarted events and are not used in v1.

### 5.3 Persisted-query hash discovery
The hash for each operation changes when Riot redeploys, but old hashes keep working for a while: the riftfound hash from 2026-09-15 still worked on 2026-12-02. Recovery:

1. Use the hash cached in the DB, falling back to a value bundled in the code.
2. On `PERSISTED_QUERY_NOT_IN_LIST` / `PERSISTED_QUERY_ID_REQUIRED`: fetch `https://events.playriftbound.com/en-US/events`, collect the `/_next/static/chunks/*.js` URLs it references, and fetch them (≤1 req/s). Also follow chunk filenames referenced *inside* those chunks: the manifest is loaded lazily and was found in a chunk referenced from another chunk, not directly from the page.
3. In each chunk, regex-match `"id":"<64 hex>","name":"<OperationName>"`. That's the Apollo persisted-query manifest, which lists every operation with its id.
4. Cache the new hashes for both operations in the DB, retry once, and notify the admin ("hash rotated, recovered").
5. If recovery fails: notify the admin and keep serving the last good data, marked "data as of HH:MM". An admin command `/sethash <operation> <hash>` is the manual escape hatch.

### 5.4 Politeness
- Every request to Riot goes through one shared rate limiter: at least 1 s between requests, globally.
- Back off on 429/5xx (exponential, honour `Retry-After`).
- Expected load is about 3,000–4,000 requests a day (§7): ~1,350 for sweeps, ~1,200 for detail refreshes of near-term events, ~1,000 for daily refreshes, plus watch checks. That's well under one request every 20 seconds on average.

## 6. Features

### 6.1 Access and onboarding
- Allowlist of Telegram user IDs in the DB. A non-allowlisted user gets "This bot is invite-only" and nothing else, including no AI usage.
- The admin's Telegram ID comes from config (`ADMIN_TELEGRAM_ID`).
- **Admin → Invite** creates a single-use code with a 7-day expiry, shown as a deep link `t.me/<bot>?start=<code>`. Opening it adds the user.
- **Admin → Users** lists users and has a remove button. Removing a user deletes their data.
- **Admin → Status** shows the last sweep time and result, event count, current hashes, and Riot errors in the last 24 h.

### 6.2 Home menu
`/start` (or any unrecognised input outside a flow, after the AI is considered; see §6.8) shows:

```
🔎 Find events   🗓 My events
🏪 Stores        🔔 My watches
⚙️ Settings
```

Screens edit the same message in place where possible. Every screen has ⬅ Back and 🏠 Home. Slash shortcuts: `/find`, `/myevents`, `/stores`, `/watches`, `/settings`, `/help`.

### 6.3 Find events
A filter panel. Tapping a row cycles through its options or opens a sub-picker; the panel updates in place:

```
Type:     [Skirmish ✓] [Nexus Night] [more…]
Format:   [Constructed ✓] [Sealed] [Draft] [Any]
Players:  [1v1] [2v2] [Any ✓]
When:     [Today] [This weekend ✓] [7 days] [14 days] [Pick dates]
Reg.:     [Open ✓] [Closed] [Any]
Spots:    [Has spots ✓] [Full] [Any]   Waitlist: [Only with waitlist]
Size:     [< 8 registered ✓] [< 16] [≥ N spots left…] [Any]
Fee:      [Free] [≤ SGD 15] [Any ✓]
Stores:   [All ✓] [My stores]
Area:     [Singapore ✓] [+ Johor]
[🔤 Text search: "abyss"]   [👤 Player: "rubyrose"]   [♻ Reset]
[Show 12 results →]   [💾 Save as watch]
```

- Filter definitions:
  - **Registration** and **spots** are two independent filters, because a closed event isn't necessarily full and a full event isn't necessarily closed. Some organizers keep registration closed, take sign-ups out-of-band and add names to the event directly.
    - **Reg. open**: registrationPolicy is OPEN. Before details are fetched it's unknown, and unknown counts as open.
    - **Reg. closed**: registrationPolicy is CLOSED. Shown as 🔒, with a hint to check the description for how to join.
    - **Has spots**: registered < capacity. **Full**: registered ≥ capacity. Both are based on counts alone, regardless of registration policy.
    - Combined examples: "open + has spots" means you can sign up now. "Closed + has spots" means contact the organizer. "Full" with any policy is a candidate for a spot watch.
    - Badges in results and detail: `🟢 open`, `🔒 closed`, `⛔ full`. An event can show both 🔒 and ⛔.
  - **Only with waitlist**: waitlistCapacity > 0, or waitlisted count > 0.
  - **Player** (§6.3a): only events where a registered or waitlisted player's displayName or `displayName#tagLine` contains the text (case-insensitive).
  - **registered**: the REGISTERED count.
  - **spots left**: capacity − registered.
  - **Text search**: case-insensitive substring match on event name, store name and address.
  - **Area**: Singapore means `countryCode` is SG (from detail). Before details are fetched, fall back to the city/address matching Singapore/Singapura or the coordinates falling inside a Singapore bounding box. "+ Johor" adds MY events. Indonesian (Batam) events are excluded in v1.
- Each user's last-used filters are remembered and shown when they next open the panel. Settings defaults apply only if the user has never searched.
- Results: 5 per page, sorted by start time, with ◀ ▶ buttons. Each result is one button labelled roughly `Sat 19 Dec 2:00pm · ABYSS SKIRMISH 2 · 12/16`. Tapping it opens the detail screen.
- Searches run against the local DB, not live against Riot, so they're instant. The panel footer shows "Data as of HH:MM".

### 6.3a Player search
- Home → 🔎 Find events → `👤 Player`, or the assistant ("is rubyrose playing anything this weekend?"). Type part of a display name or `name#tag`.
- If several distinct players match, the bot lists them as buttons (`RubyRose#SG1 · 3 upcoming`) so the user can pick one. Then it shows that player's upcoming events, with the usual result buttons and a status per event (registered / waitlisted #n).
- Player search can be combined with the other filters, e.g. Skirmishes this weekend that rubyrose is in.
- Players are matched by Riot `player.id`, so a name change doesn't break watches. The latest displayName and tagLine are shown.
- Data freshness: registrant lists come from the detail fetch (§7), so they're up to ~6 h old for near-term events. Results show "lists as of …". Opening an event's detail refreshes its list live (below).

### 6.4 Event detail
Name, type, format, 1v1/2v2, BO1/BO3 and structure, date/time (SGT), store and address, fee (in the event's own currency, as listed), `registered/capacity`, waitlisted count and waitlist capacity, registration badge (🟢/🔒) and spots badge (⛔ when full), deck-list requirement, and description (when known, truncated to fit Telegram).

- **Opening detail refreshes the event live** with one detail request through the shared rate limiter, unless it was fetched in the last 5 minutes. If Riot is slow or unavailable, show the stored data with "as of …".
- `👥 Players (16 + 2 waitlisted)` opens the player list: registered players alphabetically as `displayName#tagLine`, then waitlisted players by waitlist position, paginated 20 per page. A player button shows that player's other upcoming events (§6.3a).

Buttons:
- `🌐 Open on playriftbound ↗` (URL button).
- `✅ I'm registered` / `✖ Unmark`.
- `👥 Players`.
- `🔔 Alert me if a spot opens` (only when the event is full, whatever its registration policy).
- `🔔 Alert me when registration opens` (only when registrationPolicy is CLOSED).
- `⭐ Favourite store`.
- `🔔 Watch this store`.
- `📍 Map` (opens the address in a maps link).

After the user opens the playriftbound link, the bot sends a follow-up a few minutes later: "Did you register for X?" with [Yes] [No]. It only asks once per event.

### 6.5 Stores
- Browse stores alphabetically (paginated) or by text search. My stores (⭐) are listed first.
- A store screen shows its upcoming events (paginated) plus ⭐ Favourite / 🔔 Watch new events.
- The store list is built from the organizers seen in sweeps.

### 6.6 My events and reminders
- **✅ I'm registered** marks an event as the user's (self-reported). This also ends any spot watch on that event.
- **🗓 My events** lists the user's upcoming registered events, each with Unmark.
- Reminders are chosen in Settings: **day before (8:00 pm SGT)**, **2 hours before**, both (default), or none.
- **Change alerts:** if a registered event's start time or location changes, or it disappears from the search results (possibly cancelled), the user is told once. Before calling an event "removed" or "may be cancelled", check it with the detail query, or require it to be missing from two consecutive sweeps.
- Registered events are dropped from My events 6 hours after they start.

### 6.7 Watches and alerts
Watch types:

1. **New-event watch:** a saved filter set. It fires when an event that matches the filter first appears in a sweep. A store watch is a new-event watch with the store filter set, and the store and detail screens create it pre-filled. The user can name the watch; otherwise it gets an automatic summary, e.g. "Skirmish · Abyss · open".
2. **Spot watch:** on one full event. It fires when registered < capacity, then stays armed. If the event fills and then frees up again, it fires again, at most once per 30 min. It ends automatically when the event starts, or when the user marks themselves registered.
3. **Registration-opens watch:** on one event whose registrationPolicy is CLOSED. It fires once when a check sees it OPEN, then ends. Riot's `registrationStartAt` is never filled in by these stores (§5.2), so this has to be detected by polling, not scheduled. If `registrationStartAt` is ever present, also show it on the detail screen.

Rules:
- **My watches** lists all watches with ⏸ pause / ▶ resume and 🗑 delete. There's a limit of 25 active watches per user.
- Several new-event matches from the same sweep are combined into **one** message per user, listing up to 10 events with "and N more" and a button to see them all.
- **Quiet hours** (from Settings, default off): alerts are held and delivered as one summary when quiet hours end. Reminders also respect quiet hours, except the 2-hours-before reminder.
- An event never triggers the same alert twice for the same user. Sent alerts are recorded, keyed by (user, watch, event, kind).
- **First sweep after startup:** a new-event watch never fires for events that already existed when the watch was created. The baseline is everything already in the DB at creation time, plus everything present at the first successful sweep.

### 6.8 AI assistant
- Any free-text message that isn't the answer to a prompt in a button flow (e.g. a text-search prompt) goes to the assistant.
- It uses the Anthropic Messages API with tool use (`@anthropic-ai/sdk`, tool runner with Zod tools). The tools call the same service functions as the buttons:
  - `search_events(filters)` (filters include `player`), `get_event(id)` (includes the player list), `find_players(query)`, `find_stores(query)`
  - `list_favourites`, `add_favourite(store)`, `remove_favourite(store)`
  - `list_watches`, `create_watch(spec)`, `delete_watch(id)`, `pause_watch(id)`
  - `list_my_events`, `mark_registered(event)`, `unmark_registered(event)`
  - `get_settings`, `update_settings(...)`
  - `help(topic)`
- **Confirm before changes:** the tools that change things (create/delete/pause watch, add/remove favourite, mark/unmark, update settings) don't run directly. They return a pending action, and the bot shows a summary with **✅ Confirm / ✖ Cancel** buttons. Only Confirm applies it. Read-only tools run immediately.
- Search results from the assistant are shown as the normal result buttons, so the user can tap into event detail.
- Context: the system prompt covers today's date/time in SGT, the user's favourites, and the filter vocabulary. A short rolling history (last ~10 turns, reset after 30 min idle) lets follow-ups like "only the open ones" work.
- **Limit:** 20 assistant messages per user per SGT day. This is configurable, and the admin is exempt. When a user hits it: "You've used today's 20 assistant messages — the buttons still work 🙂".
- **Model:** `claude-haiku-5-5` (user's choice, for cost). Configurable via `AI_MODEL` so the admin can switch, e.g. to `claude-opus-5-5`. Effort `low`, configurable via `AI_EFFORT`. If the configured model supports server-side refusal fallback, enable it (`fallbacks: "default"`). Haiku 5.5 has no server-side fallback, so a refusal shows "I can't help with that — try the menu". Cost is bounded by the daily limit.
- Why the Messages API and not Managed Agents: every tool reads or writes the bot's local SQLite on the Pi, so tool execution has to happen in our process anyway. A hosted agent sandbox adds per-session cost and moving parts without benefit here.
- If the Anthropic API key is missing or the API fails, the bot replies "The assistant is unavailable right now — use the menu" and shows Home.

### 6.9 Settings (per user)
Reminder timing (day before / 2 h before / both / none), quiet hours (on/off with start and end), default area (Singapore / + Johor), default search filters, and pause all alerts.

### 6.10 Admin alerts
The admin is sent a Telegram message when:
- a sweep fails 3 times in a row,
- a hash rotates (recovered or not),
- the detail query fails persistently,
- the Anthropic API fails persistently.

Repeats of the same issue are sent at most once per hour, followed by a "recovered" message when it clears.

## 7. Background schedule

| Job | When | Riot requests | Purpose |
|---|---|---|---|
| Full sweep | every 15 min | ~14 | Upsert all events and stores. Detect new, changed and missing events. Fire new-event watches and change alerts. |
| Detail fetch | after each sweep | 1 per *new* event, then refresh: events in the next 7 days every 6 h, others daily | Description, registrationPolicy, countryCode, match format, registrant list. On first run it backfills ~1,400 events at 1 req/s (~25 min) in the background, starting with the nearest events. Search results show "registration status as of …" when the data is stale. |
| Watch check | every 2 min | 1 per *distinct* event under a spot or registration-opens watch | Fast spot-opened and registration-opened alerts via the detail query. |
| Time-based | every 1 min | 0 | Reminders for registered events. |
| Cleanup | daily | 0 | Drop events more than 1 day past, expired invites, ended watches. Back up the DB. |

All jobs share the global Riot rate limiter. If a sweep overruns, the next one is skipped rather than run alongside it. Intervals are config values.

## 8. Architecture

One Node.js process (Node 22 LTS, TypeScript):

```
src/
  bot/        grammY bot: menus, screens, callback handlers, conversations (text prompts)
  ai/         Anthropic client, tool definitions (Zod), pending-action confirmation
  riot/       GraphQL client, rate limiter, persisted-hash discovery, response → domain mapping
  domain/     filters (pure functions), watch matching, alert composition — no I/O, unit-tested
  jobs/       scheduler + sweep / detail / spot / time / cleanup jobs
  db/         SQLite (better-sqlite3) schema, migrations, repositories
  config.ts   env config validated with Zod
```

- **Libraries:** grammY (with `@grammyjs/menu` and `@grammyjs/conversations` as helpful), better-sqlite3, zod, `@anthropic-ai/sdk`, pino for logs, vitest for tests. The scheduler is a small in-process interval runner, so no cron dependency is needed.
- **Main tables:** `regions`, `stores`, `events` (with region, raw JSON snapshot, first_seen_at, last_seen_at, missing_since), `event_details`, `players` (riot player id, latest displayName, tagLine), `event_registrants` (event, player, status, waitlistPosition, fetched_at; the whole list is replaced on each detail fetch), `users`, `invites`, `favourites`, `watches` (type, filter JSON, event_id, paused), `registrations`, `alerts_sent`, `ai_usage` (user, date, count), `settings` (per user), `kv` (hashes, last sweep status).
- **Time:** stored in UTC and displayed in Asia/Singapore.
- **Region-aware:** events and stores carry `region_id`. The single seeded region is Singapore (centre 1.3521, 103.8198; radius 40 km). Sweeps loop over regions.

## 9. Deployment (Raspberry Pi 5)

- Docker image `node:22-slim` (arm64), run with `docker compose`, `restart: unless-stopped`, and a bind-mounted `./data` folder for SQLite.
- Secrets (`TELEGRAM_BOT_TOKEN`, `ANTHROPIC_API_KEY`, `ADMIN_TELEGRAM_ID`, optional `HEALTHCHECK_URL`) go in a `.env` on the Pi, never committed. A `.env.example` is committed.
- Long polling, so the Pi needs no open ports. Tailscale is for SSH/admin only.
- Nightly `sqlite3 .backup` to `./data/backups`, keeping 7.
- **Dead-man's switch:** after each successful sweep, ping `HEALTHCHECK_URL` (e.g. healthchecks.io). That covers a Pi that's down and can't report itself.
- The same Docker setup runs on any Linux host: Raspberry Pi OS (arm64), Ubuntu or Debian VPS, AWS EC2 (Ubuntu or Amazon Linux 2023, arm64 Graviton or x86). The image must build on both arm64 and amd64.

### 9.1 Setup and deploy scripts
- **`scripts/setup.sh`** runs on the target machine and is idempotent:
  1. Detect the OS and architecture. Supported: Debian, Raspberry Pi OS, Ubuntu, Amazon Linux 2023. Anything else gets a clear "unsupported" message.
  2. Check for Docker and Compose. If either is missing, offer to install them: `get.docker.com` on Debian/Ubuntu/Pi OS, `dnf` on Amazon Linux. Then add the user to the `docker` group.
  3. Prompt for configuration and write `.env` with `chmod 600`. Each prompt shows the current value as the default, so re-running only changes what you type:
     - `TELEGRAM_BOT_TOKEN` (required, hidden input, format-checked as `<digits>:<35+ chars>`, then validated live with Telegram `getMe`, which shows the bot's @username)
     - `ADMIN_TELEGRAM_ID` (required, numeric, with a hint to get it from @userinfobot)
     - `ANTHROPIC_API_KEY` (optional, hidden; blank turns off the assistant)
     - `AI_MODEL` (default `claude-haiku-5-5`), `AI_DAILY_LIMIT` (default 20)
     - `HEALTHCHECK_URL` (optional)
  4. Create `./data` and `./data/backups`, then run `docker compose up -d --build`.
  5. Wait for the container's healthcheck, print the last log lines, and finish with: "Open t.me/<bot> and send /start".
- Non-interactive mode: `scripts/setup.sh --non-interactive` reads the values from the environment instead of prompting, for automation. `--dry-run` writes `.env` and prints the commands without running Docker.
- **`scripts/deploy-remote.sh user@host`** runs from the user's laptop:
  1. Over SSH, ensure `git` is installed.
  2. Clone the repo (or `git pull` if it's there) into `~/riftbot-sg` on the host.
  3. Run `scripts/setup.sh` there in an interactive SSH session, so the prompts appear on the user's terminal.
  This works with a Tailscale hostname (e.g. `pi@raspberrypi`), an EC2 public DNS name (`ubuntu@ec2-…`) or any VPS. It accepts `-i <keyfile>` for EC2 keys and `--branch <name>`.
- **`scripts/update.sh`** (on host): `git pull`, `docker compose up -d --build`, and prune old images.
- **`scripts/backup-now.sh`** (on host): makes a DB backup immediately. **`scripts/logs.sh`** follows the logs.
- The container has a Docker `HEALTHCHECK` that fails if the last successful sweep is more than 45 minutes old. It reads a kv value through a tiny `node dist/health.js`.
- Secrets live only in `.env` on the host. The scripts never echo them back or put them in a command line visible to `ps`.

### 9.2 Deployment guide
`docs/deployment.md` (and a short "Deploy" section in README.md that links to it) covers:
- **Before you start:** create the bot with @BotFather (token, name, description, about text, commands list, avatar from §9.3); get your Telegram ID; optionally an Anthropic API key and a healthchecks.io check.
- **Raspberry Pi 5:** Raspberry Pi OS Lite 64-bit, optional Tailscale for remote access, run `setup.sh` locally or `deploy-remote.sh` from a laptop, and power and SD-card tips (use an SSD or a quality card, since the DB writes often).
- **AWS EC2:** a suggested instance (t4g.micro/small arm64 or t3.micro), AMI (Ubuntu 24.04 or Amazon Linux 2023), security group with inbound SSH only (no web ports needed), then `deploy-remote.sh -i key.pem ubuntu@<host>`. Note to keep the EBS volume as the data store.
- **Other VPS** (DigitalOcean, Hetzner, Lightsail…): the same as EC2 without the AWS-specific steps.
- **Day-2 operations:** update, logs, backups and restore, rotating the bot token or API key (re-run `setup.sh`), changing the AI model, moving to a new host (copy `data/` and `.env`).
- **Troubleshooting:** the bot doesn't reply (token, or another instance already polling with the same token), Riot errors or hash-rotation messages, healthcheck emails, disk full.

### 9.3 Branding assets
- `assets/branding/` holds an original bot avatar (512×512 PNG, readable in a circle crop), a BotFather description picture (640×360 PNG) and a README banner (1280×640 PNG). They're generated externally from a prompt brief (`assets/branding/PROMPT.md`).
- Assets must be original. Use no Riot or Riftbound logos, card art, champions, or trademarked marks. The name "riftbot-sg" is fine, and the bot describes itself as an unofficial fan tool.
- `docs/deployment.md` explains how to upload the avatar and description picture via @BotFather (`/setuserpic`, `/setdescriptionpic`), and the commands list (`/setcommands`).
- The bot itself does not send images in v1.

## 10. Testing
- Unit tests for the domain logic: filter matching, open/full/size definitions, new-event diffing and baselines, spot re-arm and throttle, alert de-duplication, quiet hours, reminder scheduling, SGT date handling.
- Riot client tests against recorded fixtures: search page, detail (including registrants and a waitlist), the error shape for an unknown hash, and a manifest chunk.
- Filter tests that cover the registration × spots combinations: open+spots, closed+spots, open+full, closed+full, unknown policy.
- Player search tests: partial name, `name#tag`, case-insensitive, same name with different tags, and a renamed player (same id).
- Hash discovery tested on fixture HTML/JS: the manifest is found through a nested chunk reference.
- AI tools: unit-test that write tools produce pending actions and do nothing until confirmed.
- A manual smoke test against the live API plus a test bot token before deploying.

## 11. Roadmap (after v1)
- More regions: users pick a region, and regions get added to the sweep. The data model already supports this.
- Group chat support (e.g. a store or community channel feed).
- Indonesian (Batam) events and other neighbouring areas.
- Calendar export (.ics) for My events.
- CI-driven deploy (GitHub Actions + Tailscale/SSH) on top of `deploy-remote.sh`.

## 12. Decisions and who made them

**User's decisions:** Telegram, private chats only; small invite-only group, onboarded manually; button-first UI; per-user favourites, watches and reminders; the Riot API as the only source (UVS out); hash re-discovery is acceptable; TypeScript; Raspberry Pi 5 hosting; Singapore by default, other regions on the roadmap; registration-opens alerts (via OPEN/CLOSED policy changes, since Riot's start times are unused here); reminders for registered events with day-before and/or 2-hours-before chosen per user; AI assistant with confirm-before-change; 20 AI messages per user per day; model Claude Haiku 5.5, switchable in config; admin alerted on fetch failure; registration (open/closed) and capacity (spots/full) as separate filters; registered player names and tags shown on events and searchable; display each event's own currency; Indonesian events excluded for now.

**Also the user's decisions:** no player watches; an interactive setup/deploy script for the Pi and other hosts (EC2/VPS) that prompts for secrets; a deployment guide in the repo; a prompt brief for generating branding assets.

**My calls, open to correction:**
- Invite deep links.
- 15-minute sweeps, 2-minute spot checks.
- 25-watch limit.
- Batched new-event alerts.
- Quiet hours.
- Change and cancellation alerts for registered events.
- The "Did you register?" follow-up.
- Spot watch re-arms (throttled to 30 min).
- The 8 pm day-before reminder time.
- The 40 km radius with a Singapore/Johor area filter.
- Remembering last-used filters.
- AI effort setting.
- Docker on every host type; `setup.sh` (on-host) plus `deploy-remote.sh` (over SSH) rather than per-cloud tooling such as Terraform.
- Telegram token validated with `getMe` during setup.
- Container healthcheck based on sweep freshness.
- A healthchecks.io dead-man's switch.
- Docker on the Pi.

## 13. Left to the builder
- Exact button layouts and copy, emoji, and pagination sizes within the spirit of §6.
- Whether to use grammY menu/conversation plugins or hand-rolled callback routing.
- The SQLite schema details and migration tool.
- The details-backfill order and the refresh cadence within the request budget in §5.4.
