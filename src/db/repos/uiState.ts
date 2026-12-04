import type { Db } from '../db.js';
import { DEFAULT_FILTERS, type Filters } from '../../domain/types.js';

export interface UiState {
  draft: Filters;
  awaiting: null | 'text' | 'player' | 'store' | 'watchName' | 'judge' | 'judgeRuling' | 'judgeDoc';
  page?: number;
  lastQuery?: Filters;
  storeQuery?: string;
  /** Calendar's own filters and last viewed month (yyyyMM). */
  cal?: { type: string | null; myStores: boolean; month?: string };
  /** Ask a Judge admin prompts: the ruling being edited, the log entry a new ruling comes from, the kind of an upload. */
  judge?: { rulingId?: number; logId?: number; kind?: string };
}

export function getUi(db: Db, userId: number): UiState {
  const r = db.prepare('SELECT json FROM ui_state WHERE user_id = ?').get(userId) as { json: string } | undefined;
  const base: UiState = { draft: DEFAULT_FILTERS, awaiting: null };
  return r ? { ...base, ...(JSON.parse(r.json) as Partial<UiState>) } : base;
}
export function setUi(db: Db, userId: number, patch: Partial<UiState>): UiState {
  const next = { ...getUi(db, userId), ...patch };
  db.prepare('INSERT INTO ui_state (user_id, json) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET json = excluded.json').run(userId, JSON.stringify(next));
  return getUi(db, userId);
}
