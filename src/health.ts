import Database from 'better-sqlite3';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Db } from './db/db.js';
import { kvGet } from './db/repos/kv.js';

const GRACE_MS = 20 * 60_000;

/** Healthy when the last successful sweep is at most `maxAgeMin` old, or the process started under 20 minutes ago. */
export function checkHealth(db: Db, nowIso: string, maxAgeMin = 45): boolean {
  const now = Date.parse(nowIso);
  const last = kvGet(db, 'sweep:lastSuccessAt');
  if (last && now - Date.parse(last) <= maxAgeMin * 60_000) return true;
  const started = kvGet(db, 'process:startedAt');
  return !!started && now - Date.parse(started) <= GRACE_MS;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let ok = false;
  try {
    const db = new Database(join(process.env.DATA_DIR || './data', 'riftbot.db'), { readonly: true, fileMustExist: true });
    ok = checkHealth(db, new Date().toISOString());
    db.close();
  } catch { /* unreadable db is unhealthy */ }
  process.exit(ok ? 0 : 1);
}
