import type { Ctx } from './events.js';

/** The two metered features. Each has a default daily limit in config; the admin can override it per user. */
export type LimitKind = 'ai' | 'judge';
export const LIMIT_KINDS: readonly LimitKind[] = ['ai', 'judge'];
export const LIMIT_LABELS: Record<LimitKind, string> = { ai: 'Assistant', judge: 'Ask a Judge' };

export interface LimitOverride { userId: number; kind: LimitKind; dailyLimit: number | null; expiresAt: string | null; setAt: string }

export const defaultLimit = (ctx: Ctx, kind: LimitKind): number =>
  kind === 'ai' ? ctx.config.aiDailyLimit : ctx.config.judgeDailyLimit;

/** The user's override, or null when there is none or it has expired. */
export function getOverride(ctx: Ctx, userId: number, kind: LimitKind): LimitOverride | null {
  const r = ctx.db.prepare(`SELECT user_id userId, kind, daily_limit dailyLimit, expires_at expiresAt, set_at setAt
    FROM user_limits WHERE user_id = ? AND kind = ?`).get(userId, kind) as LimitOverride | undefined;
  if (!r) return null;
  return r.expiresAt && Date.parse(r.expiresAt) <= Date.parse(ctx.now()) ? null : r;
}

/** Today's limit for the user: their live override, else the default. null = unlimited. */
export function effectiveLimit(ctx: Ctx, userId: number, kind: LimitKind): number | null {
  const o = getOverride(ctx, userId, kind);
  return o ? o.dailyLimit : defaultLimit(ctx, kind);
}

/** Sets an override. `dailyLimit` null = unlimited; `days` 0 = no end date. */
export function setOverride(ctx: Ctx, userId: number, kind: LimitKind, dailyLimit: number | null, days: number): LimitOverride {
  const now = ctx.now();
  const expiresAt = days > 0 ? new Date(Date.parse(now) + days * 24 * 3600_000).toISOString() : null;
  ctx.db.prepare(`INSERT INTO user_limits (user_id, kind, daily_limit, expires_at, set_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id, kind) DO UPDATE SET daily_limit = excluded.daily_limit, expires_at = excluded.expires_at, set_at = excluded.set_at`)
    .run(userId, kind, dailyLimit, expiresAt, now);
  return { userId, kind, dailyLimit, expiresAt, setAt: now };
}

export function clearOverride(ctx: Ctx, userId: number, kind: LimitKind): boolean {
  return ctx.db.prepare('DELETE FROM user_limits WHERE user_id = ? AND kind = ?').run(userId, kind).changes > 0;
}

/** Live overrides for every user, for the admin's users list. */
export function liveOverrideUsers(ctx: Ctx): Set<number> {
  const rows = ctx.db.prepare('SELECT user_id u, expires_at e FROM user_limits').all() as { u: number; e: string | null }[];
  const now = Date.parse(ctx.now());
  return new Set(rows.filter((r) => !r.e || Date.parse(r.e) > now).map((r) => r.u));
}

/** Expired overrides are ignored when read; the daily cleanup deletes them. */
export function pruneExpiredOverrides(ctx: Ctx): number {
  return ctx.db.prepare('DELETE FROM user_limits WHERE expires_at IS NOT NULL AND expires_at <= ?').run(ctx.now()).changes;
}
