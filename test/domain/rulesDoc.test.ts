import { describe, expect, test } from 'vitest';
import { MAX_SECTION, parseDocument } from '../../src/domain/rulesDoc.js';

describe('parseDocument', () => {
  test('numbered rule lines start sections with their number and depth', () => {
    const text = [
      'Riftbound Core Rules',
      'Version 1.2',
      '',
      '100. Game Concepts',
      '101. Players',
      '101.1. A game has two or more players.',
      'Each player has a deck.',
      '101.1.a. In 2v2, teammates share a turn.',
      'Pay 2 Energy: Draw a card.',
    ].join('\n');
    const s = parseDocument(text, 'rules');
    expect(s.map((x) => x.number)).toEqual([null, '100', '101', '101.1', '101.1.a']);
    expect(s[0]).toMatchObject({ heading: 'Introduction', body: 'Riftbound Core Rules\nVersion 1.2' });
    expect(s[3]).toMatchObject({ depth: 2, heading: '101.1 A game has two or more players.' });
    expect(s[3]!.body).toBe('101.1. A game has two or more players.\nEach player has a deck.');
    expect(s[4]).toMatchObject({ depth: 3 });
    expect(s[4]!.body).toContain('Pay 2 Energy'); // "2 Energy" is not a rule number
  });

  test('deep rule numbers (103.2.b.1, 359.3.e.14.c) get their own sections', () => {
    const text = ['103.2.b. Domain Identity.', '103.2.b.1. Cards must abide by it.', '359.3.e.14.c. A deep rule.', '701.1.a.1. Another.'].join('\n');
    const s = parseDocument(text, 'rules');
    expect(s.map((x) => [x.number, x.depth])).toEqual([['103.2.b', 3], ['103.2.b.1', 4], ['359.3.e.14.c', 5], ['701.1.a.1', 4]]);
    expect(parseDocument('## 103.2.b.1 Heading', 'rules')[0]!.number).toBe('103.2.b.1');
  });

  test('markdown headings start sections and keep a leading rule number', () => {
    const s = parseDocument('# Tournament Rules\nIntro text\n## 3.4 Slow play\nWarnings apply.\n### Glossary\nMight: power', 'tournament');
    expect(s.map((x) => [x.number, x.heading, x.depth])).toEqual([
      [null, 'Tournament Rules', 1], ['3.4', '3.4 Slow play', 2], [null, 'Glossary', 3],
    ]);
    expect(s[1]!.body).toBe('Warnings apply.');
  });

  test('label headings ([NEW TEXT], ▲) stay inside the card entry, as in the errata posts', () => {
    const md = '# Origins Card Errata\nIntro\n### Ava Achiever\n###### [NEW TEXT]\nNew wording.\n##### ▲\n###### [OLD TEXT]\nOld wording.\n### Baited Hook\n###### [NEW TEXT]\nX.';
    const s = parseDocument(md, 'errata');
    expect(s.map((x) => x.heading)).toEqual(['Origins Card Errata', 'Ava Achiever', 'Baited Hook']);
    expect(s[1]!.body).toBe('[NEW TEXT]\nNew wording.\n▲\n[OLD TEXT]\nOld wording.');
  });

  test('cards without headings split on blank lines, name on the first line', () => {
    const s = parseDocument('Jinx, Loose Cannon\nUnit · 3 Energy\n2 Might\n\n\nFlash Bang\nSpell\nDeal 2.', 'cards');
    expect(s.map((x) => x.heading)).toEqual(['Jinx, Loose Cannon', 'Flash Bang']);
    expect(s[0]!.body).toContain('2 Might');
    expect(s[0]!.number).toBeNull();
  });

  test('cards with headings use the headings, and never treat lines as rule numbers', () => {
    const s = parseDocument('## Jinx\n100 Might\n## Vi\nUnit', 'cards');
    expect(s.map((x) => x.heading)).toEqual(['Jinx', 'Vi']);
    expect(s[0]!.body).toBe('100 Might');
  });

  test('long sections are split into parts marked (cont.)', () => {
    const body = Array.from({ length: 300 }, (_, i) => `Line ${i} of a very long rule about combat.`).join('\n');
    const s = parseDocument(`500. Combat\n${body}`, 'rules');
    expect(s.length).toBeGreaterThan(1);
    expect(s[1]!.heading).toBe('500 Combat (cont.)');
    for (const x of s) expect(x.body.length).toBeLessThanOrEqual(MAX_SECTION);
    expect(s.map((x) => x.body).join('\n')).toContain('Line 299');
  });

  test('CRLF, BOM and empty input', () => {
    expect(parseDocument('﻿100. One\r\nbody\r\n', 'rules')).toEqual([{ number: '100', heading: '100 One', body: '100. One\nbody', depth: 1 }]);
    expect(parseDocument('\n\n  \n', 'rules')).toEqual([]);
  });
});
