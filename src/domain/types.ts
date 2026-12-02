export type TournamentType = 'NEXUS_NIGHT'|'PRE_RIFT'|'SUMMONER_SKIRMISH'|'NEXUS_CUP'|'CHALLENGE_SERIES'|'LEARN_TO_PLAY'|'OPEN_PLAY'|string;
export type RegPolicy = 'OPEN'|'CLOSED'|null;            // null = detail not fetched yet
export type Country = 'SG'|'MY'|'ID'|'OTHER'|null;
export interface Store { id: string; regionId: string; name: string; address: string|null; city: string|null; lat: number|null; lng: number|null }
export interface RiftEvent {
  id: string; regionId: string; storeId: string; storeName: string; name: string;
  startsAt: string; type: TournamentType; format: string; playerFormat: string;
  capacity: number; waitlistCapacity: number; registered: number; waitlisted: number;
  feeMinor: number|null; currency: string|null; pricing: string|null;
  address: string|null; city: string|null; lat: number|null; lng: number|null;
  country: Country;                                          // from detail countryCode, else inferred (area.ts)
  regPolicy: RegPolicy; detailFetchedAt: string|null;
}
export interface Registrant { playerId: string; displayName: string; tagLine: string|null; status: 'REGISTERED'|'WAITLISTED'; waitlistPosition: number|null }
export interface EventDetail {
  eventId: string; description: string|null; regPolicy: 'OPEN'|'CLOSED'; countryCode: string|null;
  registrationStartAt: string|null; registrationEndAt: string|null; matchFormat: string|null; structure: string|null;
  roundCount: number|null; deckSubmissionPolicy: string|null; status: string|null; endsAt: string|null;
  registered: number; waitlisted: number; capacity: number; waitlistCapacity: number; registrants: Registrant[];
}
export type When = { preset: 'today'|'weekend'|'7d'|'14d'|'all' } | { from: string; to: string };
export interface Filters {
  types?: string[]; formats?: string[]; playerFormats?: string[]; when: When;
  reg: 'open'|'closed'|'any'; spots: 'has'|'full'|'any'; waitlistOnly?: boolean;
  maxRegistered?: number; minSpotsLeft?: number; maxFeeMinor?: number; freeOnly?: boolean;
  storeIds?: string[]; area: 'SG'|'SG_MY'; text?: string; playerId?: string;
}
export const DEFAULT_FILTERS: Filters = { when: { preset: '14d' }, reg: 'any', spots: 'any', area: 'SG' };
export type WatchKind = 'new_events'|'spot'|'reg_open';
export interface Watch { id: number; userId: number; kind: WatchKind; name: string|null; filters: Filters|null; eventId: string|null; paused: boolean; createdAt: string; lastFiredAt: string|null }
export type AlertKind = 'new_event'|'spot_open'|'reg_open'|'event_changed'|'event_missing'|'reminder_day'|'reminder_2h'|'register_followup';
export interface Alert { userId: number; kind: AlertKind; eventId: string; watchId: number|null; payload?: Record<string, unknown> }
export interface UserSettings { reminders: 'both'|'day'|'2h'|'none'; quiet: { enabled: boolean; start: string; end: string }; defaultArea: 'SG'|'SG_MY'; defaultFilters: Filters|null; alertsPaused: boolean }
