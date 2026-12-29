/**
 * Spike 1050 PROTOTYPE of guest provenance. Not product code. It runs beside the REAL Hub doc store and materializer:
 *
 *  1. ranges    : the Yjs struct ID ranges first received from a guest (exact, per character);
 *  2. carry     : guest text that one update deletes and re-inserts (split, merge, retype-by-diff) keeps the mark;
 *  3. ledger    : hashed fingerprints of guest runs (and of guest stroke data) catch copies made later or elsewhere.
 *
 * A passage is flagged when any of the three hits. `withPolicyExcluded` then removes flagged `doc_blocks` rows inside a
 * transaction, calls the REAL readers that feed providers and the embedder, and rolls back (standing in for a SQL predicate).
 */
import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import { contentFragment } from '@dude-devtools/savesphere-doc';
import { canvasPassages } from '@dude-devtools/savesphere-canvas';
import { annotationPassageBlockId, annotationPassages } from '@dude-devtools/savesphere-pdf/annotations';
import { canvasDocId, noteBodyDocId } from '@dude-devtools/savesphere';
import { transaction } from '@dude-devtools/sqlite-store';
import { docFixture, type DocFixture } from '../../../../../apps/hub/src/savesphere/docs/doc-test-helpers.js';
import type { DocRef } from '../../../../../apps/hub/src/savesphere/docs/doc-store.js';
import { embeddablePassagesOf } from '../../../../../apps/hub/src/savesphere/ai/vectors/passages.js';
import { createAiSource } from '../../../../../apps/hub/src/savesphere/ai/pipeline/source.js';
import { organizeText } from '../../../../../apps/hub/src/savesphere/ai/organize/organize-reader.js';
import { createSummarySources } from '../../../../../apps/hub/src/savesphere/summaries/summary-sources.js';

export type { DocFixture, DocRef };
export type Actor = 'owner' | 'guest';
export const SHINGLE = 16;
export const SHORT_RUN_MIN = 4;

export function fixture(): DocFixture {
  const f = docFixture();
  f.db.exec(`CREATE TABLE guest_ranges(doc_id TEXT, client INTEGER, clock_from INTEGER, clock_to INTEGER, source TEXT);
    CREATE TABLE guest_prints(kind TEXT, hash TEXT, doc_id TEXT, PRIMARY KEY(kind, hash, doc_id));
    ALTER TABLE doc_blocks ADD COLUMN guest INTEGER NOT NULL DEFAULT 0;`);
  return f;
}

export const docIdOf = (ref: DocRef): string => (typeof ref === 'string' ? noteBodyDocId(ref) : ref.docId);
const itemIdOf = (ref: DocRef): string => (typeof ref === 'string' ? ref : ref.itemId);
const sha = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex').slice(0, 24);
export const norm = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

export function snapshotDoc(f: DocFixture, ref: DocRef): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, f.store.diffSince(ref, Y.encodeStateVector(new Y.Doc())));
  return doc;
}

// ---- walking live items -------------------------------------------------------------------------------------------

export interface Seg { client: number; clock: number; str: string; box: unknown; perChar: boolean; bytes?: Uint8Array }
const VISIBLE_ATTRS = new Set(['label', 'targetText', 'alt']);

export function segments(type: any, out: Seg[] = []): Seg[] {
  for (let item = type._start; item; item = item.right) {
    if (item.deleted) continue;
    const c = item.content;
    if (c instanceof Y.ContentString) out.push({ client: item.id.client, clock: item.id.clock, str: c.str, box: type, perChar: true });
    else if (c instanceof Y.ContentType) segments(c.type, out);
  }
  type._map.forEach((item: any, key: string) => {
    if (item.deleted) return;
    const c = item.content;
    const at = { client: item.id.client as number, clock: (item.id.clock + item.length - 1) as number };
    const value = c instanceof Y.ContentAny ? c.getContent()[c.getContent().length - 1] : undefined;
    if (c instanceof Y.ContentType) segments(c.type, out);
    else if (c instanceof Y.ContentBinary && key === 'd') out.push({ ...at, str: '', box: item, perChar: false, bytes: c.getContent()[0] as Uint8Array });
    else if (VISIBLE_ATTRS.has(key) && typeof value === 'string') out.push({ ...at, str: value, box: item, perChar: false });
    else if (key === 'lines' && Array.isArray(value)) for (const line of value as Array<{ text: string }>) out.push({ ...at, str: line.text, box: {}, perChar: false });
  });
  return out;
}

const allSegments = (doc: Y.Doc): Seg[] => [...doc.share.keys()].flatMap((name) => segments(doc.share.get(name)));

export function isGuest(f: DocFixture, docId: string, client: number, clock: number): boolean {
  return f.db.prepare('SELECT 1 FROM guest_ranges WHERE doc_id = ? AND client = ? AND clock_from <= ? AND clock_to > ?').get(docId, client, clock, clock) !== undefined;
}

const addRange = (f: DocFixture, docId: string, client: number, from: number, to: number, source: string): void => {
  f.db.prepare('INSERT INTO guest_ranges VALUES(?, ?, ?, ?, ?)').run(docId, client, from, to, source);
};

/** Contiguous guest characters per text container; `keep` narrows them (used for "deleted by this update" and "new in this update"). */
interface Run { text: string; ids: Array<[number, number]> }
function runs(segs: Seg[], keep: (client: number, clock: number) => boolean): Run[] {
  const out: Run[] = [];
  let current: Run | null = null;
  let box: unknown = null;
  for (const s of segs) {
    for (let i = 0; i < s.str.length; i += s.perChar ? 1 : s.str.length) {
      const clock = s.perChar ? s.clock + i : s.clock;
      if (s.box !== box || !keep(s.client, clock)) current = null;
      box = s.box;
      if (!keep(s.client, clock)) continue;
      if (!current) out.push((current = { text: '', ids: [] }));
      const piece = s.perChar ? s.str[i]! : s.str;
      current.text += piece;
      for (let k = 0; k < piece.length; k++) current.ids.push([s.client, clock]);
    }
  }
  return out;
}

// ---- apply --------------------------------------------------------------------------------------------------------

export interface Options { carry: boolean; ledger: boolean }
export const ALL: Options = { carry: true, ledger: true };

export function apply(f: DocFixture, ref: DocRef, update: Uint8Array, actor: Actor, options: Options = ALL): void {
  const docId = docIdOf(ref);
  f.store.ensureDoc(ref);
  const beforeSV = Y.decodeStateVector(f.store.stateVector(ref));
  const before = allSegments(snapshotDoc(f, ref));
  f.store.applyUpdate(ref, update, null);
  // 1. exact: by RECEIPT, so a struct that stays pending and integrates under a later writer keeps its real author.
  if (actor === 'guest') {
    for (const s of Y.decodeUpdate(update).structs as any[]) {
      if (s.constructor.name === 'Skip') continue;
      const from = Math.max(s.id.clock, beforeSV.get(s.id.client) ?? 0);
      if (from < s.id.clock + s.length) addRange(f, docId, s.id.client, from, s.id.clock + s.length, 'received');
    }
  }
  const after = allSegments(snapshotDoc(f, ref));
  // 2. carry: guest text this update removed and re-inserted.
  if (options.carry) {
    const live = new Set<string>();
    for (const s of after) for (let i = 0; i < (s.perChar ? s.str.length : 1); i++) live.add(`${s.client}:${s.clock + i}`);
    const removed = runs(before, (c, k) => !live.has(`${c}:${k}`) && isGuest(f, docId, c, k));
    const inserted = removed.length ? runs(after, (c, k) => k >= (beforeSV.get(c) ?? 0)) : [];
    for (const r of removed) for (const n of inserted) {
      for (let at = n.text.indexOf(r.text); at >= 0; at = n.text.indexOf(r.text, at + 1)) {
        for (const [c, k] of n.ids.slice(at, at + r.text.length)) if (!isGuest(f, docId, c, k)) addRange(f, docId, c, k, k + 1, 'carried');
      }
    }
  }
  // 3. ledger: fingerprint whole live guest runs (keystroke-sized updates coalesce here), skipping text the owner already had.
  if (options.ledger) {
    const ownerBefore = norm(runs(before, (c, k) => !isGuest(f, docId, c, k)).map((r) => r.text).join('\n'));
    const put = (kind: string, hash: string): void => { f.db.prepare('INSERT OR IGNORE INTO guest_prints VALUES(?, ?, ?)').run(kind, hash, docId); };
    for (const r of runs(after, (c, k) => isGuest(f, docId, c, k))) {
      const text = norm(r.text);
      if (text.length >= SHINGLE) {
        for (let i = 0; i + SHINGLE <= text.length; i++) if (!ownerBefore.includes(text.slice(i, i + SHINGLE))) put('s', sha(text.slice(i, i + SHINGLE)));
      } else if (text.length >= SHORT_RUN_MIN && !ownerBefore.includes(text)) put('r', sha(text));
    }
    for (const s of after) if (s.bytes && isGuest(f, docId, s.client, s.clock)) put('k', sha(s.bytes));
  }
}

/** Would this text hit the ledger? Long shingles match in any document; short runs only in the document the guest typed them in. */
export function ledgerHit(f: DocFixture, docId: string, raw: string): boolean {
  const text = norm(raw);
  for (let i = 0; i + SHINGLE <= text.length; i++) if (f.db.prepare("SELECT 1 FROM guest_prints WHERE kind = 's' AND hash = ?").get(sha(text.slice(i, i + SHINGLE)))) return true;
  const bounds = [0, ...[...text.matchAll(/[^\p{L}\p{N}]+/gu)].flatMap((m) => [m.index, m.index + m[0].length]), text.length];
  for (const a of bounds) for (const b of bounds) {
    if (b - a < SHORT_RUN_MIN || b - a >= SHINGLE) continue;
    if (f.db.prepare("SELECT 1 FROM guest_prints WHERE kind = 'r' AND hash = ? AND doc_id = ?").get(sha(text.slice(a, b)), docId)) return true;
  }
  return false;
}

// ---- classify and egress ------------------------------------------------------------------------------------------

export interface Flag { blockId: string; text: string; exact: boolean; ledger: boolean }

/** Runs the real materializers, then flags each `doc_blocks` row. */
export function materialize(f: DocFixture, ref: DocRef, options: Options = ALL): Flag[] {
  f.scheduler.advance(60_000);
  f.store.materializer.catchUp(); // a copied or imported document has no pass scheduled
  const docId = docIdOf(ref);
  const itemId = itemIdOf(ref);
  const hasDoc = f.db.prepare('SELECT 1 FROM doc_state WHERE doc_id = ?').get(docId) !== undefined; // a File item has none
  const doc = hasDoc ? snapshotDoc(f, ref) : new Y.Doc();
  const guest = (segs: Seg[]): boolean => segs.some((s) => Array.from({ length: s.perChar ? s.str.length : 1 }, (_, i) => isGuest(f, docId, s.client, s.clock + i)).some(Boolean));
  const stroke = (segs: Seg[]): boolean => guest(segs) || (options.ledger && segs.some((s) => s.bytes !== undefined && f.db.prepare("SELECT 1 FROM guest_prints WHERE kind = 'k' AND hash = ?").get(sha(s.bytes)) !== undefined));
  const root = (name: string): Seg[] => (doc.share.has(name) ? segments(doc.getMap(name)) : []);
  const exact = new Map<string, boolean>();
  const mark = (id: string, value: boolean): void => { exact.set(id, (exact.get(id) ?? false) || value); };
  if (typeof ref === 'string') {
    const visit = (node: any): void => {
      for (const child of node.toArray()) {
        if (!(child instanceof Y.XmlElement)) continue;
        const id = child.getAttribute('blockId') as string | undefined;
        if (!id) visit(child);
        else if (child.nodeName === 'inkBlock' || child.nodeName === 'image') mark(id, stroke(root(`ink:${id}`)) || guest(root(`inktext:${id}`)));
        else mark(id, guest(segments(child)));
      }
    };
    visit(contentFragment(doc));
  } else if (ref.docId === canvasDocId(itemId)) {
    const elements = doc.getMap<Y.Map<unknown>>('elements');
    for (const p of canvasPassages(doc)) {
      if (p.kind !== 'ink') { mark(p.blockId, guest(segments(elements.get(p.blockId)))); continue; }
      const records = doc.getMap<any>('inktext:canvas');
      for (const [key, record] of records.entries()) for (const line of record.lines) {
        if (!line.strokeIds.includes(p.blockId)) continue;
        const item = (records as any)._map.get(key);
        mark(p.blockId, isGuest(f, docId, item.id.client, item.id.clock) || line.strokeIds.some((s: string) => elements.has(s) && stroke(segments(elements.get(s)))));
      }
    }
  } else {
    for (const p of annotationPassages(doc)) {
      const entry = [...doc.share.keys()].map((n) => doc.getMap<any>(n).get(p.annotationId)).find(Boolean);
      mark(annotationPassageBlockId(p), entry instanceof Y.Map && guest(segments(entry)));
    }
  }
  const rows = f.db.prepare('SELECT ordinal, block_id, text FROM doc_blocks WHERE item_id = ? ORDER BY ordinal').all(itemId) as Array<{ ordinal: number; block_id: string; text: string }>;
  return rows.map((row) => {
    const flag = { blockId: row.block_id, text: row.text, exact: exact.get(row.block_id) ?? false, ledger: options.ledger && ledgerHit(f, docId, row.text) };
    f.db.prepare('UPDATE doc_blocks SET guest = ? WHERE item_id = ? AND ordinal = ?').run(flag.exact || flag.ledger ? 1 : 0, itemId, row.ordinal);
    return flag;
  });
}

/** Every text the REAL readers hand to a provider or the embedder for this item. */
export function providerTexts(f: DocFixture, itemId: string): string {
  let summary: string[] = [];
  try { summary = createSummarySources(f.db).gather('item', itemId, { excludeNeverCloud: false }).passages.map((p) => p.text); } catch { /* not summarizable */ }
  return [
    ...embeddablePassagesOf(f.db, itemId).map((p) => p.text),
    createAiSource(f.db).itemText(itemId).text,
    organizeText(f.db, itemId),
    ...summary,
  ].join('\n');
}

export function withPolicyExcluded(f: DocFixture, itemId: string): string {
  const stop = new Error('rollback');
  let out = '';
  try {
    transaction(f.db, () => {
      f.db.prepare('DELETE FROM doc_blocks WHERE item_id = ? AND guest = 1').run(itemId);
      out = providerTexts(f, itemId);
      throw stop;
    });
  } catch (error) {
    if (error !== stop) throw error;
  }
  return out;
}

// ---- reporting ----------------------------------------------------------------------------------------------------

export const results: { failed: number; residual: number } = { failed: 0, residual: 0 };

/**
 * One case: does the planted `secret` reach a provider or embedder under `excluded`? `expectLeak` marks a KNOWN residual
 * (recorded as such). A result that differs from the expectation makes the probe exit non-zero.
 */
export function judge(f: DocFixture, itemId: string, label: string, secret: string, expectLeak = false): void {
  const present = norm(providerTexts(f, itemId)).includes(norm(secret));
  const leaks = norm(withPolicyExcluded(f, itemId)).includes(norm(secret));
  const ok = leaks === expectLeak && present;
  if (!ok) results.failed += 1;
  if (leaks) results.residual += 1;
  console.log(`${ok ? '  ' : '!!'} ${leaks ? 'LEAK ' : 'held '} ${label}${present ? '' : '  (secret never reached doc_blocks: case is void)'}`);
}

export function expect(label: string, actual: boolean, wanted = true): void {
  if (actual !== wanted) results.failed += 1;
  console.log(`${actual === wanted ? '  ' : '!!'} ${actual ? 'yes  ' : 'no   '} ${label}`);
}

export const done = (): never => process.exit(results.failed === 0 ? 0 : 1);
