/**
 * Splits an uploaded rules document (.txt or .md) into sections for Ask a Judge.
 *
 * - Markdown headings (`#`..`######`) start a section, except label headings such as "[NEW TEXT]" or "▲", which
 *   stay inside the current section (errata posts use them under each card's heading); a leading rule number in the heading ("103.2 Playing cards")
 *   becomes the section number.
 * - In every kind except cards, a line that starts with a rule number also starts a section: "103.", "103.2",
 *   "103.2.a", "103.2.b.1", "1.4", at any depth. A bare one- or two-digit number ("2 Might") does not, so card text and lists stay in place.
 * - In a cards document without headings, each blank-line-separated block is one card, named by its first line.
 * - Sections longer than MAX_SECTION are split into parts marked "(cont.)".
 */

export const DOC_KINDS = ['rules', 'tournament', 'cards', 'faq', 'errata', 'patch'] as const;
export type DocKind = (typeof DOC_KINDS)[number];

export const KIND_LABELS: Record<DocKind, string> = {
  rules: 'Core rules', tournament: 'Tournament rules', cards: 'Card text', faq: 'FAQ / clarifications',
  errata: 'Errata', patch: 'Rules patch notes',
};

export interface ParsedSection { number: string | null; heading: string; body: string; depth: number }

export const MAX_SECTION = 4000;
const MAX_HEADING = 200;

const LABEL_HEADING = /^(\[[^\]]+\]|[^\p{L}\p{N}]+)$/u;
const MD_HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
// "103." / "103.2" / "103.2.a" / "103.2.b.1" / "359.3.e.14.c" / "1.4b" followed by text. A bare number needs three digits.
const RULE_LINE = /^(\d{3}|\d+(?:\.(?:\d+|[a-z]{1,2}))+[a-z]?)\.?\s+(\S.*)$/;
const NUM_PREFIX = /^(\d+(?:\.(?:\d+|[a-z]{1,2}))*[a-z]?)\.?\s+(\S.*)$/;

const depthOf = (num: string) => num.split('.').filter(Boolean).length;

function clipHeading(s: string): string {
  return s.length <= MAX_HEADING ? s : `${s.slice(0, MAX_HEADING - 1)}…`;
}

function splitLong(sec: ParsedSection): ParsedSection[] {
  if (sec.body.length <= MAX_SECTION) return [sec];
  const out: ParsedSection[] = [];
  let rest = sec.body;
  while (rest.length > 0) {
    let cut = rest.length <= MAX_SECTION ? rest.length : rest.lastIndexOf('\n', MAX_SECTION);
    if (cut <= MAX_SECTION / 2) cut = Math.min(rest.length, MAX_SECTION);
    out.push({ ...sec, heading: out.length ? `${sec.heading} (cont.)` : sec.heading, body: rest.slice(0, cut).trim() });
    rest = rest.slice(cut).trimStart();
  }
  return out;
}

export function parseDocument(text: string, kind: DocKind): ParsedSection[] {
  const lines = text.replace(/\r\n?/g, '\n').replace(/^﻿/, '').split('\n');
  const hasMdHeadings = lines.some((l) => MD_HEADING.test(l));
  if (kind === 'cards' && !hasMdHeadings) return parseCardBlocks(lines);

  const sections: ParsedSection[] = [];
  let cur: ParsedSection | null = null;
  const start = (number: string | null, heading: string, depth: number, firstLine: string) => {
    cur = { number, heading: clipHeading(heading), body: firstLine, depth };
    sections.push(cur);
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const md = MD_HEADING.exec(line.trim());
    if (md && cur && LABEL_HEADING.test(md[2]!)) {
      // "[NEW TEXT]", "[OLD TEXT]", "▲": labels inside the current entry (errata), not entries of their own.
      const c = cur as ParsedSection;
      c.body = c.body ? `${c.body}\n${md[2]}` : md[2]!;
      continue;
    }
    if (md) {
      const title = md[2]!;
      const n = NUM_PREFIX.exec(title);
      start(n ? n[1]! : null, title, md[1]!.length, '');
      continue;
    }
    const rule = kind === 'cards' ? null : RULE_LINE.exec(line.trim());
    if (rule) {
      start(rule[1]!, `${rule[1]} ${rule[2]}`, depthOf(rule[1]!), line.trim());
      continue;
    }
    if (!cur) {
      if (!line.trim()) continue;
      start(null, 'Introduction', 1, '');
    }
    const c = cur as unknown as ParsedSection;
    c.body = c.body ? `${c.body}\n${line}` : line;
  }
  return sections
    .map((s) => ({ ...s, body: s.body.replace(/\n{3,}/g, '\n\n').trim() }))
    .filter((s) => s.body || s.number || s.heading)
    .flatMap(splitLong);
}

function parseCardBlocks(lines: string[]): ParsedSection[] {
  const out: ParsedSection[] = [];
  let block: string[] = [];
  const flush = () => {
    const b = block.map((l) => l.trimEnd()).filter((l, i) => i > 0 || l.trim());
    block = [];
    if (!b.length) return;
    out.push({ number: null, heading: clipHeading(b[0]!.trim()), body: b.join('\n').trim(), depth: 1 });
  };
  for (const l of lines) {
    if (!l.trim()) flush();
    else block.push(l);
  }
  flush();
  return out.flatMap(splitLong);
}
