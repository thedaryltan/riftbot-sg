import { DateTime } from 'luxon';

export const SGT = 'Asia/Singapore';

export function toSgt(iso: string): DateTime {
  return DateTime.fromISO(iso, { zone: 'utc' }).setZone(SGT);
}

export function sgtDayKey(iso: string): string {
  return toSgt(iso).toFormat('yyyy-MM-dd');
}

export function formatSgt(iso: string, fmt = 'ccc d LLL h:mma'): string {
  return toSgt(iso).setLocale('en').toFormat(fmt);
}
