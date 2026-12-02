import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { mapDetail, mapSearchNode } from '../../src/riot/map.js';

const load = (n: string) => JSON.parse(readFileSync(new URL(`../fixtures/${n}`, import.meta.url), 'utf8'));
const nodes: any[] = load('search-page.json').data.competeTournamentSearch.edges.map((e: any) => e.node);

describe('mapSearchNode', () => {
  test('maps counts, fee and location', () => {
    const node = nodes[0];
    const { event, store } = mapSearchNode(node, 'sg');
    const t = node.tournament;
    const reg = t.registrantCounts.find((c: any) => c.status === 'REGISTERED')?.count ?? 0;
    expect(event).toMatchObject({
      id: t.id, regionId: 'sg', storeId: node.organizer.id, storeName: node.organizer.name, name: t.name,
      startsAt: new Date(t.startsAt).toISOString(), type: t.config.tournamentType, format: t.config.format,
      playerFormat: t.config.playerFormat, capacity: t.config.participantCapacity,
      waitlistCapacity: t.config.waitlistCapacity, registered: reg, waitlisted: 0,
      feeMinor: t.entryFee.minorUnits, currency: t.entryFee.currency, pricing: t.pricing,
      address: t.tournamentLocation.formattedAddress, city: t.tournamentLocation.city,
      lat: t.tournamentLocation.latitude, lng: t.tournamentLocation.longitude,
      country: null, regPolicy: null, detailFetchedAt: null,
    });
    expect(store).toEqual({
      id: node.organizer.id, regionId: 'sg', name: node.organizer.name,
      address: t.tournamentLocation.formattedAddress, city: t.tournamentLocation.city,
      lat: t.tournamentLocation.latitude, lng: t.tournamentLocation.longitude,
    });
  });

  test('counts waitlisted separately and null fee maps to null', () => {
    const w = nodes.find((n) => n.tournament.registrantCounts.some((c: any) => c.status === 'WAITLISTED'))!;
    expect(w).toBeTruthy();
    const { event } = mapSearchNode(w, 'sg');
    expect(event.waitlisted).toBeGreaterThan(0);
    const nf = nodes.find((n) => n.tournament.entryFee == null)!;
    expect(nf).toBeTruthy();
    expect(mapSearchNode(nf, 'sg').event).toMatchObject({ feeMinor: null, currency: null });
  });

  test('tolerates nulls', () => {
    const nullishNode = {
      organizer: { id: 'o1', name: 'Shop' },
      tournament: {
        id: 't1', name: 'X', startsAt: '2026-12-05T10:00:00+08:00', pricing: null, entryFee: null,
        registrantCounts: [], tournamentLocation: null,
        config: { tournamentType: null, format: null, playerFormat: null, participantCapacity: 0, waitlistCapacity: null },
      },
    };
    const { event, store } = mapSearchNode(nullishNode, 'sg');
    expect(event).toMatchObject({
      feeMinor: null, currency: null, registered: 0, waitlisted: 0, address: null, city: null, lat: null, lng: null,
      capacity: 0, waitlistCapacity: 0,
    });
    expect(event.startsAt).toBe('2026-12-05T02:00:00.000Z');
    expect(store).toMatchObject({ id: 'o1', address: null, lat: null });
  });
});

describe('mapDetail', () => {
  test('keeps registrants with waitlist positions and only allowed fields', () => {
    const raw = load('detail-waitlist.json').data.competeTournaments[0];
    const d = mapDetail(raw);
    expect(d.eventId).toBe(raw.id);
    expect(d.regPolicy).toBe('OPEN');
    expect(d.countryCode).toBe('SG');
    expect(d.waitlisted).toBe(2);
    expect(d.registered).toBe(16);
    expect(d.capacity).toBe(16);
    expect(d.matchFormat).toBe('BO1');
    expect(d.roundCount).toBe(3);
    expect(d.endsAt).toBe('2026-12-03T11:30:00.000Z');
    expect(Object.keys(d.registrants[0]).sort()).toEqual(['displayName', 'playerId', 'status', 'tagLine', 'waitlistPosition']);
    const w = d.registrants.filter((r) => r.status === 'WAITLISTED');
    expect(w.length).toBe(2);
    expect(w.every((r) => typeof r.waitlistPosition === 'number')).toBe(true);
  });

  test('closed event', () => {
    const d = mapDetail(load('detail-closed.json').data.competeTournaments[0]);
    expect(d.regPolicy).toBe('CLOSED');
    expect(d.registrationStartAt).toBeNull();
  });
});
