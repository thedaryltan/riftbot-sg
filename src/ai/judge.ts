import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { betaZodTool } from '@anthropic-ai/sdk/helpers/beta/zod';
import { log } from '../log.js';
import { clip } from '../text.js';
import { sgtDayKey } from '../time.js';
import * as aiUsage from '../db/repos/aiUsage.js';
import * as judgeRepo from '../db/repos/judge.js';
import { DOC_KINDS, KIND_LABELS, type DocKind } from '../domain/rulesDoc.js';
import type { Ctx } from '../services/events.js';
import { effectiveLimit } from '../services/limits.js';
import type { AlertSink } from '../jobs/notifier.js';
import { defaultCreateRunner, type CreateRunner, type RunnerParams } from './assistant.js';

/**
 * Ask a Judge: answers Riftbound rules questions from the uploaded documents and the admin's rulings.
 * The model browses the material with tools (search_rules, open_section, lookup_card) instead of a single
 * retrieve-then-answer step. Keyword search (FTS5/BM25) sits behind `search_rules`, so a vector or hosted search
 * can replace it later without touching the rest. Every request is logged for the admin's review.
 */

export const JUDGE_DOWN = 'The judge is unavailable right now. Try again later, or ask a floor judge.';
export const JUDGE_REFUSAL = "I can't answer that one. Try rephrasing it as a rules question.";
export const JUDGE_EMPTY = 'The judge has no rules loaded yet. The admin needs to add the rules documents first.';
export const judgeLimitCopy = (n: number) => `You've used today's ${n} judge questions. Try again tomorrow, or ask a floor judge.`;

const MAX_ITERATIONS = 10;
const MAX_QUESTION = 1000;
const SEARCH_LIMIT = 8;
const SECTION_CHARS = 1500;
const OPEN_LIMIT = 12;
const OPEN_CHARS = 6000;
const TOC_PER_DOC = 60;
const PROMPT_TOC_CHARS = 8000;
const PROMPT_RULINGS_CHARS = 8000;
const GLOSSARY_CHARS = 4000;
const FAIL_ALERT_AFTER = 3;
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
type Effort = (typeof EFFORTS)[number];

/** Usage rows live in ai_usage under their own day key, so the judge has its own daily limit. */
export const judgeDayKey = (iso: string) => `judge:${sgtDayKey(iso)}`;

export interface JudgeState { failStreak: number }
export const createJudgeState = (): JudgeState => ({ failStreak: 0 });
const defaultState = createJudgeState();

export interface JudgeDeps {
  createRunner?: CreateRunner;
  sink?: Pick<AlertSink, 'admin' | 'adminRecovered'>;
  state?: JudgeState;
}

export interface JudgeResult {
  status: 'ok' | 'limit' | 'down' | 'refusal' | 'empty';
  reply: string;
  /** The judge_log row, for the feedback buttons. Absent when nothing reached the model. */
  logId?: number;
}

interface Trace { searches: string[]; sources: string[] }

const sectionLabel = (s: judgeRepo.Section) =>
  s.kind === 'cards' ? `Card: ${s.heading}` : `${s.docTitle} ${s.number ?? `"${s.heading}"`}`;
const rulingLabel = (r: judgeRepo.Ruling) => `Ruling ${r.id}`;

function note(t: Trace, label: string): void {
  if (!t.sources.includes(label)) t.sources.push(label);
}

const fmtSection = (s: judgeRepo.Section, max = SECTION_CHARS) =>
  `[${sectionLabel(s)}]${s.number ? '' : ` ${s.heading}`}\n${clip(s.body || s.heading, max)}`;

export function buildJudgeTools(ctx: Ctx, t: Trace) {
  return [
    betaZodTool({
      name: 'search_rules',
      description: 'Keyword search over the rules, tournament rules, FAQs, errata, patch notes, card text and admin rulings. ' +
        'Returns matching passages with their source labels. Use specific game terms; search again with other words if the first try misses.',
      inputSchema: z.object({
        query: z.string().min(1).max(300),
        kinds: z.array(z.enum(DOC_KINDS)).optional().describe('Limit to some document kinds. Omit to search everything.'),
      }),
      run: ({ query, kinds }) => {
        t.searches.push(`search_rules: ${query}${kinds?.length ? ` [${kinds.join(',')}]` : ''}`);
        const rulings = judgeRepo.searchRulings(ctx.db, query, 3);
        const secs = judgeRepo.searchSections(ctx.db, query, SEARCH_LIMIT, kinds as DocKind[] | undefined);
        if (!rulings.length && !secs.length) return 'No matches. Try other words, or open_section with a rule number from the table of contents.';
        const out: string[] = [];
        for (const r of rulings) { note(t, rulingLabel(r)); out.push(`[${rulingLabel(r)}] (admin ruling, takes priority)\n${r.text}`); }
        for (const s of secs) { note(t, sectionLabel(s)); out.push(fmtSection(s)); }
        return out.join('\n\n');
      },
    }),
    betaZodTool({
      name: 'open_section',
      description: 'Opens a rule section by number (e.g. "103", "103.2.a" or "103.2.b.1"), with its sub-sections.',
      inputSchema: z.object({ number: z.string().regex(/^\d+(\.(\d+|[a-z]{1,2}))*[a-z]?\.?$/, 'A rule number such as 103.2, 103.2.a or 103.2.b.1') }),
      run: ({ number }) => {
        t.searches.push(`open_section: ${number}`);
        const secs = judgeRepo.sectionsByNumber(ctx.db, number, OPEN_LIMIT);
        if (!secs.length) return `No section ${number}. Check the table of contents, or use search_rules.`;
        let out = '';
        for (const s of secs) {
          const part = `${fmtSection(s, OPEN_CHARS)}\n\n`;
          if (out.length + part.length > OPEN_CHARS && out) { out += '(more sub-sections; open them by number)'; break; }
          note(t, sectionLabel(s));
          out += part;
        }
        return out.trim();
      },
    }),
    betaZodTool({
      name: 'lookup_card',
      description: "A card's official text by name (type, cost, Might, tags, text, printings), with any errata, FAQ entries " +
        'and rulings that mention it. Errata come first and replace the printed text.',
      inputSchema: z.object({ name: z.string().min(1).max(100) }),
      run: ({ name }) => {
        t.searches.push(`lookup_card: ${name}`);
        const lc = name.toLowerCase();
        let cards = judgeRepo.cardsByName(ctx.db, name, 5);
        if (!cards.length) cards = judgeRepo.searchSections(ctx.db, name, 3, ['cards']);
        // Errata and FAQ entries about the card: by heading first ("Ava Achiever"), then by mention.
        const related = judgeRepo.searchSections(ctx.db, name, 8, ['errata', 'faq', 'patch'])
          .filter((s) => s.heading.toLowerCase().includes(lc) || s.body.toLowerCase().includes(lc))
          .sort((a, b) => Number(b.kind === 'errata') - Number(a.kind === 'errata'))
          .slice(0, 4);
        const rulings = judgeRepo.searchRulings(ctx.db, name, 5).filter((r) => r.text.toLowerCase().includes(lc));
        if (!cards.length && !related.length && !rulings.length) return `No card named "${name}" in the card text. Try search_rules.`;
        const out: string[] = [];
        for (const r of rulings) { note(t, rulingLabel(r)); out.push(`[${rulingLabel(r)}] (admin ruling, takes priority)\n${r.text}`); }
        for (const s of related) {
          note(t, sectionLabel(s));
          out.push(s.kind === 'errata' ? `${fmtSection(s)}\n(Errata: the newest NEW TEXT replaces the printed text below.)` : fmtSection(s));
        }
        for (const s of cards) { note(t, sectionLabel(s)); out.push(fmtSection(s)); }
        return out.join('\n\n');
      },
    }),
  ];
}

function capJoin(parts: string[], max: number, more: string): string {
  let out = '';
  for (const p of parts) {
    if (out.length + p.length + 1 > max) return `${out}${more}\n`;
    out += `${p}\n`;
  }
  return out;
}

export function judgeSystemPrompt(ctx: Ctx): string {
  const docs = judgeRepo.listDocs(ctx.db);
  const tocParts = docs.map((d) => {
    if (d.kind === 'cards') return `${d.title} (${KIND_LABELS[d.kind]}, ${d.sections} cards: use lookup_card)`;
    const toc = judgeRepo.tableOfContents(ctx.db, d.id, TOC_PER_DOC).map((s) => `  - ${s.heading}`);
    return [`${d.title} (${KIND_LABELS[d.kind]}, ${d.sections} sections)`, ...toc].join('\n');
  });
  const rulings = judgeRepo.listRulings(ctx.db).map((r) => `[${rulingLabel(r)}] ${r.text.replace(/\s+/g, ' ')}`);
  const glossary = judgeRepo.glossarySections(ctx.db).map((s) => s.body).join('\n');
  return [
    'You are the rules judge inside Riftbound SG, a Telegram bot for Riftbound TCG players in Singapore.',
    'Players ask rules questions in plain English. Answer from the material below and the tools, never from memory alone.',
    '',
    'How to answer:',
    '- Look things up first: search_rules, open_section for rule numbers, lookup_card for cards. Read the exact wording before you answer.',
    '- Admin rulings take priority over the documents when they apply.',
    '- Card text comes from the official card gallery and is the PRINTED text. Errata replace it: when a card has errata, use the newest errata wording and say so.',
    '- Start with the direct answer (yes / no / what happens), then a short explanation in plain English.',
    '- Cite every source you rely on in square brackets, exactly as the tools label it, e.g. [Core Rules 103.2], [Card: Jinx], [Ruling 4].',
    '- If the material does not settle the question, or sources conflict, say so plainly and suggest asking a floor judge. Do not guess.',
    '- End with one line: "Confidence: high", "Confidence: medium" or "Confidence: low".',
    '- Only answer Riftbound rules questions. For anything else, say you only answer rules questions.',
    '- Plain text only (no Markdown or HTML), under about 1200 characters.',
    '',
    'Documents and their tables of contents:',
    capJoin(tocParts, PROMPT_TOC_CHARS, '(table of contents cut; search for the rest)') || '(none)',
    'Admin rulings:',
    capJoin(rulings, PROMPT_RULINGS_CHARS, '(more rulings; search_rules finds them)') || '(none)',
    ...(glossary ? ['Glossary:', clip(glossary, GLOSSARY_CHARS)] : []),
  ].join('\n');
}

const isHaiku = (model: string) => /haiku/i.test(model);
function effortOf(s: string): Effort {
  if ((EFFORTS as readonly string[]).includes(s)) return s as Effort;
  log.warn({ effort: s }, 'unknown JUDGE_EFFORT; using medium');
  return 'medium';
}

function finalText(m: Anthropic.Beta.Messages.BetaMessage): string {
  return m.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n').trim();
}

/** One judge question. Never throws for API failures: they map to JUDGE_DOWN. */
export async function askJudge(ctx: Ctx, userId: number, question: string, deps: JudgeDeps = {}): Promise<JudgeResult> {
  const state = deps.state ?? defaultState;
  const apiKey = ctx.config.anthropicApiKey;
  if (!apiKey) return { status: 'down', reply: JUDGE_DOWN };
  const size = judgeRepo.corpusSize(ctx.db);
  if (size.sections === 0 && size.rulings === 0) return { status: 'empty', reply: JUDGE_EMPTY };

  const nowIso = ctx.now();
  const day = judgeDayKey(nowIso);
  const isAdmin = userId === ctx.config.adminTelegramId;
  const limit = isAdmin ? null : effectiveLimit(ctx, userId, 'judge');
  if (limit != null && aiUsage.get(ctx.db, userId, day) >= limit) {
    return { status: 'limit', reply: judgeLimitCopy(limit) };
  }
  aiUsage.incr(ctx.db, userId, day);

  const q = clip(question.trim(), MAX_QUESTION);
  const trace: Trace = { searches: [], sources: [] };
  const model = ctx.config.judgeModel;
  const params: RunnerParams = {
    model,
    max_tokens: 4096,
    max_iterations: MAX_ITERATIONS,
    output_config: { effort: effortOf(ctx.config.judgeEffort) },
    system: judgeSystemPrompt(ctx),
    messages: [{ role: 'user', content: q }],
    tools: buildJudgeTools(ctx, trace),
    ...(isHaiku(model) ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }),
  };
  const record = (status: JudgeResult['status'], answer: string) =>
    judgeRepo.addLog(ctx.db, { userId, askedAt: nowIso, question: q, answer, status, model, ...trace });

  let final: Anthropic.Beta.Messages.BetaMessage;
  try {
    final = await (deps.createRunner ?? defaultCreateRunner)(params, apiKey);
  } catch (e) {
    if (e instanceof Anthropic.APIError) {
      state.failStreak++;
      log.warn({ status: e.status, type: e.type, streak: state.failStreak }, 'Anthropic API error (judge)');
      if (state.failStreak >= FAIL_ALERT_AFTER && deps.sink) {
        await deps.sink.admin('anthropic-judge', `Ask a Judge: Anthropic API failing, ${state.failStreak} consecutive errors (last: ${e.constructor.name}${e.status ? ` ${e.status}` : ''})`)
          .catch((err) => log.error({ err }, 'admin alert failed'));
      }
    } else {
      log.error({ err: e }, 'judge failed');
    }
    record('down', `(error) ${e instanceof Error ? e.message : String(e)}`);
    return { status: 'down', reply: JUDGE_DOWN };
  }

  if (state.failStreak >= FAIL_ALERT_AFTER && deps.sink) {
    await deps.sink.adminRecovered('anthropic-judge').catch((err) => log.error({ err }, 'admin recovery alert failed'));
  }
  state.failStreak = 0;

  if (final.stop_reason === 'refusal') {
    record('refusal', '(refused)');
    return { status: 'refusal', reply: JUDGE_REFUSAL };
  }
  const answer = finalText(final) || "I couldn't find an answer in the rules. Please ask a floor judge.";
  const logId = record('ok', answer);
  return { status: 'ok', reply: answer, logId };
}
