<p align="center">
  <img src="assets/branding/banner-1280x640.png" alt="riftbot-sg — Unofficial Riftbound event finder for Singapore" width="100%">
</p>

# riftbot-sg

**riftbot-sg** is an unofficial Telegram bot that helps Riftbound players in Singapore find events at local game stores and keep track of them. You can search, set alerts and get reminders by tapping buttons, or by asking in plain English.

It covers what the [official event portal](https://playriftbound.com/en-US/events) can't do. For example: *"Summoner Skirmishes this weekend, registration open, fewer than 8 players signed up."*

> ⚠️ riftbot-sg is a fan project. It is not affiliated with, endorsed by, or sponsored by Riot Games. Event data comes from Riot's public event listings.

---

## Contents

- [What it does](#what-it-does)
- [Using the bot](#using-the-bot)
- [How it works](#how-it-works)
- [Deployment](#deployment)
- [Configuration](#configuration)
- [Development](#development)
- [Project docs](#project-docs)

---

## What it does

| | Feature | Details |
|---|---|---|
| 🔎 | **Event search** | Filter by event type, format (Constructed/Sealed/Draft), 1v1/2v2, date, registration (open/closed), spots (has spots/full), waitlist, player count, fee, store and area. Text search covers event names, store names and addresses. |
| 📅 | **Calendar** | A month view showing how many events are on each day, with ✓ on days you've registered for. Filter by event type or your favourite stores, and tap a day to see its events. |
| 👥 | **Player lists and player search** | See who's registered or waitlisted for an event, as `name#tag`. Search for a player to see which events they've signed up for. |
| 🏪 | **Stores** | Browse about 160 Singapore stores, star your favourites, and see each store's upcoming events. |
| 🔔 | **Watches** | Get an alert when a store or a saved search gets a **new event**, when a full event gets a **free spot**, or when a closed event **opens registration**. |
| 🗓 | **My events and reminders** | Mark events you've registered for. Get reminders the **day before (8 pm)** and/or **2 hours before**, plus a heads-up if the event changes or disappears. |
| 💬 | **AI assistant** | Type requests like *"ping me if anything at Abyss opens up this weekend"*. Changes to your watches or favourites always ask you to **confirm** first. |
| ⚖️ | **Ask a Judge** | Ask a Riftbound rules question in plain English. The judge looks it up in the rules, card text, FAQs, errata and the admin's rulings, and answers with citations. Rate each answer ✅ / ❌ / 🤷 so the admin can improve it. |
| 🔐 | **Invite-only** | Only approved users can use the bot. The admin invites people with one-time links. |

Registering for an event still happens on playriftbound.com, which needs your Riot account. Every event in the bot links straight to its page there.

---

## Using the bot

### Getting in
Ask the admin for an invite link (`t.me/<bot>?start=<code>`), open it, and tap **Start**. If you message the bot without an invite, you'll get *"This bot is invite-only."*

### Home menu
Send `/start` to get:

```
🔎 Find events   📅 Calendar
🗓 My events     🏪 Stores
🔔 My watches    ⚙️ Settings
⚖️ Ask a Judge
```

Everything works with buttons, and screens update in place so the chat doesn't fill up. Shortcuts also work: `/find`, `/calendar`, `/myevents`, `/stores`, `/watches`, `/settings`, `/judge`, `/help`.

### Calendar
**📅 Calendar** (or `/calendar`) shows the month at a glance. The buttons are the calendar:

```
📅 December 2026 · All events
437 upcoming events this month · busiest: Sat 19 (43), Fri 4 (42)
✓ Yours: Sun 13

[ Mo ][ Tu ][ We ][ Th ][ Fr ][ Sa ][ Su ]
[    ][ 𝟏  ][ 𝟐  ][ 𝟑  ][ 𝟒⁴²][ 𝟓³²][ 𝟔²⁶]
[ 𝟕¹⁶][ 𝟖²⁰][ 𝟗¹⁹][𝟏𝟎¹⁸][𝟏𝟏¹⁵][𝟏𝟐¹⁴][𝟏𝟑⁹ ]
```

- **Buttons:** each button is a **bold date** with the number of events as small raised digits, so `𝟏𝟗⁴³` means 43 events on the 19th.
- **Days:** tap a date to list its events, then tap a number to open one. Past days and days with no events show only the date.
- **Summary:** the text above shows the month's total, the busiest days and the days you've registered for (✓).
- **Filters:** **Type** opens a list of All, Skirmish, Nexus Night and the other types to pick from. **⭐ My stores** shows only your favourite stores.
- **Area:** your default area from ⚙️ Settings.
- **Months:** ◀ ▶ move between months, up to the furthest month Riot has events for. **Today** jumps back to the current month.

### Finding events
**🔎 Find events** opens a filter panel. Tap a filter marked ▾ to see all its values as a list, then tap the one you want (✓ marks the current value). Buttons marked ▸ switch between two values.

```
Type: Any ▾       Format: Any ▾
Players: Any ▾    Reg.: Any ▾
When: 14 days ▾   Spots: Any ▾
Size: Any ▾       Fee: Any ▾
Waitlist: Any     Stores: All ▸
Area: Singapore ▸ [♻ Reset]
[🔤 Text search]  [👤 Player]
[Show 12 results →]
[💾 Save as watch]
```

The options behind each button:
- **Type**: Nexus Night, Summoner Skirmish, Pre-Rift, Nexus Cup, Challenge Series, Learn to Play, Open Play.
- **Format**: Constructed, Sealed, Draft. **Players**: 1v1 or 2v2.
- **When**: Today, This weekend, 7 days, 14 days (the default), All, or 📅 Pick dates.
- **Size**: fewer than 8 or 16 registered, or at least 2 or 4 spots left. **Fee**: Free or up to SGD 15.
- **Stores**: all stores, or only your favourites. **Area**: Singapore, or Singapore + Johor.

**Registration** and **spots** are separate filters because they mean different things:
- 🟢 **open**: anyone can sign up on playriftbound.com.
- 🔒 **closed**: the organiser takes sign-ups another way and adds names themselves. Check the event description for how to join.
- ⛔ **full**: every spot is taken. A closed event can also be full.

Results show the date, name and `registered/capacity`. Tap one to open it.

### Event details
An event shows the date and time, store and address, fee (in the currency the event lists), type and format, BO1/BO3, spots and waitlist, registration status, and the organiser's description. Its buttons:

- **🌐 Open on playriftbound** – go to the official page to register.
- **👥 Players** – the registered list, then the waitlist in order. Tap a player to see their other events.
- **✅ I'm registered** – adds the event to 🗓 My events and turns on reminders.
- **🔔 Alert me if a spot opens** – shown on full events.
- **🔔 Alert me when registration opens** – shown on closed events.
- **⭐ Favourite store** / **🔔 Watch this store**.
- **📍 Map**.

### Watches and alerts
Watches are listed under **🔔 My watches**, where you can ⏸ pause or 🗑 delete them. You can have up to 25.

| Watch | Alerts you when… |
|---|---|
| 🆕 New events | A store or saved search gets an event it didn't have before, on any upcoming date (the search's date filter isn't kept). Watches can't filter by player. Several new events found together arrive as one message. |
| 🎟 Spot opens | A full event has a free spot. It's checked about every 2 minutes (every 30 minutes for events more than a week away). |
| 🔓 Registration opens | A closed event switches to open. |

Set **quiet hours** in ⚙️ Settings (🌙, with your own start and end times) to hold alerts overnight. They arrive together as one summary in the morning.

### Reminders
In ⚙️ Settings, choose **Day before (8 pm)** and/or **2h before**. Both are on by default. The times are fixed: the day-before reminder goes out from 20:00 SGT the evening before (it isn't sent if you mark the event later than midnight before it), and the other 2 hours before the start. If an event you've marked changes time or place, or disappears from the listings, the bot tells you.

### The assistant
If you type something that isn't a reply to a prompt, the assistant handles it:

> *"any skirmishes this saturday with under 8 people?"*
> *"is rubyrose playing anything this week?"*
> *"watch Abyss for new Nexus Nights"* → shows **✅ Confirm / ✖ Cancel**

It can do everything the buttons can do. Each person gets **20 assistant messages a day** by default (`AI_DAILY_LIMIT`; the admin is exempt), and the buttons always work.

### Ask a Judge
Tap **⚖️ Ask a Judge** (or send `/judge`, or `/judge <question>`) and type a rules question:

> *"Can I play a spell during my opponent's showdown?"*

The judge searches the rules documents the admin has loaded, opens the sections it needs, looks up cards, and answers in plain English with its sources in brackets, e.g. `[Core Rules 101.2]`, `[Card: Jinx]`, `[Ruling 4]`. Each answer ends with a confidence line, and when the material doesn't settle the question the judge says so and suggests a floor judge. Tap **✅ Correct**, **❌ Wrong** or **🤷 Unsure** under the answer.

Each person gets **10 judge questions a day** by default (`JUDGE_DAILY_LIMIT`; the admin is exempt), separate from the assistant's limit. Every question is logged with the searches and sections the judge used, the answer, the model and the feedback.

### Admin
The admin (set by `ADMIN_TELEGRAM_ID`) uses `/admin` for:
- **Invite**: creates a one-time link that lasts 7 days.
- **Users**: lists users. Tap one to remove them, or to give them a higher (or unlimited) daily limit for the assistant or Ask a Judge, for 1 day, 7 days, 30 days or with no end date. When it ends, they go back to the default (`AI_DAILY_LIMIT` / `JUDGE_DAILY_LIMIT`).
- **Status**: shows the last data refresh, event count and API health.
- **⚖️ Judge**:
  - **Documents**: upload the rules as `.txt` or `.md` files (Core Rules, Tournament Rules, card text, FAQs, errata, patch notes). Pick the kind, then send the file; the caption is its title, and a file with the same title replaces the old one. Numbered rules (`103.2 …`) and Markdown headings become sections; for card text, give each card a heading or separate cards with a blank line. PDFs need converting to text first.
  - **Review**: answers to review, ❌ and 🤷 first. Open one to see the question, answer, searches and sources, then mark it reviewed or **add a ruling** from it.
  - **Rulings**: add, edit and delete your own rulings. The judge sees every ruling and puts them ahead of the documents.
  - **Export log**: the whole judge log as a JSON file.
  - **🃏 Sync cards**: card text comes from Riot's official card gallery (playriftbound.com/en-us/card-gallery). The bot syncs it weekly by itself (the admin is alerted if a sync fails), and this button syncs it now. The gallery shows printed text, so upload the errata posts too: the judge puts errata ahead of the printed wording.

The admin is also messaged automatically if fetching data keeps failing.

---

## How it works

```mermaid
flowchart LR
    subgraph Host["Raspberry Pi 5 / EC2 / VPS (Docker)"]
        direction TB
        Jobs["Background jobs<br/>sweep · details · watch check · reminders · cleanup"]
        Limiter["Rate limiter<br/>≤ 1 request/s"]
        DB[("SQLite<br/>events · stores · players<br/>users · watches · alerts")]
        Bot["Telegram bot<br/>(grammY, long polling)"]
        AI["Assistant<br/>(tool use → same services)"]
        Jobs --> Limiter
        Jobs <--> DB
        Bot <--> DB
        Bot --> AI
        AI <--> DB
    end
    Limiter -->|GraphQL| Riot["Riot playriftbound API"]
    Bot <-->|HTTPS| TG["Telegram"]
    AI -->|HTTPS| Claude["Anthropic API<br/>(Claude Haiku 5.5)"]
    Jobs -->|ping| HC["healthchecks.io<br/>(optional)"]
```

- **One Node.js process** (TypeScript) runs the bot and the background jobs. Data is stored in a single SQLite file.
- **Data source:** Riot's public event API at `events.playriftbound.com`. The bot uses two of the queries Riot's own site uses: an area search (about 1,400 Singapore events in 14 pages) and a per-event detail lookup (description, registration status, player list).
  - Riot only accepts pre-approved queries, identified by a hash that can change when Riot updates its site. If that happens, the bot finds the new hash in Riot's site files by itself and lets the admin know.
- **Polite by design:** every request to Riot goes through one rate limiter, at most one per second. That adds up to about 3,000–4,000 requests a day, similar to one person keeping the events page open.

| Job | How often | What it does |
|---|---|---|
| Sweep | every 15 min | Refreshes all Singapore events, finds new, changed or removed ones, and sends new-event alerts. |
| Details | after each sweep | Fetches descriptions, registration status and player lists. Events in the next week are refreshed every 6 h, the rest daily. |
| Watch check | every 2 min | Re-checks only the events someone is watching for a free spot or for registration opening. Events more than 7 days away are re-checked at most every 30 min. |
| Reminders | every 1 min | Sends reminders and held quiet-hours alerts. |
| Cleanup | daily | Removes past events and makes a nightly database backup (7 kept). |

- **Search is instant**, because it runs on the local database. Opening an event re-checks it live with Riot if the stored copy is more than 5 minutes old.
- **No open ports:** the bot polls Telegram, so the host only makes outgoing connections.

### Code layout

```
src/
  riot/      Riot API client, rate limiter, query-hash discovery, response mapping
  domain/    pure logic: filters, area rules, sweep diffing, alert & reminder rules
  db/        SQLite schema, migrations, repositories
  services/  shared actions used by both the buttons and the assistant
  jobs/      scheduler, sweep, details, watch check, reminders, cleanup, notifier
  bot/       grammY bot, access control, screens and callbacks
  ai/        assistant loop and tools (writes need confirmation); Ask a Judge (judge.ts)
scripts/     setup, remote deploy, update, backup, logs
docs/        deployment guide, design spec, build plan
```

---

## Deployment

The bot runs in Docker on any always-on Linux machine: a **Raspberry Pi 5** (the main target), **AWS EC2**, or any **VPS** (DigitalOcean, Hetzner, Lightsail…), on arm64 or x86.

**You'll need:**
1. A bot token from [@BotFather](https://t.me/BotFather) (`/newbot`).
2. Your Telegram user ID, which you can get from [@userinfobot](https://t.me/userinfobot).
3. *(Optional)* An [Anthropic API key](https://console.anthropic.com) for the assistant.
4. *(Optional)* A [healthchecks.io](https://healthchecks.io) check URL, so you're emailed if the bot stops.

**On the machine itself** (e.g. over SSH on your Pi):

```bash
git clone https://github.com/thedaryltan/riftbot-sg.git
```

```bash
cd riftbot-sg && ./scripts/setup.sh
```

**From your laptop to a remote machine** (Tailscale name, EC2 host or VPS):

```bash
./scripts/deploy-remote.sh pi@raspberrypi
```

```bash
./scripts/deploy-remote.sh -i ~/.ssh/my-key.pem ubuntu@ec2-1-2-3-4.ap-southeast-1.compute.amazonaws.com
```

`setup.sh` does the following:
- offers to install Docker if it's missing (`--yes` accepts automatically);
- asks for your token, admin ID and optional keys (secrets are typed hidden);
- checks the token with Telegram;
- writes `.env` readable only by you;
- starts the bot and waits until it's healthy.

Re-run it any time to change a setting. It keeps your existing values unless you type new ones.

For automation, `./scripts/setup.sh --non-interactive` reads `TELEGRAM_BOT_TOKEN`, `ADMIN_TELEGRAM_ID` and the other variables below from the environment, and `--dry-run` writes `.env` without touching Docker.

**Day to day:**

```bash
./scripts/update.sh
```

```bash
./scripts/logs.sh
```

```bash
./scripts/backup-now.sh
```

📖 The full guide, [docs/deployment.md](docs/deployment.md), covers:
- BotFather setup, including uploading the avatar and description picture from [`assets/branding/`](assets/branding/);
- Raspberry Pi, EC2 and VPS steps;
- backups and restore, rotating secrets, moving hosts;
- troubleshooting.

---

## Configuration

These settings live in `.env`. `setup.sh` writes the file, and `.env.example` lists every option.

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `TELEGRAM_BOT_TOKEN` | ✅ | | Bot token from @BotFather |
| `ADMIN_TELEGRAM_ID` | ✅ | | Your numeric Telegram ID (admin) |
| `ANTHROPIC_API_KEY` | | | Turns on the assistant. Leave blank to turn it off |
| `AI_MODEL` | | `claude-haiku-5-5` | Model for the assistant, e.g. `claude-opus-5-5` |
| `AI_EFFORT` | | `low` | Assistant reasoning effort |
| `AI_DAILY_LIMIT` | | `20` | Assistant messages per user per day (admin exempt) |
| `JUDGE_MODEL` | | `AI_MODEL` | Model for Ask a Judge |
| `JUDGE_EFFORT` | | `medium` | Ask a Judge reasoning effort |
| `JUDGE_DAILY_LIMIT` | | `10` | Judge questions per user per day (admin exempt) |
| `HEALTHCHECK_URL` | | | Pinged after each successful sweep |
| `LOG_LEVEL` | | `info` | Log detail |

Check intervals and watch limits also have defaults; see `.env.example`. Reminder times are fixed (20:00 SGT the day before and 2 hours before); each user picks which ones they get in ⚙️ Settings.

---

## Development

Requires Node.js 22.

```bash
npm install
```

```bash
npm test
```

```bash
npm run dev
```

- Tests use Vitest and run against recorded Riot responses, so they need no network access.
- `scripts/record-fixtures.ts` refreshes those recordings from the live API.
- `npm run dev` runs the bot locally, reading settings from `.env` in the project folder.

---

## Project docs

- [Design spec](docs/superpowers/specs/2026-12-02-riftbot-sg-design.md): features, data source findings and decisions.
- [Build plan](docs/superpowers/plans/2026-12-02-riftbot-sg.md): the step-by-step implementation plan.
- [Deployment guide](docs/deployment.md).

## License

[MIT](LICENSE). Riftbound and Riot Games are trademarks of Riot Games, Inc. This project is not affiliated with Riot Games.
