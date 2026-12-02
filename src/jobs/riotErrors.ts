import type { Db } from '../db/db.js';
import { kvGet, kvSet } from '../db/repos/kv.js';
import { RiotError } from '../riot/client.js';

const KEY = 'riot:errors';
const DAY_MS = 24 * 3600_000;

/** Appends `nowIso` to kv `riot:errors` when `e` is a RiotError, trimming entries older than 24 h. */
export function noteRiotError(db: Db, e: unknown, nowIso: string): void {
  if (!(e instanceof RiotError)) return;
  let list: string[] = [];
  try {
    const parsed = JSON.parse(kvGet(db, KEY) ?? '[]');
    if (Array.isArray(parsed)) list = parsed.filter((x): x is string => typeof x === 'string');
  } catch { /* corrupt value: start over */ }
  const cut = Date.parse(nowIso) - DAY_MS;
  list = list.filter((t) => Date.parse(t) >= cut);
  list.push(nowIso);
  kvSet(db, KEY, JSON.stringify(list));
}
