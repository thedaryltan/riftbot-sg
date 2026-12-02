import { randomBytes } from 'node:crypto';
import type { Db } from '../db.js';
import { iso } from '../db.js';
import { addUser } from './users.js';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TTL_MS = 7 * 24 * 3600_000;

export function createInvite(db: Db, nowIso: string): string {
  const bytes = randomBytes(10);
  let code = '';
  for (let i = 0; i < 10; i++) code += ALPHABET[bytes[i] & 31];
  const now = iso(nowIso);
  db.prepare('INSERT INTO invites (code, created_at, expires_at) VALUES (?,?,?)').run(code, now, new Date(Date.parse(now) + TTL_MS).toISOString());
  return code;
}

export function redeemInvite(db: Db, code: string, tgId: number, nowIso: string): boolean {
  const now = iso(nowIso);
  return db.transaction(() => {
    const res = db.prepare('UPDATE invites SET redeemed_by = ?, redeemed_at = ? WHERE code = ? AND redeemed_by IS NULL AND expires_at > ?')
      .run(tgId, now, code.trim().toUpperCase(), now);
    if (res.changes === 0) return false;
    addUser(db, tgId, String(tgId));
    return true;
  })();
}

/** Deletes unredeemed invites that have expired. */
export function deleteExpired(db: Db, nowIso: string): number {
  return db.prepare('DELETE FROM invites WHERE redeemed_by IS NULL AND expires_at <= ?').run(iso(nowIso)).changes;
}
