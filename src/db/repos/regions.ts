import type { Db } from '../db.js';
import type { Region } from '../../riot/client.js';

export function getRegion(db: Db, id: string): Region | null {
  return (db.prepare('SELECT lat, lng, radius_m radiusM FROM regions WHERE id = ?').get(id) as Region | undefined) ?? null;
}
