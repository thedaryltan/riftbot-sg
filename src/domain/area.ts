import type { Country, RiftEvent } from './types.js';

const BBOX = { latMin: 1.2, latMax: 1.48, lngMin: 103.6, lngMax: 104.05 };

export function classifyCountry(
  e: Pick<RiftEvent, 'address' | 'city' | 'lat' | 'lng'>,
  countryCode?: string | null,
): Country {
  if (countryCode === 'SG' || countryCode === 'MY' || countryCode === 'ID') return countryCode;
  const text = `${e.address ?? ''} ${e.city ?? ''}`;
  if (/singapore|singapura/i.test(text)) return 'SG';
  if (/malaysia|johor|iskandar|skudai|masai/i.test(text)) return 'MY';
  if (/indonesia|batam|kepulauan riau/i.test(text)) return 'ID';
  if (
    e.lat != null && e.lng != null &&
    e.lat >= BBOX.latMin && e.lat <= BBOX.latMax && e.lng >= BBOX.lngMin && e.lng <= BBOX.lngMax
  ) return 'SG';
  return null;
}

export function inArea(country: Country, area: 'SG' | 'SG_MY'): boolean {
  if (country === null || country === 'SG') return true;
  return country === 'MY' && area === 'SG_MY';
}
