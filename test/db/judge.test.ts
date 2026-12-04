import { beforeEach, describe, expect, test } from 'vitest';
import { openDb, type Db } from '../../src/db/db.js';
import * as j from '../../src/db/repos/judge.js';
import { addUser, removeUser } from '../../src/db/repos/users.js';
import { parseDocument } from '../../src/domain/rulesDoc.js';

const NOW = '2026-12-04T00:00:00.000Z';
const RULES = [
  '100. Game Concepts',
  '101. Combat',
  '101.1. Combat happens when units meet at a battlefield.',
  '101.1.a. The attacker assigns damage first.',
  '101.2. Showdowns let both players play spells.',
  '102. Glossary',
  'Might: a unit\'s strength.',
].join('\n');
const CARDS = 'Jinx, Loose Cannon\nUnit\n2 Might\n\nFlash Bang\nSpell\nDeal 2 to a unit.';

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
});

const putRules = () => j.putDoc(db, 'rules', 'Core Rules', RULES.length, parseDocument(RULES, 'rules'), NOW);

describe('judge repo', () => {
  test('documents: add, list, replace by title, delete (FTS follows)', () => {
    const a = putRules();
    expect(a.replaced).toBe(false);
    expect(j.listDocs(db)).toMatchObject([{ title: 'Core Rules', kind: 'rules', sections: 6 }]);
    expect(j.searchSections(db, 'showdown', 5).map((s) => s.number)).toEqual(['101.2']);

    const b = j.putDoc(db, 'rules', 'Core Rules', 10, parseDocument('100. Only rule\nNothing about that.', 'rules'), NOW);
    expect(b.replaced).toBe(true);
    expect(j.listDocs(db)).toHaveLength(1);
    expect(j.searchSections(db, 'showdown', 5)).toEqual([]);

    expect(j.deleteDoc(db, b.id)).toBe(true);
    expect(j.corpusSize(db)).toEqual({ docs: 0, sections: 0, rulings: 0 });
    expect(j.searchSections(db, 'only', 5)).toEqual([]);
  });

  test('search ranks heading matches, filters by kind, and ignores FTS syntax in the query', () => {
    putRules();
    j.putDoc(db, 'cards', 'Cards', CARDS.length, parseDocument(CARDS, 'cards'), NOW);
    expect(j.searchSections(db, 'combat', 5)[0]!.number).toBe('101');
    expect(j.searchSections(db, 'unit', 5, ['cards']).every((s) => s.kind === 'cards')).toBe(true);
    expect(() => j.searchSections(db, 'NEAR( "x* -) OR AND :', 5)).not.toThrow();
    expect(j.searchSections(db, '!!!', 5)).toEqual([]);
    expect(j.ftsQuery('Can I attack?')).toBe('"can" OR "attack"');
  });

  test('sections by number include sub-sections in order', () => {
    putRules();
    expect(j.sectionsByNumber(db, '101', 10).map((s) => s.number)).toEqual(['101', '101.1', '101.1.a', '101.2']);
    expect(j.sectionsByNumber(db, '101.1.', 10).map((s) => s.number)).toEqual(['101.1', '101.1.a']);
    expect(j.sectionsByNumber(db, '999', 10)).toEqual([]);
  });

  test('cards by name: exact, then prefix, then contains', () => {
    j.putDoc(db, 'cards', 'Cards', CARDS.length, parseDocument(CARDS + '\n\nJinx\nLegend', 'cards'), NOW);
    expect(j.cardsByName(db, 'jinx', 5).map((s) => s.heading)).toEqual(['Jinx', 'Jinx, Loose Cannon']);
    expect(j.cardsByName(db, 'bang', 5).map((s) => s.heading)).toEqual(['Flash Bang']);
    expect(j.cardsByName(db, '%', 5)).toEqual([]);
  });

  test('table of contents and glossary', () => {
    const { id } = putRules();
    expect(j.tableOfContents(db, id, 10).map((s) => s.number)).toEqual(['100', '101', '102']);
    expect(j.glossarySections(db).map((s) => s.body)).toEqual(["102. Glossary\nMight: a unit's strength."]);
  });

  test('rulings: add, search, edit (search follows), delete', () => {
    const id = j.addRuling(db, 'Q: Can Flash Bang target your own unit? A: Yes.', NOW);
    expect(j.searchRulings(db, 'flash bang own', 5).map((r) => r.id)).toEqual([id]);
    expect(j.updateRuling(db, id, 'Q: Does Jinx have Assault? A: No.', NOW)).toBe(true);
    expect(j.searchRulings(db, 'flash', 5)).toEqual([]);
    expect(j.searchRulings(db, 'jinx', 5)).toHaveLength(1);
    expect(j.deleteRuling(db, id)).toBe(true);
    expect(j.searchRulings(db, 'jinx', 5)).toEqual([]);
    expect(j.getRuling(db, id)).toBeNull();
  });

  test('log: feedback only by the asker, review queue order, reviewed and re-rated entries', () => {
    const base = { askedAt: NOW, answer: 'A', model: 'm', searches: ['search_rules: x'], sources: ['Core Rules 101'] };
    const ok = j.addLog(db, { ...base, userId: 5, question: 'q1', status: 'ok' });
    const wrong = j.addLog(db, { ...base, userId: 5, question: 'q2', status: 'ok' });
    const unsure = j.addLog(db, { ...base, userId: 6, question: 'q3', status: 'ok' });
    j.addLog(db, { ...base, userId: 5, question: 'q4', status: 'down' });

    expect(j.setFeedback(db, wrong, 6, 'wrong', NOW)).toBe(false); // not the asker
    expect(j.setFeedback(db, wrong, 5, 'wrong', NOW)).toBe(true);
    expect(j.setFeedback(db, unsure, 6, 'unsure', NOW)).toBe(true);
    expect(j.reviewQueue(db, 10).map((e) => e.id)).toEqual([wrong, unsure, ok]);
    expect(j.reviewCounts(db)).toEqual({ total: 3, wrong: 1, unsure: 1 });
    expect(j.getLog(db, wrong)).toMatchObject({ feedback: 'wrong', searches: ['search_rules: x'], sources: ['Core Rules 101'] });

    j.markReviewed(db, wrong, NOW);
    expect(j.reviewQueue(db, 10).map((e) => e.id)).toEqual([unsure, ok]);
    j.setFeedback(db, wrong, 5, 'unsure', NOW); // a new rating needs a new review
    expect(j.reviewQueue(db, 10).map((e) => e.id)).toEqual([unsure, wrong, ok]);
    expect(j.allLogs(db)).toHaveLength(4);
  });

  test('removing a user keeps their log entries, anonymised', () => {
    addUser(db, 5, 'Bob');
    const id = j.addLog(db, { userId: 5, askedAt: NOW, question: 'q', answer: 'a', status: 'ok', model: 'm', searches: [], sources: [] });
    removeUser(db, 5);
    expect(j.getLog(db, id)).toMatchObject({ userId: 0, question: 'q' });
  });
});
