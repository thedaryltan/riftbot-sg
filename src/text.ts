/**
 * Text clipping for Telegram. Telegram's limits (4096-char messages, button text) count UTF-16 code units,
 * and a cut inside a surrogate pair leaves invalid text that Telegram rejects, so every clip goes through here.
 */

/** Cuts `s` to at most `maxUnits` UTF-16 code units without leaving half a surrogate pair. */
export function truncateSafe(s: string, maxUnits: number): string {
  if (s.length <= maxUnits) return s;
  let end = Math.max(0, maxUnits);
  const last = s.charCodeAt(end - 1);
  if (end > 0 && last >= 0xd800 && last <= 0xdbff) end--;
  return s.slice(0, end);
}

/** Truncates to `max` UTF-16 code units, ending with '…' when cut. Never splits a surrogate pair. */
export function clip(s: string, max: number): string {
  return s.length <= max ? s : `${truncateSafe(s, Math.max(0, max - 1))}…`;
}
