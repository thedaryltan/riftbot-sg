import * as favRepo from '../db/repos/favourites.js';
import type { Ctx } from './events.js';

export function addFavourite(ctx: Ctx, userId: number, storeId: string): void {
  favRepo.add(ctx.db, userId, storeId);
}
export function removeFavourite(ctx: Ctx, userId: number, storeId: string): void {
  favRepo.remove(ctx.db, userId, storeId);
}
export function listFavourites(ctx: Ctx, userId: number): string[] {
  return favRepo.list(ctx.db, userId);
}
