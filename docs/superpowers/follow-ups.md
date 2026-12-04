# riftbot-sg — known follow-ups

Known issues from the per-task reviews and the final whole-branch review. None blocks a first deployment. The final review rated each one "can wait". The ones nearer the top are worth doing first.

## Worth doing soon
- **Shutdown vs Docker stop timeout.** Docker allows 10 s by default, but shutdown waits for a running sweep, which can take minutes. Two more gaps:
  - `runner.stop()` doesn't drain updates that are still being handled, despite the comment in `src/main.ts`.
  - Fix: add `stop_grace_period: 30s` to `docker-compose.yml`, a stop flag that the sweep and detail loops check, and a short drain (wait for `runner.size() === 0`, capped at a few seconds).
- **A second change to the same event isn't reported.** The `event_changed` dedupe key ignores *what* changed (`src/domain/alerts.ts`). Add the changed fields and new value to the key.
- **AI model handling.** Fallbacks and effort are sent for any non-Haiku model name (`src/ai/assistant.ts`). Use an explicit list of supported `AI_MODEL` values.
- **Hash-discovery robustness** (`src/riot/hashes.ts`), the recovery path:
  - The nested-chunk regex has no left boundary, so truncated bogus URLs use up the 80-fetch budget.
  - Concurrent rejections get `null` mid-crawl. Share the in-flight promise.
  - Partial recovery is reported as success.
- **Riot client hardening.** Cap `Retry-After` at 60 s. Treat GraphQL `errors` alongside partial `data` as a failure.
- **Admin alert edge cases.** The "recovered" message can be swallowed by the 1-hour throttle. A sweep that is always incomplete raises no admin alert, though /admin Status shows it.
- **Blocked users stay paused forever.** After a 403, the user's alerts stay paused even if they later unblock the bot. Unpause on their next message.

## Low impact
- **Alert delivery:** failed `new_event`/`event_changed` sends aren't retried. A reg-open watch is deleted, and a spot watch's last-fired time set, before delivery. Held summaries are truncated at 4096 chars. Reminders still go out for events marked missing.
- **AI assistant:**
  - A failed API call still uses one of the daily 20 messages.
  - A run that hits the iteration cap replies "Done.".
  - Parallel `get_event` calls can queue several live refreshes.
  - The model-chosen watch name is shown first on the confirm card.
  - `maxFee*100` assumes two decimal places.
- **Edit errors:** 429 and other unexpected edit errors show "No longer available" instead of a friendlier retry message.
- **Duplicate watches:** duplicate store, spot or reg-open watches are allowed, and each counts toward the 25-watch limit.
- **Filters:**
  - Capacity-0 events are excluded from "Has spots". Check whether Riot uses 0 to mean uncapped.
  - `pricing: PAID` with fee 0 counts as free.
  - Store search is capped at 50 rows before the region filter.
- **Data hygiene:**
  - Orphaned players and `batch:*` kv rows are never pruned.
  - A detail with a null `countryCode` freezes the country.
  - `mapDetail` defaults a missing `registrationPolicy` to CLOSED.
- **Messages and screens:**
  - The plain-text fallback leaves HTML entities in place.
  - My watches has no 4096-char guard.
  - The event-detail header isn't length-bounded.
  - Back from the player-events screen goes to the results list.
- **Deploy scripts:**
  - Amazon Linux 2 isn't supported, and the compose-plugin download has no checksum.
  - Interactive setup without a TTY gives a confusing message.
  - The token prompt loops if Telegram is unreachable.
- **Tests and tooling:**
  - `tsconfig` doesn't type-check `test/` or `scripts/`.
  - The fake Telegram API never returns errors.
  - Gaps: non-allowlisted callbacks and `/sethash`, health CLI exit codes, batch paging.

## Not yet verified live
- The Docker image build on arm64. The first `setup.sh` run on the Pi will build it.
- Real Telegram and Anthropic calls. The tests use fakes; live Riot calls (sweep and hash discovery) were verified.
