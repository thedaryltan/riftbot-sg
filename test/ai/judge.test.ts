import { beforeEach, describe, expect, test, vi } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { makeCtx } from '../jobs/helpers.js';
import * as j from '../../src/db/repos/judge.js';
import { parseDocument } from '../../src/domain/rulesDoc.js';
import {
  askJudge, createJudgeState, judgeSystemPrompt, JUDGE_DOWN, JUDGE_EMPTY, JUDGE_REFUSAL, judgeLimitCopy,
  type JudgeState,
} from '../../src/ai/judge.js';
import type { RunnerParams } from '../../src/ai/assistant.js';
import type { Ctx } from '../../src/services/events.js';

vi.mock('../../src/log.js', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

type Msg = Anthropic.Beta.Messages.BetaMessage;
const RULES = [
  '100. Game Concepts',
  '101. Combat',
  '101.1. Combat happens when units meet at a battlefield.',
  '101.2. Showdowns let both players play spells.',
  '102. Glossary',
  'Might: a unit\'s strength.',
].join('\n');
const CARDS = 'Jinx, Loose Cannon\nUnit\n2 Might\n\nFlash Bang\nSpell\nDeal 2 to a unit.';
const ERRATA = '# Origins errata\n## Flash Bang\nNow reads: Deal 3 to a unit.';

function message(text: string, stop: Msg['stop_reason'] = 'end_turn'): Msg {
  return {
    id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: stop,
    content: text ? [{ type: 'text', text, citations: null }] : [],
  } as unknown as Msg;
}
function fakeRunner(final: Msg | Error, toolCalls: { name: string; input: unknown }[] = []) {
  const calls: RunnerParams[] = [];
  const results: string[] = [];
  const createRunner = vi.fn(async (params: RunnerParams) => {
    calls.push(params);
    for (const tc of toolCalls) {
      const t = params.tools.find((x: any) => x.name === tc.name) as any;
      results.push(await t.run(t.parse(tc.input)));
    }
    if (final instanceof Error) throw final;
    return final;
  });
  return { createRunner, calls, results };
}

const U = 7;
const ADMIN = 1;
let ctx: Ctx;
let state: JudgeState;

beforeEach(() => {
  ({ ctx } = makeCtx());
  ctx.config.anthropicApiKey = 'test-key';
  state = createJudgeState();
  j.putDoc(ctx.db, 'rules', 'Core Rules', RULES.length, parseDocument(RULES, 'rules'), ctx.now());
  j.putDoc(ctx.db, 'cards', 'Origins cards', CARDS.length, parseDocument(CARDS, 'cards'), ctx.now());
  j.putDoc(ctx.db, 'errata', 'Origins errata', ERRATA.length, parseDocument(ERRATA, 'errata'), ctx.now());
});

describe('askJudge', () => {
  test('request shape: judge model and effort, one user turn, the three tools, prompt with TOC, rulings and glossary', async () => {
    j.addRuling(ctx.db, 'Q: Can spells be played in a showdown? A: Yes, both players.', ctx.now());
    ctx.config.judgeModel = 'claude-haiku-5-5';
    const r = fakeRunner(message('Yes. [Core Rules 101.2]\nConfidence: high'));
    const res = await askJudge(ctx, U, '  Can I play spells in a showdown?  ', { createRunner: r.createRunner, state });
    expect(res).toMatchObject({ status: 'ok', reply: 'Yes. [Core Rules 101.2]\nConfidence: high' });
    const p = r.calls[0]!;
    expect(p).toMatchObject({ model: 'claude-haiku-5-5', output_config: { effort: 'medium' } });
    expect(p).not.toHaveProperty('fallbacks');
    expect(p.messages).toEqual([{ role: 'user', content: 'Can I play spells in a showdown?' }]);
    expect(p.tools.map((t: any) => t.name)).toEqual(['search_rules', 'open_section', 'lookup_card']);
    const system = String(p.system);
    expect(system).toContain('Core Rules (Core rules, 5 sections)');
    expect(system).toContain('  - 101 Combat');
    expect(system).not.toContain('101.1 Combat happens');
    expect(system).toContain('Origins cards (Card text, 2 cards: use lookup_card)');
    expect(system).toContain('[Ruling 1] Q: Can spells be played in a showdown? A: Yes, both players.');
    expect(system).toContain("Glossary:\n102. Glossary\nMight: a unit's strength.");
    expect(system).toContain('floor judge');
  });

  test('non-Haiku judge model gets server-side fallbacks', async () => {
    ctx.config.judgeModel = 'claude-opus-5-5';
    const r = fakeRunner(message('ok'));
    await askJudge(ctx, U, 'q', { createRunner: r.createRunner, state });
    expect(r.calls[0]).toMatchObject({ model: 'claude-opus-5-5', fallbacks: 'default' });
  });

  test('tools return labelled passages, rulings first; searches and sources are logged', async () => {
    j.addRuling(ctx.db, 'Flash Bang can target your own units.', ctx.now());
    const r = fakeRunner(message('Answer'), [
      { name: 'search_rules', input: { query: 'showdown spells' } },
      { name: 'open_section', input: { number: '101' } },
      { name: 'lookup_card', input: { name: 'Flash Bang' } },
      { name: 'search_rules', input: { query: 'zzzz' } },
      { name: 'open_section', input: { number: '999' } },
    ]);
    const res = await askJudge(ctx, U, 'q', { createRunner: r.createRunner, state });
    const [search, open, card, miss, missOpen] = r.results;
    expect(search).toContain('[Core Rules 101.2]');
    expect(open).toContain('[Core Rules 101]');
    expect(open).toContain('[Core Rules 101.1]');
    expect(card!.indexOf('[Ruling 1]')).toBeLessThan(card!.indexOf('[Card: Flash Bang]'));
    expect(card).toContain('Now reads: Deal 3');
    expect(miss).toContain('No matches');
    expect(missOpen).toContain('No section 999');

    const e = j.getLog(ctx.db, res.logId!)!;
    expect(e).toMatchObject({ userId: U, question: 'q', answer: 'Answer', status: 'ok', model: ctx.config.judgeModel });
    expect(e.searches).toEqual([
      'search_rules: showdown spells', 'open_section: 101', 'lookup_card: Flash Bang', 'search_rules: zzzz', 'open_section: 999',
    ]);
    expect(e.sources).toEqual(expect.arrayContaining(['Core Rules 101.2', 'Core Rules 101', 'Ruling 1', 'Card: Flash Bang', 'Origins errata "Flash Bang"']));
    expect(new Set(e.sources).size).toBe(e.sources.length);
  });

  test('lookup_card: errata come before the printed card text and are marked as replacing it', async () => {
    const r = fakeRunner(message('x'), [{ name: 'lookup_card', input: { name: 'flash bang' } }, { name: 'lookup_card', input: { name: 'Cannon Jinx' } }]);
    await askJudge(ctx, U, 'q', { createRunner: r.createRunner, state });
    const [card, bySubtitle] = r.results;
    expect(card!.indexOf('[Origins errata "Flash Bang"]')).toBeLessThan(card!.indexOf('[Card: Flash Bang]'));
    expect(card).toContain('replaces the printed text');
    expect(bySubtitle).toContain('[Card: Jinx, Loose Cannon]'); // name not a heading match → full-text fallback in cards
    expect(String(r.calls[0]!.system)).toContain('Errata replace it');
  });

  test('open_section rejects anything but a rule number', async () => {
    const r = fakeRunner(message('x'));
    await askJudge(ctx, U, 'q', { createRunner: r.createRunner, state });
    const t = r.calls[0]!.tools.find((x: any) => x.name === 'open_section') as any;
    expect(() => t.parse({ number: '10%' })).toThrow();
    expect(() => t.parse({ number: '101.1.a' })).not.toThrow();
  });

  test('daily limit: separate from the assistant, admin exempt', async () => {
    ctx.config.judgeDailyLimit = 2;
    const r = fakeRunner(message('ok'));
    const d = { createRunner: r.createRunner, state };
    await askJudge(ctx, U, 'a', d);
    await askJudge(ctx, U, 'b', d);
    expect(await askJudge(ctx, U, 'c', d)).toEqual({ status: 'limit', reply: judgeLimitCopy(2) });
    for (let i = 0; i < 3; i++) expect((await askJudge(ctx, ADMIN, 'x', d)).status).toBe('ok');
    expect(r.createRunner).toHaveBeenCalledTimes(5);
  });

  test('no corpus: says so without calling the model or using the limit', async () => {
    for (const d of j.listDocs(ctx.db)) j.deleteDoc(ctx.db, d.id);
    const r = fakeRunner(message('x'));
    expect(await askJudge(ctx, U, 'q', { createRunner: r.createRunner, state })).toEqual({ status: 'empty', reply: JUDGE_EMPTY });
    expect(r.createRunner).not.toHaveBeenCalled();
    // rulings alone are enough
    j.addRuling(ctx.db, 'r', ctx.now());
    expect((await askJudge(ctx, U, 'q', { createRunner: r.createRunner, state })).status).toBe('ok');
  });

  test('no API key → down, nothing logged', async () => {
    ctx.config.anthropicApiKey = undefined;
    expect(await askJudge(ctx, U, 'q', { state })).toEqual({ status: 'down', reply: JUDGE_DOWN });
    expect(j.allLogs(ctx.db)).toEqual([]);
  });

  test('API errors: down, logged, admin alerted after 3 in a row, then recovered', async () => {
    const sink = { admin: vi.fn(async () => {}), adminRecovered: vi.fn(async () => {}) };
    const err = new Anthropic.InternalServerError(500, undefined, 'boom', new Headers());
    const bad = fakeRunner(err);
    for (let i = 0; i < 3; i++) {
      expect(await askJudge(ctx, U, 'q', { createRunner: bad.createRunner, state, sink })).toEqual({ status: 'down', reply: JUDGE_DOWN });
    }
    expect(sink.admin).toHaveBeenCalledTimes(1);
    expect(sink.admin.mock.calls[0]![0]).toBe('anthropic-judge');
    expect(j.allLogs(ctx.db).map((e) => e.status)).toEqual(['down', 'down', 'down']);
    await askJudge(ctx, U, 'q', { createRunner: fakeRunner(message('ok')).createRunner, state, sink });
    expect(sink.adminRecovered).toHaveBeenCalledWith('anthropic-judge');
    expect(state.failStreak).toBe(0);
  });

  test('refusal → refusal copy, logged without feedback id', async () => {
    const res = await askJudge(ctx, U, 'q', { createRunner: fakeRunner(message('', 'refusal')).createRunner, state });
    expect(res).toEqual({ status: 'refusal', reply: JUDGE_REFUSAL });
    expect(j.allLogs(ctx.db)[0]).toMatchObject({ status: 'refusal' });
  });

  test('empty final text falls back to "ask a floor judge"', async () => {
    const res = await askJudge(ctx, U, 'q', { createRunner: fakeRunner(message('')).createRunner, state });
    expect(res.reply).toContain('floor judge');
  });

  test('prompt caps a huge table of contents', () => {
    const big = Array.from({ length: 500 }, (_, i) => `${100 + i}. Section ${'x'.repeat(100)}`).join('\n');
    j.putDoc(ctx.db, 'rules', 'Big', big.length, parseDocument(big, 'rules'), ctx.now());
    expect(judgeSystemPrompt(ctx).length).toBeLessThan(25_000);
  });
});
