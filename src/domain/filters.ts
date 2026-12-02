import { DateTime } from 'luxon';
import { SGT } from '../time.js';
import { inArea } from './area.js';
import type { Filters, RiftEvent, When } from './types.js';

export function resolveWhen(w: When, nowIso: string): { from: string; to: string } {
  if ('from' in w) return { from: w.from, to: w.to };
  const now = DateTime.fromISO(nowIso, { zone: 'utc' });
  const sgt = now.setZone(SGT);
  const iso = (d: DateTime) => d.toUTC().toISO()!;
  switch (w.preset) {
    case 'today':
      return { from: iso(now), to: iso(sgt.endOf('day')) };
    case 'weekend': {
      // Luxon weekday: Mon=1 … Sat=6, Sun=7. On Sat/Sun this is the current weekend, starting now.
      const sat = sgt.weekday >= 6 ? sgt.minus({ days: sgt.weekday - 6 }) : sgt.plus({ days: 6 - sgt.weekday });
      const start = sat.startOf('day');
      return { from: iso(sgt.weekday >= 6 ? now : start), to: iso(start.plus({ days: 1 }).endOf('day')) };
    }
    case '7d':
      return { from: iso(now), to: iso(now.plus({ days: 7 })) };
    case '14d':
      return { from: iso(now), to: iso(now.plus({ days: 14 })) };
    case 'all':
      return { from: iso(now), to: iso(now.plus({ days: 180 })) };
  }
}

export function matchesFilters(
  e: RiftEvent,
  f: Filters,
  nowIso: string,
  ctx: { playerEventIds?: Set<string> } = {},
): boolean {
  const { from, to } = resolveWhen(f.when, nowIso);
  const t = Date.parse(e.startsAt);
  if (t < Date.parse(from) || t > Date.parse(to)) return false;
  if (!inArea(e.country, f.area)) return false;
  if (f.types?.length && !f.types.includes(e.type)) return false;
  if (f.formats?.length && !f.formats.includes(e.format)) return false;
  if (f.playerFormats?.length && !f.playerFormats.includes(e.playerFormat)) return false;
  if (f.reg === 'open' && e.regPolicy === 'CLOSED') return false;
  if (f.reg === 'closed' && e.regPolicy !== 'CLOSED') return false;
  if (f.spots === 'has' && !(e.registered < e.capacity)) return false;
  if (f.spots === 'full' && !(e.capacity > 0 && e.registered >= e.capacity)) return false;
  if (f.waitlistOnly && !(e.waitlistCapacity > 0 || e.waitlisted > 0)) return false;
  if (f.maxRegistered != null && e.registered > f.maxRegistered) return false;
  if (f.minSpotsLeft != null && e.capacity - e.registered < f.minSpotsLeft) return false;
  const free = e.pricing === 'FREE' || e.feeMinor == null || e.feeMinor === 0;
  if (f.freeOnly && !free) return false;
  if (f.maxFeeMinor != null && !free && (e.feeMinor as number) > f.maxFeeMinor) return false;
  if (f.storeIds?.length && !f.storeIds.includes(e.storeId)) return false;
  if (f.text) {
    const q = f.text.toLowerCase();
    if (![e.name, e.storeName, e.address ?? ''].some((s) => s.toLowerCase().includes(q))) return false;
  }
  if (f.playerId && !ctx.playerEventIds?.has(e.id)) return false;
  return true;
}

export function isFull(e: Pick<RiftEvent, 'capacity' | 'registered'>): boolean {
  return e.capacity > 0 && e.registered >= e.capacity;
}

export function badges(e: RiftEvent): string {
  const parts = [e.regPolicy === 'CLOSED' ? '🔒 closed' : '🟢 open'];
  if (isFull(e)) parts.push('⛔ full');
  return parts.join(' · ');
}

const TITLE: Record<string, string> = {
  SUMMONER_SKIRMISH: 'Skirmish', NEXUS_NIGHT: 'Nexus Night', PRE_RIFT: 'Pre-Rift', NEXUS_CUP: 'Nexus Cup',
  CHALLENGE_SERIES: 'Challenge Series', LEARN_TO_PLAY: 'Learn to Play', OPEN_PLAY: 'Open Play',
};
const title = (s: string) => TITLE[s] ?? s.toLowerCase().split('_').map((w) => w[0]?.toUpperCase() + w.slice(1)).join(' ');

export function summarizeFilters(f: Filters, storeNames: Map<string, string>): string {
  const p: string[] = [];
  if (f.types?.length) p.push(f.types.map(title).join('/'));
  if (f.formats?.length) p.push(f.formats.map(title).join('/'));
  if (f.playerFormats?.length) p.push(f.playerFormats.join('/'));
  if (f.storeIds?.length) p.push(f.storeIds.map((id) => storeNames.get(id) ?? id).join(', '));
  if (f.reg !== 'any') p.push(f.reg);
  if (f.spots === 'has') p.push('has spots');
  if (f.spots === 'full') p.push('full');
  if (f.waitlistOnly) p.push('waitlist');
  if (f.maxRegistered != null) p.push(`≤${f.maxRegistered} registered`);
  if (f.minSpotsLeft != null) p.push(`≥${f.minSpotsLeft} spots left`);
  if (f.freeOnly) p.push('free');
  if (f.maxFeeMinor != null) p.push(`≤ ${(f.maxFeeMinor / 100).toFixed(2).replace(/\.00$/, '')} fee`);
  if (f.text) p.push(`"${f.text}"`);
  if (f.playerId) p.push('player');
  if (f.area === 'SG_MY') p.push('+ Johor');
  return p.join(' · ') || 'Any event';
}
