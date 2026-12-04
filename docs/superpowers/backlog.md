# riftbot-sg — feature backlog

## Ask a Judge (rules Q&A): first version built 2026-12-04

**Built (v1):**
- ⚖️ Ask a Judge on Home and `/judge` (`/judge <question>` asks directly). One question per turn, no follow-up history.
- Tools: `search_rules(query, kinds?)` (FTS5 BM25 over sections plus rulings, rulings first), `open_section(number)` (with sub-sections), `lookup_card(name)` (card text plus errata, FAQ and rulings that mention it). The prompt holds each document's table of contents, the glossary sections and all admin rulings.
- Answers cite sources as `[Core Rules 103.2]`, `[Card: X]`, `[Ruling N]`, end with a confidence line, and suggest a floor judge when the material doesn't settle it.
- ✅ / ❌ / 🤷 feedback (asker only). Every request is logged: question, searches, sources, answer, model, status, feedback.
- Admin (/admin → ⚖️ Judge): document upload (.txt/.md, by kind; same title replaces), review queue (❌, then 🤷, then the rest), mark reviewed, add a ruling from an entry, ruling add/edit/delete, JSON export.
- Who can ask: all invited users. Separate daily limit `JUDGE_DAILY_LIMIT` (default 10, admin exempt). Model `JUDGE_MODEL` (default `AI_MODEL`), effort `JUDGE_EFFORT` (default medium).
- Removing a user keeps their judge log entries with the user id set to 0.

**Not in v1 (next steps):**
- Vector search (`sqlite-vec` plus a local embedding model, or Voyage AI). Search is behind `searchSections`/`search_rules`, so it can become hybrid without touching the screens. Add it if the feedback log shows retrieval misses.
- PDF upload. Today the admin converts PDFs to text first.
- Fetching the rules documents automatically from the Rules Hub. (Card text: done, synced weekly from the official card gallery's embedded page data; printed text only, so errata documents override it.)
- Measure the real token sizes of the documents once they're loaded, and tune the prompt caps.

**Original design notes:**

**Intent:** players ask Riftbound rules questions in plain English and get an answer that cites the rules. The admin uses feedback to keep improving the judge.

**Decided with the user:**
- **Asking:** reached via ⚖️ Ask a Judge (and `/judge`). The judge answers in plain English and cites its sources: rule section numbers, cards, FAQ entries, admin rulings.
- **Feedback:** every answer has ✅ Correct / ❌ Wrong / 🤷 Unsure buttons. Every request is logged: question, searches and sections the judge used, answer, model, and the feedback.
- **Admin review:** an admin reviews the feedback before anything changes. From a reviewed entry the admin can add or edit a ruling. The ❌ and 🤷 entries come first. The log can be exported.
- **Admin rulings:** the admin can add, edit and delete individual rulings. They're indexed with the documents and take priority when relevant.
- **Corpus:**
  - [Core Rules](https://riftbound.leagueoflegends.com/en-us/news/rules-and-releases/gameplay-guide-core-rules) and Tournament Rules, from the [Rules Hub](https://riftbound.leagueoflegends.com/en-us/rules-hub);
  - full card text, including errata (the Origins, Spiritforged and Vendetta errata posts);
  - set FAQs and clarifications;
  - Core Rules patch notes.
  - *Proposal:* the admin uploads updated PDFs or docs to the bot.
- **Retrieval approach (user leaning, not final):** the judge browses the material using tools instead of a single retrieve-then-answer step:
  - `search_rules(query)`: hybrid search, vector plus keyword (BM25), returning passages with section numbers;
  - `open_section(number)`;
  - `lookup_card(name)`.

  The prompt holds the table of contents, the glossary and the admin rulings.
- **Hosting:** *proposal:* SQLite on the Pi (`sqlite-vec` plus FTS5) in the bot's database. Search sits behind one tool, so moving to AWS OpenSearch later only swaps that tool.
- **Embeddings:** *proposal:* start with a small local embedding model on the Pi, and switch to Voyage AI if the feedback log shows retrieval misses.

**Open:**
- Card text source: Riot's "Watcher" database or API. Access is unconfirmed; riftboundfaq.com could serve as a cross-check.
- Measure the real token sizes of the documents.
- Who can ask: all invited users? A separate daily limit from the assistant?
- How answers are worded: confidence, when to say "ask a floor judge".

## Calendar view: built (2026-12-04)
A 📅 Calendar on the Home menu (and `/calendar`) shows a month grid with event counts per day and ✓ on your registered days. It has its own Type and ⭐ My stores filters, separate from search, and uses the default area. Tap a day to list its events. It's built as an in-chat grid made of text and buttons.

**Possible later:** a Telegram Mini App calendar with event names in the cells. That needs a public HTTPS endpoint for the Pi, such as a Cloudflare Tunnel.
