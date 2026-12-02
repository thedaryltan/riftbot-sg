import type { Db } from '../db.js';

export function kvGet(db: Db, key: string): string | null {
  return ((db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined)?.value) ?? null;
}
export function kvSet(db: Db, key: string, value: string): void {
  db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}
