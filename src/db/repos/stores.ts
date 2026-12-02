import type { Db } from '../db.js';
import type { Store } from '../../domain/types.js';

const COLS = 'id, region_id regionId, name, address, city, lat, lng';

export function upsertStores(db: Db, stores: Store[]): void {
  const stmt = db.prepare(`INSERT INTO stores (id, region_id, name, address, city, lat, lng) VALUES (@id,@regionId,@name,@address,@city,@lat,@lng)
    ON CONFLICT(id) DO UPDATE SET region_id=excluded.region_id, name=excluded.name,
      address=COALESCE(excluded.address, stores.address), city=COALESCE(excluded.city, stores.city),
      lat=COALESCE(excluded.lat, stores.lat), lng=COALESCE(excluded.lng, stores.lng)`);
  db.transaction(() => { for (const s of stores) stmt.run(s); })();
}
export function listStores(db: Db, regionId: string): Store[] {
  return db.prepare(`SELECT ${COLS} FROM stores WHERE region_id = ? ORDER BY lower(name), id`).all(regionId) as Store[];
}
export function searchStores(db: Db, q: string): Store[] {
  const like = `%${q.toLowerCase().replace(/[\\%_]/g, m => '\\' + m)}%`;
  return db.prepare(`SELECT ${COLS} FROM stores WHERE lower(name) LIKE ? ESCAPE '\\' ORDER BY lower(name), id LIMIT 50`).all(like) as Store[];
}
export function getStore(db: Db, id: string): Store | null {
  return (db.prepare(`SELECT ${COLS} FROM stores WHERE id = ?`).get(id) as Store | undefined) ?? null;
}
