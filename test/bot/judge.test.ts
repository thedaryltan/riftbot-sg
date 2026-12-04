import { describe, expect, test, vi } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { makeBot } from './helpers.js';
import { addUser } from '../../src/db/repos/users.js';
import { getUi } from '../../src/db/repos/uiState.js';
import * as j from '../../src/db/repos/judge.js';
import { parseDocument } from '../../src/domain/rulesDoc.js';
import { createJudgeState, JUDGE_EMPTY } from '../../src/ai/judge.js';
import { renderHome } from '../../src/bot/screens/home.js';
import { galleryPage } from '../services/galleryPage.js';
import { renderLogEntry, renderReviewList, renderRulings, renderDocs } from '../../src/bot/screens/judge.js';

vi.mock('../../src/log.js', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const ADMIN = 1;
const U = 5;
const RULES = '100. Game Concepts\n101. Showdowns\n101.1. Both players may play spells.';
const texts = (calls: any[]) => calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').map((c) => c.payload);
const last = (calls: any[]) => texts(calls).at(-1)!;
const buttons = (p: any): { text: string; callback_data: string }[] => (p.reply_markup?.inline_keyboard ?? []).flat();
const cbText = (calls: any[]) => calls.filter((c) => c.method === 'answerCallbackQuery').at(-1)?.payload.text;

function setup(opts: { answer?: string; fileText?: string; corpus?: boolean; galleryHtml?: string } = {}) {
  const runner = vi.fn(async () => ({
    id: 'm', type: 'message', role: 'assistant', model: 'x', stop_reason: 'end_turn',
    content: [{ type: 'text', text: opts.answer ?? 'Yes. [Core Rules 101.1]\nConfidence: high', citations: null }],
  }) as unknown as Anthropic.Beta.Messages.BetaMessage);
  const fetchFile = vi.fn(async () => opts.fileText ?? RULES);
  const fetchCards = vi.fn(async () => opts.galleryHtml ?? galleryPage(150));
  const t = makeBot({ judge: { createRunner: runner, state: createJudgeState(), fetchFile, fetchCards } });
  t.ctx.config.anthropicApiKey = 'k';
  addUser(t.ctx.db, U, 'Bob');
  if (opts.corpus !== false) j.putDoc(t.ctx.db, 'rules', 'Core Rules', RULES.length, parseDocument(RULES, 'rules'), t.ctx.now());
  const doc = (from: number, file_name: string, caption?: string, file_size = 100) => ({
    update_id: Math.floor(Math.random() * 1e9),
    message: {
      message_id: 9, date: 0, chat: { id: from, type: 'private' }, from: { id: from, is_bot: false, first_name: 'U' },
      document: { file_id: 'F1', file_unique_id: 'u', file_name, file_size }, ...(caption ? { caption } : {}),
    },
  });
  return { ...t, runner, fetchFile, fetchCards, doc };
}

describe('Ask a Judge: players', () => {
  test('Home has the Ask a Judge button and /help lists /judge', async () => {
    expect(buttons({ reply_markup: renderHome().keyboard }).map((b) => b.text)).toContain('⚖️ Ask a Judge');
    const t = setup();
    await t.send(t.msg(U, '/help'));
    expect(last(t.calls).text).toContain('/judge');
  });

  test('button → prompt → question → cited answer with feedback buttons, logged', async () => {
    const t = setup();
    await t.send(t.cb(U, 'j'));
    expect(last(t.calls).text).toContain('Type your rules question');
    expect(getUi(t.ctx.db, U).awaiting).toBe('judge');
    await t.send(t.msg(U, 'Can I play spells in a showdown?'));
    const p = last(t.calls);
    expect(p.text).toBe('⚖️ Yes. [Core Rules 101.1]\nConfidence: high');
    const logId = j.allLogs(t.ctx.db)[0]!.id;
    expect(buttons(p).map((b) => b.callback_data)).toEqual([
      `j:fb:${logId}:c`, `j:fb:${logId}:w`, `j:fb:${logId}:u`, 'j', 'home',
    ]);
    expect(t.calls.some((c) => c.method === 'sendChatAction')).toBe(true);
    expect(getUi(t.ctx.db, U).awaiting).toBeNull();
  });

  test('free text without the prompt still goes to the assistant, not the judge', async () => {
    const t = setup();
    await t.send(t.msg(U, 'what is on this weekend'));
    expect(t.runner).not.toHaveBeenCalled();
  });

  test('/judge <question> asks directly; /judge alone opens the prompt', async () => {
    const t = setup();
    await t.send(t.msg(U, '/judge does might stack?'));
    expect(t.runner).toHaveBeenCalledTimes(1);
    expect(j.allLogs(t.ctx.db)[0]!.question).toBe('does might stack?');
    await t.send(t.msg(U, '/judge'));
    expect(last(t.calls).text).toContain('Type your rules question');
  });

  test('feedback: recorded for the asker, buttons collapse, others and bad values are refused', async () => {
    const t = setup();
    await t.send(t.msg(U, '/judge q'));
    const id = j.allLogs(t.ctx.db)[0]!.id;
    await t.send(t.cb(6, `j:fb:${id}:w`)); // not allowlisted → invite-only
    addUser(t.ctx.db, 6, 'Eve');
    await t.send(t.cb(6, `j:fb:${id}:w`));
    expect(cbText(t.calls)).toBe('No longer available');
    expect(j.getLog(t.ctx.db, id)!.feedback).toBeNull();

    await t.send(t.cb(U, `j:fb:${id}:w`));
    expect(j.getLog(t.ctx.db, id)!.feedback).toBe('wrong');
    expect(cbText(t.calls)).toContain('Thanks');
    const markup = t.calls.filter((c) => c.method === 'editMessageReplyMarkup').at(-1)!.payload;
    expect(buttons(markup).map((b) => b.callback_data)).toEqual(['j', 'home']);

    await t.send(t.cb(U, `j:fb:${id}:x`));
    expect(j.getLog(t.ctx.db, id)!.feedback).toBe('wrong');
  });

  test('no corpus: the button explains instead of prompting', async () => {
    const t = setup({ corpus: false });
    await t.send(t.cb(U, 'j'));
    expect(last(t.calls).text).toBe(JUDGE_EMPTY);
    expect(getUi(t.ctx.db, U).awaiting).toBeNull();
  });

  test('daily limit message', async () => {
    const t = setup();
    t.ctx.config.judgeDailyLimit = 1;
    await t.send(t.msg(U, '/judge a'));
    await t.send(t.msg(U, '/judge b'));
    expect(last(t.calls).text).toContain("today's 1 judge questions");
    expect(t.runner).toHaveBeenCalledTimes(1);
  });

  test('another button tap abandons the prompt', async () => {
    const t = setup();
    await t.send(t.cb(U, 'j'));
    await t.send(t.cb(U, 'f'));
    expect(getUi(t.ctx.db, U).awaiting).toBeNull();
  });
});

describe('Ask a Judge: admin', () => {
  test('non-admin cannot open judge admin or upload', async () => {
    const t = setup();
    await t.send(t.cb(U, 'ja'));
    await t.send(t.cb(U, 'ja:dn:rules'));
    await t.send(t.doc(U, 'rules.txt'));
    expect(texts(t.calls).map((p) => p.text).join('|')).not.toContain('Judge admin');
    expect(t.fetchFile).not.toHaveBeenCalled();
  });

  test('admin menu shows counts and is reachable from /admin', async () => {
    const t = setup();
    await t.send(t.msg(ADMIN, '/admin'));
    expect(buttons(last(t.calls)).map((b) => b.callback_data)).toContain('ja');
    await t.send(t.cb(ADMIN, 'ja'));
    expect(last(t.calls).text).toContain('Documents: 1 (3 sections)');
    expect(last(t.calls).text).toContain('To review: 0');
  });

  test('upload a document: kind → file with caption → parsed and listed; same title replaces', async () => {
    const t = setup({ fileText: '# Tournament Rules\n## 3.1 Slow play\nWarn first.' });
    await t.send(t.cb(ADMIN, 'ja:dk'));
    await t.send(t.cb(ADMIN, 'ja:dn:tournament'));
    expect(getUi(t.ctx.db, ADMIN).awaiting).toBe('judgeDoc');
    await t.send(t.doc(ADMIN, 'tr.md', 'Tournament Rules'));
    expect(t.fetchFile).toHaveBeenCalledTimes(1);
    expect(last(t.calls).text).toContain('Added Tournament Rules: 2 sections (1 numbered)');
    expect(j.listDocs(t.ctx.db).find((d) => d.title === 'Tournament Rules')).toMatchObject({ kind: 'tournament', sections: 2 });
    expect(getUi(t.ctx.db, ADMIN).awaiting).toBeNull();

    await t.send(t.cb(ADMIN, 'ja:dn:tournament'));
    await t.send(t.doc(ADMIN, 'Tournament Rules.txt'));
    expect(last(t.calls).text).toContain('Replaced Tournament Rules');
    expect(j.listDocs(t.ctx.db)).toHaveLength(2);
  });

  test('upload guards: wrong type, too big, text instead of a file, no prompt', async () => {
    const t = setup();
    await t.send(t.cb(ADMIN, 'ja:dn:rules'));
    await t.send(t.doc(ADMIN, 'rules.pdf'));
    expect(last(t.calls).text).toContain('Only .txt and .md');
    await t.send(t.doc(ADMIN, 'rules.txt', undefined, 6 * 1024 * 1024));
    expect(last(t.calls).text).toContain('over 5 MB');
    await t.send(t.msg(ADMIN, 'here are the rules'));
    expect(last(t.calls).text).toContain('as a file');
    expect(getUi(t.ctx.db, ADMIN).awaiting).toBe('judgeDoc');
    expect(t.fetchFile).not.toHaveBeenCalled();

    await t.send(t.cb(ADMIN, 'ja'));
    await t.send(t.doc(ADMIN, 'rules.txt')); // not awaiting any more → Home
    expect(last(t.calls).text).toContain('What would you like to do?');
    expect(t.fetchFile).not.toHaveBeenCalled();
  });

  test('delete a document with confirm', async () => {
    const t = setup();
    const id = j.listDocs(t.ctx.db)[0]!.id;
    await t.send(t.cb(ADMIN, 'ja:dl'));
    expect(buttons(last(t.calls)).map((b) => b.callback_data)).toContain(`ja:do:${id}`);
    await t.send(t.cb(ADMIN, `ja:do:${id}`));
    await t.send(t.cb(ADMIN, `ja:dd:${id}`));
    expect(j.listDocs(t.ctx.db)).toHaveLength(1);
    await t.send(t.cb(ADMIN, `ja:ddok:${id}`));
    expect(j.listDocs(t.ctx.db)).toHaveLength(0);
    await t.send(t.cb(ADMIN, `ja:ddok:${id}`));
    expect(cbText(t.calls)).toBe('No longer available');
  });

  test('rulings: add, edit, delete', async () => {
    const t = setup();
    await t.send(t.cb(ADMIN, 'ja:rl'));
    await t.send(t.cb(ADMIN, 'ja:ra'));
    await t.send(t.msg(ADMIN, 'Q: Does Might stack? A: Yes.'));
    expect(last(t.calls).text).toContain('✅ Saved.');
    const [r] = j.listRulings(t.ctx.db);
    expect(r).toMatchObject({ text: 'Q: Does Might stack? A: Yes.', sourceLogId: null });

    await t.send(t.cb(ADMIN, `ja:re:${r!.id}`));
    expect(last(t.calls).text).toContain('Current text');
    await t.send(t.msg(ADMIN, 'Q: Does Might stack? A: No.'));
    expect(j.getRuling(t.ctx.db, r!.id)!.text).toBe('Q: Does Might stack? A: No.');

    await t.send(t.cb(ADMIN, `ja:rd:${r!.id}`));
    expect(last(t.calls).text).toContain('Delete ruling');
    await t.send(t.cb(ADMIN, `ja:rdok:${r!.id}`));
    expect(j.listRulings(t.ctx.db)).toEqual([]);
  });

  test('over-long ruling is refused and the prompt stays open', async () => {
    const t = setup();
    await t.send(t.cb(ADMIN, 'ja:ra'));
    await t.send(t.msg(ADMIN, 'x'.repeat(2500)));
    expect(last(t.calls).text).toContain('keep a ruling under 2000');
    expect(getUi(t.ctx.db, ADMIN).awaiting).toBe('judgeRuling');
    await t.send(t.msg(ADMIN, 'short'));
    expect(j.listRulings(t.ctx.db).map((r) => r.text)).toEqual(['short']);
  });

  test('review: ❌ first, open an entry, add a ruling from it (marks reviewed), mark another reviewed', async () => {
    const t = setup();
    await t.send(t.msg(U, '/judge first'));
    await t.send(t.msg(U, '/judge second'));
    const [a, b] = j.allLogs(t.ctx.db);
    await t.send(t.cb(U, `j:fb:${b!.id}:w`));

    await t.send(t.cb(ADMIN, 'ja:rv'));
    const list = buttons(last(t.calls));
    expect(list[0]!.text).toContain(`❌ #${b!.id} second`);
    expect(list[1]!.text).toContain(`#${a!.id} first`);

    await t.send(t.cb(ADMIN, `ja:le:${b!.id}`));
    const entry = last(t.calls).text;
    expect(entry).toContain('Q: second');
    expect(entry).toContain('❌ wrong');
    expect(entry).toContain('Sources: none');

    await t.send(t.cb(ADMIN, `ja:rn:${b!.id}`));
    await t.send(t.msg(ADMIN, 'Q: second? A: The real answer.'));
    expect(j.listRulings(t.ctx.db)[0]).toMatchObject({ sourceLogId: b!.id });
    expect(j.getLog(t.ctx.db, b!.id)!.reviewedAt).not.toBeNull();

    await t.send(t.cb(ADMIN, `ja:lr:${a!.id}`));
    expect(last(t.calls).text).toContain('Nothing to review');
  });

  test('🃏 Sync cards: syncs the gallery, reports the count, and the menu shows it; a failure keeps the old cards', async () => {
    const t = setup();
    await t.send(t.cb(ADMIN, 'ja'));
    expect(last(t.calls).text).toContain('Cards: not synced yet');
    await t.send(t.cb(ADMIN, 'ja:cs'));
    expect(t.fetchCards).toHaveBeenCalledTimes(1);
    expect(texts(t.calls).some((p) => p.text.startsWith('🃏 Synced 150 cards and 0 tokens from the official card gallery (300 printings'))).toBe(true);
    expect(last(t.calls).text).toContain('Cards: 150 cards and tokens from the official gallery, synced');

    t.fetchCards.mockImplementationOnce(async () => '<html></html>');
    await t.send(t.cb(ADMIN, 'ja:cs'));
    expect(texts(t.calls).some((p) => /Card sync failed: card gallery: no __NEXT_DATA__/.test(p.text))).toBe(true);
    expect(last(t.calls).text).toContain('Last card sync failed');
    expect(last(t.calls).text).toContain('Cards: 150');

    await t.send(t.cb(U, 'ja:cs')); // players can't
    expect(t.fetchCards).toHaveBeenCalledTimes(2);
  });

  test('export sends the log as a JSON document', async () => {
    const t = setup();
    await t.send(t.cb(ADMIN, 'ja:ex'));
    expect(cbText(t.calls)).toBe('The log is empty');
    await t.send(t.msg(U, '/judge q'));
    await t.send(t.cb(ADMIN, 'ja:ex'));
    const sent = t.calls.find((c) => c.method === 'sendDocument');
    expect(sent).toBeTruthy();
    expect(sent!.payload.caption).toBe('1 judge log entries');
  });

  test('stale or malformed admin callbacks', async () => {
    const t = setup();
    for (const d of ['ja:le:999', 'ja:ro:999', 'ja:re:999', 'ja:do:999', 'ja:dn:bogus', 'ja:zz']) {
      await t.send(t.cb(ADMIN, d));
      expect(cbText(t.calls)).toBe('No longer available');
    }
  });

  test('screens keep callback data within 64 bytes and button text clipped', () => {
    const big = 2 ** 31;
    const e: j.LogEntry = {
      id: big, userId: 1, askedAt: '2026-12-04T00:00:00.000Z', question: '🎉'.repeat(100), answer: 'a'.repeat(5000),
      status: 'ok', model: 'm', searches: [], sources: [], feedback: 'unsure', feedbackAt: null, reviewedAt: null,
    };
    const screens = [
      renderReviewList([e]), renderLogEntry(e),
      renderRulings([{ id: big, text: '🎉'.repeat(100), createdAt: e.askedAt, updatedAt: e.askedAt, sourceLogId: null }]),
      renderDocs([{ id: big, kind: 'rules', title: '🎉'.repeat(100), addedAt: e.askedAt, chars: 1, sections: 1 }]),
    ];
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    for (const s of screens) {
      expect(s.text.length).toBeLessThanOrEqual(4096);
      for (const b of buttons({ reply_markup: s.keyboard })) {
        expect(Buffer.byteLength(b.callback_data)).toBeLessThanOrEqual(64);
        expect(b.text).not.toMatch(lone);
      }
    }
  });
});
