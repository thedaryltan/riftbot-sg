import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Bot } from 'grammy';
import type { RunnerHandle } from '@grammyjs/runner';
import { loadConfig } from './config.js';
import { openDb } from './db/db.js';
import { kvGet, kvSet } from './db/repos/kv.js';
import { RateLimiter } from './riot/limiter.js';
import { RiotClient } from './riot/client.js';
import { HashStore, makeOnHashRejected } from './riot/hashes.js';
import { createBot } from './bot/bot.js';
import { startPolling } from './bot/polling.js';
import { makeSend, telegramRenderer } from './bot/screens/alerts.js';
import { createNotifier } from './jobs/notifier.js';
import { startScheduler, type Job } from './jobs/scheduler.js';
import { runSweep } from './jobs/sweep.js';
import { runDetails } from './jobs/details.js';
import { runWatchCheck } from './jobs/watchCheck.js';
import { runTimeJob } from './jobs/timeJob.js';
import { runCleanup } from './jobs/cleanup.js';
import { runCardSync } from './jobs/cards.js';
import type { Ctx } from './services/events.js';
import { sgtDayKey, toSgt } from './time.js';
import { log } from './log.js';

const CLEANUP_SGT_HOUR = 4;
const MINUTE = 60_000;
let shuttingDown = false;

function readVersion(): string {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version as string;
  } catch {
    return '0.0.0';
  }
}

/** Once per SGT day, during the 04:00 hour. Ticked every minute. */
async function maybeCleanup(ctx: Ctx): Promise<void> {
  const now = ctx.now();
  if (toSgt(now).hour !== CLEANUP_SGT_HOUR) return;
  const today = sgtDayKey(now);
  if (kvGet(ctx.db, 'cleanup:lastDay') === today) return;
  kvSet(ctx.db, 'cleanup:lastDay', today);
  await runCleanup(ctx);
}

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const db = openDb(join(config.dataDir, 'riftbot.db')); // migration 1 seeds region 'sg'
  const now = () => new Date().toISOString();
  kvSet(db, 'process:startedAt', now());

  // The notifier needs the bot (to send) and the bot needs the notifier (assistant sink): bind the bot late.
  let bot!: Bot;
  let notifier!: ReturnType<typeof createNotifier>;

  const limiter = new RateLimiter();
  const hashes = new HashStore(db);
  let riot!: RiotClient;
  const ctx = { db, config, now } as Ctx;
  riot = new RiotClient({
    limiter,
    version: readVersion(),
    getHash: (op) => hashes.get(op),
    onHashRejected: makeOnHashRejected(db, { fetchText: (u) => riot.fetchText(u) }, (m) => notifier.admin('hash', m)),
  });
  ctx.riot = riot;

  notifier = createNotifier(ctx, (...a) => makeSend(bot, ctx)(...a), telegramRenderer(ctx));
  ({ bot } = createBot(ctx, { assistant: { sink: notifier }, judge: { sink: notifier } }));

  const jobs: Job[] = [
    {
      name: 'sweep',
      everyMs: config.sweepMinutes * MINUTE,
      run: async () => {
        await runSweep(ctx, notifier);
        await runDetails(ctx, 120, notifier);
      },
    },
    { name: 'watchCheck', everyMs: config.watchCheckMinutes * MINUTE, run: () => runWatchCheck(ctx, notifier) },
    { name: 'timeJob', everyMs: MINUTE, run: () => runTimeJob(ctx, notifier) },
    { name: 'cleanup', everyMs: MINUTE, run: () => maybeCleanup(ctx) },
    { name: 'cards', everyMs: 60 * MINUTE, run: () => runCardSync(ctx, notifier) }, // weekly sync of the official card gallery
  ];
  const stopScheduler = startScheduler(jobs);
  let runner: RunnerHandle | undefined;

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, 'shutting down');
    try {
      if (runner?.isRunning()) await runner.stop(); // stops fetching; waits for updates being handled
      await stopScheduler(); // waits for in-flight jobs
    } catch (e) {
      log.error({ err: (e as Error).message }, 'error during shutdown');
    } finally {
      db.close();
      process.exit(0);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await bot.init();
  runner = startPolling(bot);
  log.info({ username: bot.botInfo.username }, 'bot started');
  await runner.task();
}

main().catch((e) => {
  if (shuttingDown) return; // the shutdown handler exits
  log.fatal({ err: (e as Error).message }, 'fatal');
  process.exit(1);
});
