/**
 * Official card text from Riot's card gallery (playriftbound.com/en-us/card-gallery).
 *
 * The gallery page is a Next.js page with every printing embedded in its `__NEXT_DATA__` JSON (the
 * `riftboundCardGallery` blade). Riot's JSON list endpoint redirects to that page, so the page is the source.
 * The gallery shows PRINTED text: errata are not applied there, so the judge puts errata ahead of it.
 */

export const GALLERY_URL = 'https://playriftbound.com/en-us/card-gallery/';

export interface GalleryCard {
  name: string;
  subtitle: string | null;
  code: string; // OGN-056/298
  set: string; // Origins
  types: string[]; // Unit, Spell, Legend, Gear, Battlefield, Rune
  domains: string[];
  tags: string[];
  energy: number | null;
  might: number | null;
  power: number | null;
  mightBonus: string | null;
  text: string; // ability text, plain
  effect: string; // effect text (e.g. equipment), plain
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

/** Gallery icon tokens → the bracket style used in errata and rules text. */
export function iconText(s: string): string {
  return s.replace(/:rb_([a-z0-9_]+):/g, (_m, t: string) => {
    if (t === 'might') return 'Might';
    if (t === 'exhaust') return '[Exhaust]';
    const energy = /^energy_(\d+)$/.exec(t);
    if (energy) return `[${energy[1]}]`;
    const rune = /^rune_([a-z]+)$/.exec(t);
    if (rune) return rune[1] === 'rainbow' ? '[Any rune]' : `[${rune[1]![0]!.toUpperCase()}${rune[1]!.slice(1)} rune]`;
    return `[${t.replace(/_/g, ' ')}]`;
  });
}

/** Gallery rich text (p, br, ul/li) → plain text with icon tokens spelled out. */
export function htmlToText(html: string): string {
  const t = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<\/(p|ul|ol|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#?\w+);/g, (m, e: string) => ENTITIES[e] ?? (/^#\d+$/.test(e) ? String.fromCodePoint(Number(e.slice(1))) : m));
  return iconText(t).split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
}

const num = (v: any): number | null => {
  const n = Number(v?.value?.id ?? v?.value?.label);
  return v == null || !Number.isFinite(n) ? null : n;
};
const rich = (v: any): string => (typeof v?.richText?.body === 'string' ? htmlToText(v.richText.body) : '');

function mapCard(i: any): GalleryCard | null {
  if (typeof i?.name !== 'string' || !i.name.trim()) return null;
  return {
    name: i.name.trim(),
    subtitle: typeof i.subtitle === 'string' && i.subtitle.trim() ? i.subtitle.trim() : null,
    code: String(i.publicCode ?? i.id ?? ''),
    set: String(i.set?.value?.label ?? ''),
    types: (i.cardType?.type ?? []).map((t: any) => String(t?.label ?? '')).filter(Boolean),
    domains: (i.domain?.values ?? []).map((d: any) => String(d?.label ?? '')).filter(Boolean),
    tags: Array.isArray(i.tags?.tags) ? i.tags.tags.map(String) : [],
    energy: num(i.energy),
    might: num(i.might),
    power: num(i.power),
    mightBonus: i.mightBonus?.value?.label != null ? String(i.mightBonus.value.label) : null,
    text: rich(i.text),
    effect: rich(i.effect),
  };
}

/** Parses the gallery page. Throws when the page no longer has the shape we expect. */
export function parseGallery(html: string): GalleryCard[] {
  const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!m) throw new Error('card gallery: no __NEXT_DATA__');
  const data = JSON.parse(m[1]!);
  const blades: any[] = data?.props?.pageProps?.page?.blades ?? [];
  const gallery = blades.find((b) => b?.type === 'riftboundCardGallery');
  const items: unknown[] | undefined = gallery?.cards?.items;
  if (!Array.isArray(items)) throw new Error('card gallery: no cards in the page');
  return items.map(mapCard).filter((c): c is GalleryCard => c != null);
}

/** Token printings have codes like "UNL-T01" (Gold, Recruit, Bird…): not part of a set's numbered main cards. */
export const isTokenCode = (code: string) => /^[A-Z]+-T\d+/.test(code);

const fullName = (c: GalleryCard) => (c.subtitle ? `${c.name}, ${c.subtitle}` : c.name);
const stat = (label: string, v: number | string | null) => (v == null ? [] : [`${label} ${v}`]);

/**
 * One judge section per card: name plus subtitle, so "Jinx, Rebel" and "Jinx, Loose Cannon" stay apart while
 * alternate arts and reprints merge. The body lists the stats, the text, and every printing; each different
 * printed wording is listed once, with the printings that carry it.
 */
export function cardsToSections(cards: GalleryCard[]): { number: null; heading: string; body: string; depth: number; token: boolean }[] {
  const byName = new Map<string, GalleryCard[]>();
  for (const c of cards) {
    const k = fullName(c).toLowerCase();
    byName.set(k, [...(byName.get(k) ?? []), c]);
  }
  return [...byName.values()]
    .sort((a, b) => fullName(a[0]!).localeCompare(fullName(b[0]!)))
    .map((ps) => {
      const c = ps[0]!;
      const token = ps.every((p) => isTokenCode(p.code));
      const line = [
        [...(token ? ['Token'] : []), ...c.types, ...(c.domains.length ? [c.domains.join('/')] : [])].join(' · '),
        ...stat('Energy', c.energy), ...stat('Might', c.might), ...stat('Power', c.power), ...stat('Might bonus', c.mightBonus),
      ].filter(Boolean).join(' · ');
      const textOf = (p: GalleryCard) => [p.text, p.effect && `Effect: ${p.effect}`].filter(Boolean).join('\n');
      const base = textOf(c);
      const variants = new Map<string, string[]>();
      for (const p of ps.slice(1)) if (textOf(p) !== base) variants.set(textOf(p), [...(variants.get(textOf(p)) ?? []), p.code]);
      const body = [
        fullName(c),
        line,
        ...(c.tags.length ? [`Tags: ${c.tags.join(', ')}`] : []),
        base || '(no rules text)',
        ...[...variants].map(([text, codes]) => `Printed differently on ${codes.join(', ')}:\n${text || '(no rules text)'}`),
        `Printings: ${[...new Set(ps.map((p) => `${p.code} (${p.set})`))].join(', ')}`,
        'Printed text from the official card gallery. Errata replace it.',
      ].join('\n');
      return { number: null, heading: fullName(c), body, depth: 1, token };
    });
}
