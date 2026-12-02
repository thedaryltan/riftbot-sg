import * as settingsRepo from '../db/repos/settings.js';
import type { UserSettings } from '../domain/types.js';
import type { Ctx } from './events.js';

export function getSettings(ctx: Ctx, userId: number): UserSettings {
  return settingsRepo.getSettings(ctx.db, userId);
}

/** Shallow merge, with `quiet` merged field by field. Returns the saved settings. */
export function updateSettings(ctx: Ctx, userId: number, patch: Partial<UserSettings>): UserSettings {
  const cur = settingsRepo.getSettings(ctx.db, userId);
  const next: UserSettings = { ...cur, ...patch, quiet: { ...cur.quiet, ...(patch.quiet ?? {}) } };
  settingsRepo.saveSettings(ctx.db, userId, next);
  return next;
}
