import type { Db } from '../db.js';
import type { DocKind, ParsedSection } from '../../domain/rulesDoc.js';

export interface JudgeDoc { id: number; kind: DocKind; title: string; addedAt: string; chars: number; sections: number }
export interface Section { id: number; docId: number; docTitle: string; kind: DocKind; ord: number; number: string | null; heading: string; body: string; depth: number }
export interface Ruling { id: number; text: string; createdAt: string; updatedAt: string; sourceLogId: number | null }
export type Feedback = 'correct' | 'wrong' | 'unsure';
export interface LogEntry {
  id: number; userId: number; askedAt: string; question: string; answer: string; status: string; model: string;
  searches: string[]; sources: string[]; feedback: Feedback | null; feedbackAt: string | null; reviewedAt: string | null;
}

// ---- documents ----

/** Adds a document, replacing any document with the same title. */
export function putDoc(db: Db, kind: DocKind, title: string, chars: number, sections: ParsedSection[], nowIso: string): { id: number; replaced: boolean } {
  return db.transaction(() => {
    const old = db.prepare('SELECT id FROM judge_docs WHERE title = ?').get(title) as { id: number } | undefined;
    if (old) deleteDoc(db, old.id);
    const id = Number(db.prepare('INSERT INTO judge_docs (kind, title, added_at, chars) VALUES (?, ?, ?, ?)').run(kind, title, nowIso, chars).lastInsertRowid);
    const ins = db.prepare('INSERT INTO judge_sections (doc_id, ord, number, heading, body, depth) VALUES (?, ?, ?, ?, ?, ?)');
    sections.forEach((s, i) => ins.run(id, i, s.number, s.heading, s.body, s.depth));
    return { id, replaced: !!old };
  })();
}

export function deleteDoc(db: Db, id: number): boolean {
  return db.transaction(() => {
    db.prepare('DELETE FROM judge_sections WHERE doc_id = ?').run(id); // explicit, so the FTS delete triggers run
    return db.prepare('DELETE FROM judge_docs WHERE id = ?').run(id).changes > 0;
  })();
}

const DOC_COLS = `d.id, d.kind, d.title, d.added_at addedAt, d.chars,
  (SELECT count(*) FROM judge_sections s WHERE s.doc_id = d.id) sections`;

export function listDocs(db: Db): JudgeDoc[] {
  return db.prepare(`SELECT ${DOC_COLS} FROM judge_docs d ORDER BY d.kind, d.title`).all() as JudgeDoc[];
}
export function getDoc(db: Db, id: number): JudgeDoc | null {
  return (db.prepare(`SELECT ${DOC_COLS} FROM judge_docs d WHERE d.id = ?`).get(id) as JudgeDoc | undefined) ?? null;
}

// ---- sections ----

const SEC_COLS = `s.id, s.doc_id docId, d.title docTitle, d.kind, s.ord, s.number, s.heading, s.body, s.depth`;
const SEC_FROM = 'judge_sections s JOIN judge_docs d ON d.id = s.doc_id';

/** Words of the query as an FTS5 OR-query of quoted terms (no FTS syntax from the user reaches MATCH). */
export function ftsQuery(q: string): string | null {
  const terms = [...new Set((q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((t) => t.length > 1 || /\d/.test(t)))];
  return terms.length ? terms.slice(0, 24).map((t) => `"${t}"`).join(' OR ') : null;
}

/** BM25 keyword search over sections; headings weigh double. Optionally limited to some document kinds. */
export function searchSections(db: Db, q: string, limit: number, kinds?: DocKind[]): Section[] {
  const m = ftsQuery(q);
  if (!m) return [];
  const kindSql = kinds?.length ? `AND d.kind IN (${kinds.map(() => '?').join(',')})` : '';
  return db.prepare(`SELECT ${SEC_COLS} FROM judge_sections_fts f JOIN judge_sections s ON s.id = f.rowid JOIN judge_docs d ON d.id = s.doc_id
    WHERE judge_sections_fts MATCH ? ${kindSql} ORDER BY bm25(judge_sections_fts, 2.0, 1.0) LIMIT ?`)
    .all(m, ...(kinds ?? []), limit) as Section[];
}

/** Sections numbered `number`, then their sub-sections ("103.2" → "103.2.a", "103.2.1"), in document order. */
export function sectionsByNumber(db: Db, number: string, limit: number): Section[] {
  const n = number.trim().replace(/\.$/, '');
  return db.prepare(`SELECT ${SEC_COLS} FROM ${SEC_FROM}
    WHERE s.number = ? OR s.number = ? OR s.number LIKE ? OR s.number GLOB ?
    ORDER BY s.doc_id, s.ord LIMIT ?`).all(n, `${n}.`, `${n}.%`, `${n}[a-z]`, limit) as Section[];
}

/** Sections whose heading matches the card name: exact first, then prefix, then contains. */
export function cardsByName(db: Db, name: string, limit: number): Section[] {
  const n = name.trim().toLowerCase();
  return db.prepare(`SELECT ${SEC_COLS} FROM ${SEC_FROM}
    WHERE d.kind = 'cards' AND lower(s.heading) LIKE ? ESCAPE '\\'
    ORDER BY (lower(s.heading) = ?) DESC, (lower(s.heading) LIKE ? ESCAPE '\\') DESC, s.ord LIMIT ?`)
    .all(`%${likeEsc(n)}%`, n, `${likeEsc(n)}%`, limit) as Section[];
}

const likeEsc = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Top-level sections of a document (depth 1, or depth 2 when there are no depth-1 sections), for the prompt. */
export function tableOfContents(db: Db, docId: number, limit: number): { number: string | null; heading: string }[] {
  const minDepth = (db.prepare('SELECT min(depth) d FROM judge_sections WHERE doc_id = ?').get(docId) as { d: number | null }).d ?? 1;
  return db.prepare(`SELECT number, heading FROM judge_sections WHERE doc_id = ? AND depth <= ? AND heading NOT LIKE '% (cont.)'
    ORDER BY ord LIMIT ?`).all(docId, minDepth, limit) as { number: string | null; heading: string }[];
}

export function glossarySections(db: Db): Section[] {
  return db.prepare(`SELECT ${SEC_COLS} FROM ${SEC_FROM} WHERE lower(s.heading) LIKE '%glossary%' ORDER BY s.doc_id, s.ord LIMIT 5`).all() as Section[];
}

export function corpusSize(db: Db): { docs: number; sections: number; rulings: number } {
  return db.prepare(`SELECT (SELECT count(*) FROM judge_docs) docs, (SELECT count(*) FROM judge_sections) sections,
    (SELECT count(*) FROM judge_rulings) rulings`).get() as { docs: number; sections: number; rulings: number };
}

// ---- rulings ----

const RUL_COLS = 'id, text, created_at createdAt, updated_at updatedAt, source_log_id sourceLogId';

export function addRuling(db: Db, text: string, nowIso: string, sourceLogId: number | null = null): number {
  return Number(db.prepare('INSERT INTO judge_rulings (text, created_at, updated_at, source_log_id) VALUES (?, ?, ?, ?)')
    .run(text, nowIso, nowIso, sourceLogId).lastInsertRowid);
}
export function updateRuling(db: Db, id: number, text: string, nowIso: string): boolean {
  return db.prepare('UPDATE judge_rulings SET text = ?, updated_at = ? WHERE id = ?').run(text, nowIso, id).changes > 0;
}
export function deleteRuling(db: Db, id: number): boolean {
  return db.prepare('DELETE FROM judge_rulings WHERE id = ?').run(id).changes > 0;
}
export function getRuling(db: Db, id: number): Ruling | null {
  return (db.prepare(`SELECT ${RUL_COLS} FROM judge_rulings WHERE id = ?`).get(id) as Ruling | undefined) ?? null;
}
export function listRulings(db: Db): Ruling[] {
  return db.prepare(`SELECT ${RUL_COLS} FROM judge_rulings ORDER BY id`).all() as Ruling[];
}
export function searchRulings(db: Db, q: string, limit: number): Ruling[] {
  const m = ftsQuery(q);
  if (!m) return [];
  return db.prepare(`SELECT r.id, r.text, r.created_at createdAt, r.updated_at updatedAt, r.source_log_id sourceLogId
    FROM judge_rulings_fts f JOIN judge_rulings r ON r.id = f.rowid WHERE judge_rulings_fts MATCH ?
    ORDER BY bm25(judge_rulings_fts) LIMIT ?`).all(m, limit) as Ruling[];
}

// ---- log ----

interface LogRow extends Omit<LogEntry, 'searches' | 'sources'> { searchesJson: string; sourcesJson: string }
const LOG_COLS = `id, user_id userId, asked_at askedAt, question, answer, status, model, searches_json searchesJson,
  sources_json sourcesJson, feedback, feedback_at feedbackAt, reviewed_at reviewedAt`;
const toEntry = ({ searchesJson, sourcesJson, ...r }: LogRow): LogEntry =>
  ({ ...r, searches: JSON.parse(searchesJson), sources: JSON.parse(sourcesJson) });

export function addLog(db: Db, e: Pick<LogEntry, 'userId' | 'askedAt' | 'question' | 'answer' | 'status' | 'model' | 'searches' | 'sources'>): number {
  return Number(db.prepare(`INSERT INTO judge_log (user_id, asked_at, question, answer, status, model, searches_json, sources_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(e.userId, e.askedAt, e.question, e.answer, e.status, e.model,
    JSON.stringify(e.searches), JSON.stringify(e.sources)).lastInsertRowid);
}
export function getLog(db: Db, id: number): LogEntry | null {
  const r = db.prepare(`SELECT ${LOG_COLS} FROM judge_log WHERE id = ?`).get(id) as LogRow | undefined;
  return r ? toEntry(r) : null;
}
/** Records the asker's feedback. Only the asker's own answered entries take feedback. */
export function setFeedback(db: Db, id: number, userId: number, fb: Feedback, nowIso: string): boolean {
  return db.prepare(`UPDATE judge_log SET feedback = ?, feedback_at = ?, reviewed_at = NULL
    WHERE id = ? AND user_id = ? AND status = 'ok'`).run(fb, nowIso, id, userId).changes > 0;
}
export function markReviewed(db: Db, id: number, nowIso: string): boolean {
  return db.prepare('UPDATE judge_log SET reviewed_at = ? WHERE id = ?').run(nowIso, id).changes > 0;
}
/** Unreviewed answered entries: ❌ first, then 🤷, then ✅ and unrated; newest first within each. */
export function reviewQueue(db: Db, limit: number): LogEntry[] {
  return (db.prepare(`SELECT ${LOG_COLS} FROM judge_log WHERE reviewed_at IS NULL AND status = 'ok'
    ORDER BY CASE feedback WHEN 'wrong' THEN 0 WHEN 'unsure' THEN 1 WHEN 'correct' THEN 2 ELSE 3 END, id DESC LIMIT ?`)
    .all(limit) as LogRow[]).map(toEntry);
}
export function reviewCounts(db: Db): { total: number; wrong: number; unsure: number } {
  return db.prepare(`SELECT count(*) total, coalesce(sum(feedback = 'wrong'), 0) wrong, coalesce(sum(feedback = 'unsure'), 0) unsure
    FROM judge_log WHERE reviewed_at IS NULL AND status = 'ok'`).get() as { total: number; wrong: number; unsure: number };
}
export function allLogs(db: Db): LogEntry[] {
  return (db.prepare(`SELECT ${LOG_COLS} FROM judge_log ORDER BY id`).all() as LogRow[]).map(toEntry);
}
