import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { cardsToSections, htmlToText, iconText, parseGallery, type GalleryCard } from '../../src/riot/cardGallery.js';

const PAGE = readFileSync(new URL('../fixtures/card-gallery.html', import.meta.url), 'utf8');

describe('card gallery', () => {
  test('parses the cards embedded in the real page shape', () => {
    const cards = parseGallery(PAGE);
    expect(cards).toHaveLength(9);
    const adapt = cards.find((c) => c.name === 'Adaptatron')!;
    expect(adapt).toMatchObject({
      code: 'OGN-056/298', set: 'Origins', types: ['Unit'], energy: 4, might: 3, power: null, tags: ['Mech', 'Piltover'],
      text: "When I conquer, you may kill a gear. If you do, buff me. (If I don't have a buff, I get a +1 Might buff.)",
    });
    expect(cards.find((c) => c.name === 'Abandon')!.text.split('\n')).toHaveLength(3);
    expect(cards.find((c) => c.name === 'Baited Hook')!.text).toMatch(/^\[1\]\[Order rune\], \[Exhaust\]: Kill a friendly unit/);
    expect(cards.find((c) => c.mightBonus)!.mightBonus).toBe('+3');
    expect(cards.some((c) => c.subtitle)).toBe(true);
    expect(cards.some((c) => c.effect)).toBe(true);
  });

  test('tokens (codes like UNL-T01) are marked, and a token title that also has a main printing is not', () => {
    const tok: GalleryCard = {
      name: 'Gold', subtitle: null, code: 'UNL-T01', set: 'Unleashed', types: ['Gear'], domains: [], tags: [],
      energy: null, might: null, power: null, mightBonus: null, text: 'Spend me for [1].', effect: '',
    };
    const [gold, recruit] = cardsToSections([tok, { ...tok, name: 'Recruit', code: 'SFD-T03' }, { ...tok, name: 'Recruit', code: 'SFD-100/221' }]);
    expect(gold).toMatchObject({ heading: 'Gold', token: true });
    expect(gold!.body.split('\n')[1]).toBe('Token · Gear');
    expect(recruit).toMatchObject({ heading: 'Recruit', token: false });
  });

  test('rejects pages without the gallery', () => {
    expect(() => parseGallery('<html></html>')).toThrow(/__NEXT_DATA__/);
    expect(() => parseGallery('<script id="__NEXT_DATA__" type="application/json">{"props":{}}</script>')).toThrow(/no cards/);
  });

  test('rich text and icons to plain text', () => {
    expect(htmlToText('<p>Pay :rb_energy_2::rb_rune_rainbow:, :rb_exhaust:: Draw.<br />Then &amp; more.</p><ul><li>One</li><li>Two</li></ul>'))
      .toBe('Pay [2][Any rune], [Exhaust]: Draw.\nThen & more.\n• One\n• Two');
    expect(iconText(':rb_rune_fury: :rb_mystery_icon:')).toBe('[Fury rune] [mystery icon]');
  });

  test('one section per card (name + subtitle); reprints listed, each differing wording once', () => {
    const base: GalleryCard = {
      name: 'Jinx', subtitle: 'Loose Cannon', code: 'OGN-001/298', set: 'Origins', types: ['Legend'], domains: ['Fury', 'Chaos'],
      tags: ['Jinx'], energy: null, might: null, power: null, mightBonus: null, text: 'Old text.', effect: '',
    };
    const s = cardsToSections([
      base, { ...base, code: 'OGN-001a/298' }, { ...base, code: 'VEN-010/166', set: 'Vendetta', text: 'New text.' },
      { ...base, code: 'VEN-010a/166', set: 'Vendetta', text: 'New text.' }, { ...base, subtitle: 'Rebel', code: 'OGN-202/298', text: 'Rebel text.' },
      { ...base, name: 'Abandon', subtitle: null, types: ['Spell'], domains: ['Chaos'], energy: 2, tags: [], text: '' },
    ]);
    expect(s.map((x) => x.heading)).toEqual(['Abandon', 'Jinx, Loose Cannon', 'Jinx, Rebel']);
    expect(s[0]!.body).toContain('Spell · Chaos · Energy 2');
    expect(s[0]!.body).toContain('(no rules text)');
    const jinx = s[1]!.body;
    expect(jinx.split('\n').slice(0, 4)).toEqual(['Jinx, Loose Cannon', 'Legend · Fury/Chaos', 'Tags: Jinx', 'Old text.']);
    expect(jinx).toContain('Printed differently on VEN-010/166, VEN-010a/166:\nNew text.');
    expect(jinx.match(/Printed differently/g)).toHaveLength(1);
    expect(jinx).toContain('Printings: OGN-001/298 (Origins), OGN-001a/298 (Origins), VEN-010/166 (Vendetta), VEN-010a/166 (Vendetta)');
    expect(s[2]!.body).toContain('Rebel text.');
    expect(jinx).toContain('Errata replace it.');
  });
});
