import * as inviteRepo from '../db/repos/invites.js';
import * as userRepo from '../db/repos/users.js';
import type { Ctx } from './events.js';

export interface UserRow { tgId: number; name: string; addedAt: string }

/** Creates a deep-link invite code (7-day expiry). */
export function invite(ctx: Ctx): string {
  return inviteRepo.createInvite(ctx.db, ctx.now());
}

export function redeem(ctx: Ctx, code: string, tgId: number, name: string): boolean {
  return ctx.db.transaction(() => {
    if (!inviteRepo.redeemInvite(ctx.db, code, tgId, ctx.now())) return false;
    if (name.trim()) userRepo.addUser(ctx.db, tgId, name.trim());
    return true;
  })();
}

export function removeUser(ctx: Ctx, tgId: number): void {
  userRepo.removeUser(ctx.db, tgId);
}

export function listUsers(ctx: Ctx): UserRow[] {
  return userRepo.listUsers(ctx.db);
}
