import type { Db } from '../db.js';

export function kvGet(db: Db, key: string): string | null {
  return ((db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined)?.value) ?? null;
}
export function kvSet(db: Db, key: string, value: string): void {
  db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}
export function kvDelete(db: Db, key: string): void {
  db.prepare('DELETE FROM kv WHERE key = ?').run(key);
}
/** All entries whose key starts with `prefix`, ordered by key. */
export function kvList(db: Db, prefix: string): { key: string; value: string }[] {
  return db.prepare("SELECT key, value FROM kv WHERE substr(key, 1, ?) = ? ORDER BY key").all(prefix.length, prefix) as { key: string; value: string }[];
}
