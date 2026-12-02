import type { RiftEvent } from './types.js';

export type ChangedField = 'startsAt' | 'address' | 'storeId';

export interface SweepDiff {
  added: RiftEvent[];
  changed: { before: RiftEvent; after: RiftEvent; fields: ChangedField[] }[];
  newlyMissing: string[];
  confirmedMissing: string[];
}

const FIELDS: ChangedField[] = ['startsAt', 'address', 'storeId'];

/**
 * Compare a sweep (`next`) with the stored events (`prev`).
 * Only future events are considered. `nowIso` is optional and defaults to the clock;
 * pass it for deterministic behaviour.
 * An incomplete sweep still yields added/changed, but never any missing ids.
 */
export function diffSweep(
  prev: Map<string, RiftEvent>,
  next: RiftEvent[],
  complete: boolean,
  prevMissing: Map<string, string>,
  nowIso: string = new Date().toISOString(),
): SweepDiff {
  const now = Date.parse(nowIso);
  const future = (e: RiftEvent) => Date.parse(e.startsAt) > now;
  const out: SweepDiff = { added: [], changed: [], newlyMissing: [], confirmedMissing: [] };
  const seen = new Set<string>();

  for (const after of next) {
    seen.add(after.id);
    if (!future(after)) continue;
    const before = prev.get(after.id);
    if (!before) {
      out.added.push(after);
      continue;
    }
    const fields = FIELDS.filter((k) => before[k] !== after[k]);
    if (fields.length) out.changed.push({ before, after, fields });
  }

  if (!complete) return out;

  for (const [id, before] of prev) {
    if (seen.has(id) || !future(before)) continue;
    if (prevMissing.has(id)) out.confirmedMissing.push(id);
    else out.newlyMissing.push(id);
  }
  // A previously missing event that is no longer in `prev` (e.g. already removed) cannot be confirmed here.
  return out;
}
