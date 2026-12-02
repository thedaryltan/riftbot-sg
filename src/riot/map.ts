import type { EventDetail, Registrant, RiftEvent, Store } from '../domain/types.js';

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const int0 = (v: unknown): number => num(v) ?? 0;
/** Normalises any timestamp to a UTC ISO string; null for missing/unparseable. */
const ts = (v: unknown): string | null => {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

function counts(raw: unknown): { registered: number; waitlisted: number } {
  let registered = 0, waitlisted = 0;
  if (Array.isArray(raw)) {
    for (const c of raw) {
      if (c?.status === 'REGISTERED') registered += int0(c.count);
      else if (c?.status === 'WAITLISTED') waitlisted += int0(c.count);
    }
  }
  return { registered, waitlisted };
}

export function mapSearchNode(node: any, regionId: string): { event: RiftEvent; store: Store } {
  const t = node?.tournament ?? {};
  const org = node?.organizer ?? {};
  const cfg = t.config ?? {};
  const loc = t.tournamentLocation ?? null;
  const { registered, waitlisted } = counts(t.registrantCounts);
  const address = str(loc?.formattedAddress);
  const city = str(loc?.city);
  const lat = num(loc?.latitude);
  const lng = num(loc?.longitude);
  const storeId = String(org.id ?? '');
  const storeName = str(org.name) ?? '';
  const fee = t.entryFee ?? null;
  const startsAt = ts(t.startsAt);
  if (!t.id || !startsAt || !storeId) throw new Error('malformed search node: missing id, startsAt or organizer.id');
  return {
    event: {
      id: String(t.id), regionId, storeId, storeName, name: str(t.name) ?? '', startsAt,
      type: str(cfg.tournamentType) ?? 'UNKNOWN', format: str(cfg.format) ?? 'UNKNOWN', playerFormat: str(cfg.playerFormat) ?? 'UNKNOWN',
      capacity: int0(cfg.participantCapacity), waitlistCapacity: int0(cfg.waitlistCapacity), registered, waitlisted,
      feeMinor: num(fee?.minorUnits), currency: fee ? str(fee.currency) : null, pricing: str(t.pricing),
      address, city, lat, lng, country: null, regPolicy: null, detailFetchedAt: null,
    },
    store: { id: storeId, regionId, name: storeName, address, city, lat, lng },
  };
}

export function mapDetail(raw: any): EventDetail {
  const cfg = raw?.config ?? {};
  const { registered, waitlisted } = counts(raw?.registrantCounts);
  const registrants: Registrant[] = [];
  for (const r of Array.isArray(raw?.tournamentRegistrants) ? raw.tournamentRegistrants : []) {
    if (!r?.player?.id || (r.status !== 'REGISTERED' && r.status !== 'WAITLISTED')) continue;
    registrants.push({
      playerId: String(r.player.id),
      displayName: str(r.player.displayName) ?? '',
      tagLine: str(r.player.tagLine),
      status: r.status,
      waitlistPosition: num(r.waitlistPosition),
    });
  }
  return {
    eventId: String(raw?.id ?? ''),
    description: str(raw?.description),
    regPolicy: raw?.registrationPolicy === 'OPEN' ? 'OPEN' : 'CLOSED',
    countryCode: str(raw?.tournamentLocation?.countryCode),
    registrationStartAt: ts(raw?.registrationStartAt),
    registrationEndAt: ts(raw?.registrationEndAt),
    matchFormat: str(cfg.matchFormat),
    structure: str(cfg.structure),
    roundCount: num(cfg.roundCount),
    deckSubmissionPolicy: str(cfg.deckSubmissionPolicy),
    status: str(raw?.status),
    endsAt: ts(raw?.endsAt),
    registered, waitlisted,
    capacity: int0(cfg.participantCapacity), waitlistCapacity: int0(cfg.waitlistCapacity),
    registrants,
  };
}
