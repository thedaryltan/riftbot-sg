import { InlineKeyboard, InputFile } from 'grammy';
import { encodeCb } from '../callbacks.js';
import { answerCb, backHomeRow, clip, showScreen, truncateSafe, type BotContext, type Screen } from '../ui.js';
import type { Router } from '../router.js';
import { getUi, setUi } from '../../db/repos/uiState.js';
import * as judgeRepo from '../../db/repos/judge.js';
import { DOC_KINDS, KIND_LABELS, parseDocument, type DocKind } from '../../domain/rulesDoc.js';
import { askJudge, JUDGE_EMPTY, type JudgeDeps } from '../../ai/judge.js';
import { formatSgt } from '../../time.js';
import { renderHome } from './home.js';
import { GALLERY_TITLE, lastCardSync, lastGoodCardSync, syncCards, type FetchText } from '../../services/cards.js';
import { log } from '../../log.js';
import type { Ctx } from '../../services/events.js';

const MAX_TEXT = 4096;
const TYPING_EVERY_MS = 4_000;
const REVIEW_PAGE = 8;
const RULINGS_PAGE = 20;
const MAX_RULING = 2000;
export const MAX_DOC_BYTES = 5 * 1024 * 1024;
const DOC_EXT = /\.(txt|md|markdown)$/i;

export interface JudgeScreenDeps extends JudgeDeps {
  /** Downloads an uploaded Telegram file as text. Injected in tests. */
  fetchFile?: (c: BotContext, fileId: string) => Promise<string>;
  /** Fetches the card gallery page for 🃏 Sync cards. Injected in tests; defaults to the Riot client. */
  fetchCards?: FetchText;
}

const FB: Record<string, judgeRepo.Feedback> = { c: 'correct', w: 'wrong', u: 'unsure' };
export const FB_ICON: Record<judgeRepo.Feedback, string> = { correct: '✅', wrong: '❌', unsure: '🤷' };

const withBack = (kb: InlineKeyboard, back: string): InlineKeyboard => {
  for (const b of backHomeRow(back)) kb.text(b.text, b.callback_data);
  return kb.row();
};
const oneLine = (s: string, max: number) => truncateSafe(s.replace(/\s+/g, ' ').trim(), max);

// ---- user screens ----

export function renderJudgePrompt(): Screen {
  return {
    text: '⚖️ Ask a Judge\nType your rules question, e.g. "Can I play a spell during my opponent\'s showdown?"\n\nAnswers cite the rules. For anything that decides a match, confirm with a floor judge.',
    keyboard: new InlineKeyboard().text('🏠 Home', encodeCb('home')),
  };
}

export function answerKeyboard(logId?: number): InlineKeyboard {
  const kb = new InlineKeyboard();
  if (logId != null) {
    kb.text('✅ Correct', encodeCb('j', 'fb', logId, 'c'))
      .text('❌ Wrong', encodeCb('j', 'fb', logId, 'w'))
      .text('🤷 Unsure', encodeCb('j', 'fb', logId, 'u')).row();
  }
  return kb.text('⚖️ Ask another', encodeCb('j')).text('🏠 Home', encodeCb('home'));
}

// ---- admin screens ----

export function renderJudgeAdmin(ctx: Ctx): Screen {
  const size = judgeRepo.corpusSize(ctx.db);
  const rc = judgeRepo.reviewCounts(ctx.db);
  const kb = new InlineKeyboard()
    .text(`📝 Review (${rc.total})`, encodeCb('ja', 'rv')).text(`📚 Rulings (${size.rulings})`, encodeCb('ja', 'rl')).row()
    .text(`📄 Documents (${size.docs})`, encodeCb('ja', 'dl')).text('📤 Export log', encodeCb('ja', 'ex')).row()
    .text('🃏 Sync cards', encodeCb('ja', 'cs')).row();
  const gallery = judgeRepo.listDocs(ctx.db).find((d) => d.title === GALLERY_TITLE);
  const good = lastGoodCardSync(ctx);
  const last = lastCardSync(ctx);
  const cards = gallery
    ? `Cards: ${gallery.sections} cards and tokens from the official gallery, synced ${good ? formatSgt(good) : 'never'}`
    : 'Cards: not synced yet';
  const failed = last && !last.ok ? `\nLast card sync failed ${formatSgt(last.at)}: ${last.error}` : '';
  return {
    text: [
      '⚖️ Judge admin',
      `Documents: ${size.docs} (${size.sections} sections)`,
      `Rulings: ${size.rulings}`,
      cards + failed,
      `To review: ${rc.total} (❌ ${rc.wrong}, 🤷 ${rc.unsure})`,
    ].join('\n'),
    keyboard: withBack(kb, encodeCb('adm')),
  };
}

export function renderReviewList(entries: judgeRepo.LogEntry[]): Screen {
  const kb = new InlineKeyboard();
  for (const e of entries) {
    kb.text(truncateSafe(`${e.feedback ? FB_ICON[e.feedback] : '·'} #${e.id} ${oneLine(e.question, 40)}`, 60), encodeCb('ja', 'le', e.id)).row();
  }
  return {
    text: entries.length ? 'Answers to review, ❌ and 🤷 first:' : 'Nothing to review. 🎉',
    keyboard: withBack(kb, encodeCb('ja')),
  };
}

export function renderLogEntry(e: judgeRepo.LogEntry): Screen {
  const head = [
    `#${e.id} · ${formatSgt(e.askedAt)} · ${e.feedback ? `${FB_ICON[e.feedback]} ${e.feedback}` : 'no feedback'}${e.reviewedAt ? ' · reviewed' : ''}`,
    `Model: ${e.model}`,
    '',
    `Q: ${e.question}`,
  ].join('\n');
  const tail = [
    '',
    `Searches: ${e.searches.length ? e.searches.join('; ') : 'none'}`,
    `Sources: ${e.sources.length ? e.sources.join('; ') : 'none'}`,
  ].join('\n');
  const answer = `\n\nA: ${clip(e.answer, Math.max(200, MAX_TEXT - head.length - tail.length - 10))}`;
  const kb = new InlineKeyboard()
    .text('✓ Reviewed', encodeCb('ja', 'lr', e.id)).text('✍️ Add ruling', encodeCb('ja', 'rn', e.id)).row();
  return { text: clip(head + answer + tail, MAX_TEXT), keyboard: withBack(kb, encodeCb('ja', 'rv')) };
}

export function renderRulings(rulings: judgeRepo.Ruling[]): Screen {
  const kb = new InlineKeyboard().text('➕ Add ruling', encodeCb('ja', 'ra')).row();
  for (const r of rulings.slice(-RULINGS_PAGE)) kb.text(truncateSafe(`#${r.id} ${oneLine(r.text, 45)}`, 60), encodeCb('ja', 'ro', r.id)).row();
  const more = rulings.length > RULINGS_PAGE ? ` (showing the newest ${RULINGS_PAGE})` : '';
  return {
    text: rulings.length ? `📚 Rulings: ${rulings.length}${more}\nThe judge sees them all and puts them before the documents.` : '📚 No rulings yet.',
    keyboard: withBack(kb, encodeCb('ja')),
  };
}

export function renderRuling(r: judgeRepo.Ruling): Screen {
  const kb = new InlineKeyboard().text('✏️ Edit', encodeCb('ja', 're', r.id)).text('🗑 Delete', encodeCb('ja', 'rd', r.id)).row();
  const src = r.sourceLogId ? `, from question #${r.sourceLogId}` : '';
  return { text: clip(`Ruling ${r.id} (updated ${formatSgt(r.updatedAt)}${src})\n\n${r.text}`, MAX_TEXT), keyboard: withBack(kb, encodeCb('ja', 'rl')) };
}

export function renderDocs(docs: judgeRepo.JudgeDoc[]): Screen {
  const kb = new InlineKeyboard().text('➕ Add document', encodeCb('ja', 'dk')).row();
  for (const d of docs) kb.text(truncateSafe(`📄 ${d.title} (${d.sections})`, 60), encodeCb('ja', 'do', d.id)).row();
  return {
    text: docs.length ? `📄 Documents: ${docs.length}\nUploading a document with the same title replaces it.` : '📄 No documents yet. Add the core rules first.',
    keyboard: withBack(kb, encodeCb('ja')),
  };
}

export function renderDoc(d: judgeRepo.JudgeDoc): Screen {
  const kb = new InlineKeyboard().text('🗑 Delete', encodeCb('ja', 'dd', d.id)).row();
  return {
    text: `📄 ${d.title}\nKind: ${KIND_LABELS[d.kind]}\nSections: ${d.sections}\nCharacters: ${d.chars}\nAdded: ${formatSgt(d.addedAt)}`,
    keyboard: withBack(kb, encodeCb('ja', 'dl')),
  };
}

export function renderDocKinds(): Screen {
  const kb = new InlineKeyboard();
  DOC_KINDS.forEach((k, i) => { kb.text(KIND_LABELS[k], encodeCb('ja', 'dn', k)); if (i % 2) kb.row(); });
  return { text: 'What kind of document is it?', keyboard: withBack(kb.row(), encodeCb('ja', 'dl')) };
}

const confirm = (text: string, yes: string, no: string): Screen => ({
  text, keyboard: new InlineKeyboard().text('🗑 Yes, delete', yes).text('Cancel', no),
});

// ---- wiring ----

const defaultFetchFile = (ctx: Ctx) => async (c: BotContext, fileId: string): Promise<string> => {
  const f = await c.api.getFile(fileId);
  if (!f.file_path) throw new Error('no file_path');
  const res = await fetch(`https://api.telegram.org/file/bot${ctx.config.telegramToken}/${f.file_path}`);
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
  return res.text();
};

export function registerJudgeScreens(router: Router, ctx: Ctx, deps: JudgeScreenDeps = {}): {
  ask: (c: BotContext, question: string) => Promise<void>;
  handleDocument: (c: BotContext) => Promise<void>;
} {
  const isAdmin = (c: BotContext) => c.from?.id === ctx.config.adminTelegramId;
  const fetchFile = deps.fetchFile ?? defaultFetchFile(ctx);

  const ask = async (c: BotContext, question: string) => {
    const uid = c.from?.id;
    if (uid == null) return;
    const typing = () => c.replyWithChatAction('typing').catch(() => {});
    void typing();
    const timer = setInterval(typing, TYPING_EVERY_MS);
    let res;
    try {
      res = await askJudge(ctx, uid, question, deps);
    } finally {
      clearInterval(timer);
    }
    const text = res.status === 'ok' ? `⚖️ ${res.reply}` : res.reply;
    await c.reply(clip(text, MAX_TEXT), { reply_markup: answerKeyboard(res.logId) });
  };

  router.registerTextHandler('judge', ask);

  router.register('j', async (c, args) => {
    const uid = c.from?.id;
    if (uid == null) return;
    const [sub, id, v] = args;
    if (sub === undefined) {
      const size = judgeRepo.corpusSize(ctx.db);
      if (size.sections === 0 && size.rulings === 0) {
        setUi(ctx.db, uid, { awaiting: null });
        return showScreen(c, { text: JUDGE_EMPTY, keyboard: new InlineKeyboard().text('🏠 Home', encodeCb('home')) });
      }
      setUi(ctx.db, uid, { awaiting: 'judge' });
      return showScreen(c, renderJudgePrompt());
    }
    if (sub === 'fb' && id && v && FB[v]) {
      // Not router.stale: that would replace the answer with Home.
      if (!judgeRepo.setFeedback(ctx.db, Number(id), uid, FB[v], ctx.now())) return answerCb(c, 'No longer available');
      await answerCb(c, `${FB_ICON[FB[v]]} Thanks for the feedback`);
      await c.editMessageReplyMarkup({ reply_markup: answerKeyboard() }).catch(() => {});
      return;
    }
    return router.stale(c);
  });

  // ---- admin ----

  const reviewList = () => renderReviewList(judgeRepo.reviewQueue(ctx.db, REVIEW_PAGE));

  router.register('ja', async (c, args) => {
    if (!isAdmin(c)) return router.stale(c);
    const uid = c.from!.id;
    const [sub, arg] = args;
    const n = Number(arg);
    switch (sub) {
      case undefined: return showScreen(c, renderJudgeAdmin(ctx));
      case 'rv': return showScreen(c, reviewList());
      case 'le': {
        const e = judgeRepo.getLog(ctx.db, n);
        return e ? showScreen(c, renderLogEntry(e)) : router.stale(c);
      }
      case 'lr': {
        if (!judgeRepo.markReviewed(ctx.db, n, ctx.now())) return router.stale(c);
        await answerCb(c, 'Marked reviewed');
        return showScreen(c, reviewList());
      }
      case 'rn': {
        const e = judgeRepo.getLog(ctx.db, n);
        if (!e) return router.stale(c);
        setUi(ctx.db, uid, { awaiting: 'judgeRuling', judge: { logId: e.id } });
        return showScreen(c, {
          text: clip(`✍️ New ruling for #${e.id}\nQ: ${e.question}\n\nType the ruling. Write it so it stands alone, e.g. "Q: … A: …". Saving it marks #${e.id} reviewed.`, MAX_TEXT),
          keyboard: withBack(new InlineKeyboard(), encodeCb('ja', 'le', e.id)),
        });
      }
      case 'rl': return showScreen(c, renderRulings(judgeRepo.listRulings(ctx.db)));
      case 'ro': {
        const r = judgeRepo.getRuling(ctx.db, n);
        return r ? showScreen(c, renderRuling(r)) : router.stale(c);
      }
      case 'ra':
        setUi(ctx.db, uid, { awaiting: 'judgeRuling', judge: {} });
        return showScreen(c, { text: '✍️ Type the new ruling. Write it so it stands alone, e.g. "Q: … A: …".', keyboard: withBack(new InlineKeyboard(), encodeCb('ja', 'rl')) });
      case 're': {
        const r = judgeRepo.getRuling(ctx.db, n);
        if (!r) return router.stale(c);
        setUi(ctx.db, uid, { awaiting: 'judgeRuling', judge: { rulingId: r.id } });
        return showScreen(c, {
          text: clip(`✏️ Send the new text for ruling ${r.id}. Current text:\n\n${r.text}`, MAX_TEXT),
          keyboard: withBack(new InlineKeyboard(), encodeCb('ja', 'ro', r.id)),
        });
      }
      case 'rd': {
        const r = judgeRepo.getRuling(ctx.db, n);
        return r ? showScreen(c, confirm(clip(`Delete ruling ${r.id}?\n\n${r.text}`, MAX_TEXT), encodeCb('ja', 'rdok', r.id), encodeCb('ja', 'ro', r.id))) : router.stale(c);
      }
      case 'rdok': {
        if (!judgeRepo.deleteRuling(ctx.db, n)) return router.stale(c);
        await answerCb(c, 'Ruling deleted');
        return showScreen(c, renderRulings(judgeRepo.listRulings(ctx.db)));
      }
      case 'dl': return showScreen(c, renderDocs(judgeRepo.listDocs(ctx.db)));
      case 'do': {
        const d = judgeRepo.getDoc(ctx.db, n);
        return d ? showScreen(c, renderDoc(d)) : router.stale(c);
      }
      case 'dk': return showScreen(c, renderDocKinds());
      case 'dn': {
        if (!(DOC_KINDS as readonly string[]).includes(arg ?? '')) return router.stale(c);
        setUi(ctx.db, uid, { awaiting: 'judgeDoc', judge: { kind: arg } });
        return showScreen(c, {
          text: `Send the ${KIND_LABELS[arg as DocKind]} as a .txt or .md file (up to 5 MB). The caption becomes its title; without one, the file name is used.\n\nNumbered rules ("103.2 …") and Markdown headings become sections. For card text, start each card with a heading, or separate cards with a blank line and put the name on the first line.`,
          keyboard: withBack(new InlineKeyboard(), encodeCb('ja', 'dk')),
        });
      }
      case 'dd': {
        const d = judgeRepo.getDoc(ctx.db, n);
        return d ? showScreen(c, confirm(`Delete ${d.title} and its ${d.sections} sections?`, encodeCb('ja', 'ddok', d.id), encodeCb('ja', 'do', d.id))) : router.stale(c);
      }
      case 'ddok': {
        if (!judgeRepo.deleteDoc(ctx.db, n)) return router.stale(c);
        await answerCb(c, 'Document deleted');
        return showScreen(c, renderDocs(judgeRepo.listDocs(ctx.db)));
      }
      case 'cs': {
        await answerCb(c, 'Syncing cards…');
        const r = await syncCards(ctx, deps.fetchCards);
        await c.reply(r.ok
          ? `🃏 Synced ${(r.cards ?? 0) - (r.tokens ?? 0)} cards and ${r.tokens ?? 0} tokens from the official card gallery (${r.printings} printings, counting alternate arts, overnumbered and promo versions).`
          : `🃏 Card sync failed: ${r.error}. The judge keeps the cards from the last good sync.`);
        return showScreen(c, renderJudgeAdmin(ctx));
      }
      case 'ex': {
        const logs = judgeRepo.allLogs(ctx.db);
        await answerCb(c, logs.length ? 'Exporting…' : 'The log is empty');
        if (!logs.length) return;
        const name = `judge-log-${formatSgt(ctx.now(), 'yyyyMMdd-HHmm')}.json`;
        await c.replyWithDocument(new InputFile(Buffer.from(JSON.stringify(logs, null, 2)), name), {
          caption: `${logs.length} judge log entries`,
        });
        return;
      }
      default: return router.stale(c);
    }
  });

  router.registerTextHandler('judgeRuling', async (c, text) => {
    if (!isAdmin(c)) return router.stale(c);
    const uid = c.from!.id;
    const target = getUi(ctx.db, uid).judge ?? {};
    setUi(ctx.db, uid, { judge: undefined });
    const body = text.trim();
    if (!body) return router.stale(c);
    if (body.length > MAX_RULING) {
      setUi(ctx.db, uid, { awaiting: 'judgeRuling', judge: target });
      await c.reply(`That's ${body.length} characters; keep a ruling under ${MAX_RULING}. Send a shorter version.`);
      return;
    }
    const now = ctx.now();
    let id: number;
    if (target.rulingId != null) {
      if (!judgeRepo.updateRuling(ctx.db, target.rulingId, body, now)) return router.stale(c);
      id = target.rulingId;
    } else {
      id = judgeRepo.addRuling(ctx.db, body, now, target.logId ?? null);
      if (target.logId != null) judgeRepo.markReviewed(ctx.db, target.logId, now);
    }
    const screen = renderRuling(judgeRepo.getRuling(ctx.db, id)!);
    await showScreen(c, { ...screen, text: clip(`✅ Saved.\n\n${screen.text}`, MAX_TEXT) });
  });

  router.registerTextHandler('judgeDoc', async (c) => {
    if (!isAdmin(c)) return router.stale(c);
    const uid = c.from!.id;
    setUi(ctx.db, uid, { awaiting: 'judgeDoc' }); // keep waiting for the file
    await c.reply('Send the document as a file (.txt or .md), not as a message. Tap ⬅ Back to cancel.', {
      reply_markup: withBack(new InlineKeyboard(), encodeCb('ja', 'dk')),
    });
  });

  const handleDocument = async (c: BotContext) => {
    const uid = c.from?.id;
    const doc = c.message?.document;
    const ui = uid == null ? null : getUi(ctx.db, uid);
    if (!doc || uid == null || !isAdmin(c) || ui?.awaiting !== 'judgeDoc') return showScreen(c, renderHome());
    const kind = (DOC_KINDS as readonly string[]).includes(ui.judge?.kind ?? '') ? (ui.judge!.kind as DocKind) : 'rules';
    const fileName = doc.file_name ?? 'document.txt';
    if (!DOC_EXT.test(fileName)) {
      await c.reply('Only .txt and .md files are supported for now. Convert the PDF to text first, then send it again.');
      return;
    }
    if ((doc.file_size ?? 0) > MAX_DOC_BYTES) {
      await c.reply('That file is over 5 MB. Split it into parts and send them one at a time.');
      return;
    }
    let text: string;
    try {
      text = await fetchFile(c, doc.file_id);
    } catch (e) {
      log.warn({ err: (e as Error).message }, 'judge document download failed');
      await c.reply("Couldn't download that file from Telegram. Send it again.");
      return;
    }
    const sections = parseDocument(text, kind);
    if (!sections.length) {
      await c.reply('That file has no text I can use. Check it and send it again.');
      return;
    }
    const title = truncateSafe((c.message?.caption?.trim() || fileName.replace(DOC_EXT, '')).replace(/\s+/g, ' '), 100);
    const { id, replaced } = judgeRepo.putDoc(ctx.db, kind, title, text.length, sections, ctx.now());
    setUi(ctx.db, uid, { awaiting: null, judge: undefined });
    const numbered = sections.filter((s) => s.number).length;
    const screen = renderDoc(judgeRepo.getDoc(ctx.db, id)!);
    await showScreen(c, { ...screen, text: `✅ ${replaced ? 'Replaced' : 'Added'} ${title}: ${sections.length} sections (${numbered} numbered).\n\n${screen.text}` });
  };

  return { ask, handleDocument };
}
