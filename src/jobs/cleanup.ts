import { mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from '../db/db.js';
import type { Ctx } from '../services/events.js';
import * as eventsRepo from '../db/repos/events.js';
import * as alertsRepo from '../db/repos/alerts.js';
import * as watchRepo from '../db/repos/watches.js';
import { deleteExpired } from '../db/repos/invites.js';
import { pruneExpiredOverrides } from '../services/limits.js';
import { toSgt } from '../time.js';
import { log } from '../log.js';

const DAY_MS = 24 * 3600_000;
const BACKUP_RE = /^riftbot-\d{8}\.db$/;

const daysBefore = (iso: string, days: number) => new Date(Date.parse(iso) - days * DAY_MS).toISOString();

/** Daily: drop events more than a day past, expired invites, ended watches and dedupe keys of deleted events; then back up. */
export async function runCleanup(ctx: Ctx, opts: { backupDir?: string } = {}): Promise<void> {
  const { db } = ctx;
  const now = ctx.now();
  const counts = db.transaction(() => ({
    events: eventsRepo.deletePast(db, daysBefore(now, 1)),
    invites: deleteExpired(db, now),
    watches: watchRepo.deleteEnded(db, now),
    baseline: watchRepo.pruneBaseline(db),
    sent: alertsRepo.pruneSentForGoneEvents(db),
    limits: pruneExpiredOverrides(ctx),
  }))();
  log.info(counts, 'cleanup done');
  const path = await backupDb(db, opts.backupDir ?? join(ctx.config.dataDir, 'backups'), now);
  log.info({ path }, 'backup written');
}

/** Writes `<dir>/riftbot-YYYYMMDD.db` (SGT date) and keeps the newest `keep` such backups. */
export async function backupDb(db: Db, dir: string, nowIso: string, keep = 7): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `riftbot-${toSgt(nowIso).toFormat('yyyyMMdd')}.db`);
  await db.backup(path);
  const old = readdirSync(dir).filter((f) => BACKUP_RE.test(f)).sort().reverse().slice(keep);
  for (const f of old) unlinkSync(join(dir, f));
  return path;
}
