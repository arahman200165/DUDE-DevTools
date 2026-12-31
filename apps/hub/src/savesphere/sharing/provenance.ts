import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import type { Db } from '@dude-devtools/sqlite-store';
import { canvasDocId, noteBodyDocId } from '@dude-devtools/savesphere';
import { ELEMENTS_MAP, canvasPassages } from '@dude-devtools/savesphere-canvas';
import { contentFragment, inkMapName } from '@dude-devtools/savesphere-doc';
import { annotationPassageBlockId, annotationPassages } from '@dude-devtools/savesphere-pdf/annotations';
import { ANNOTATION_ORDINAL_BASE, DERIVED_ORDINAL_BASE, PROPERTY_ORDINAL_BASE } from '../processing/derived-passages.js';

/**
 * Who wrote what (32-SS6, Milestone 1076, PD-280 as amended by spike 1050; migration 0047). Three layers, all in `savesphere.db`:
 *
 *  - `guest_ranges`: the Yjs struct ID ranges first received from a guest (exact, per character), plus guest text that one update deleted and re-inserted (`carried`);
 *  - `guest_prints`: hashes of 16-character windows of guest text, of shorter guest runs (same item only) and of guest stroke bytes, which catch verbatim copies;
 *  - `guest_id`/`guest_shares` columns for what is not a Yjs document: titles, tag and notebook names, property values, attachments and derived artifacts.
 *
 * Every passage of `doc_blocks` is classified from them after it is written: `guest_shares` (NULL is the owner's) and `ai_class`, the strictest policy of those shares (`aiClassSql`). One guest character
 * makes the whole passage a guest's. "Treat as mine" (`treatAsMine`) is the only thing besides rewriting that clears it.
 */
export const AI_CLASS_OWNER = 0;
export const AI_CLASS_GUEST_READ = 1;
export const AI_CLASS_GUEST_EXCLUDED = 2;

/**
 * THE class of a `guest_shares` column, for every AI reader: 0 the owner's (or a `full` share), 1 guest-read, 2 guest-excluded. Use it for titles, names, properties, attachments and derived artifacts;
 * `doc_blocks.ai_class` already holds it. A share nothing is known about is `excluded`.
 */
export const aiClassSql = (sharesColumn: string): string =>
  `COALESCE((SELECT MAX(CASE COALESCE(p.ai_policy, 'excluded') WHEN 'excluded' THEN 2 WHEN 'read' THEN 1 ELSE 0 END) FROM json_each(${sharesColumn}) s LEFT JOIN guest_share_policies p ON p.share_id = s.value), 0)`;

/** The same class as a policy name: what an export carries instead of the shares (Milestone 1087). */
export const aiPolicySql = (sharesColumn: string): string => `CASE ${aiClassSql(sharesColumn)} WHEN 2 THEN 'excluded' WHEN 1 THEN 'read' ELSE 'full' END`;

/** The guest a write is recorded for, and the shares it came through (all that reach what was written; the strictest decides). */
export interface GuestAuthor {
  guestId: string;
  shares?: readonly string[] | undefined;
}

const SHINGLE = 16;
const SHORT_RUN_MIN = 4;
/** Characters around the newly typed ones that are fingerprinted again with them. */
const PRINT_MARGIN = 64;
/** Characters one write may scan looking for where removed guest text went. */
const CARRY_STEPS = 4_000_000;
const VISIBLE_ATTRS = new Set(['label', 'targetText', 'alt']);
const sha = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex').slice(0, 24);
const norm = (value: string): string => value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const parseShares = (stored: string | null | undefined): string[] => (stored ? (JSON.parse(stored) as string[]) : []);
const sharesJson = (shares: Iterable<string>): string => JSON.stringify([...new Set(shares)].sort());

/** The shares of an author: the ones given, else every share the guest is a member of. */
export function sharesOfAuthor(db: Db, author: GuestAuthor): string[] {
  if (author.shares !== undefined && author.shares.length > 0) return [...author.shares];
  const member = (db.prepare('SELECT s.id FROM share_members m JOIN shares s ON s.id = m.share_id WHERE m.guest_id = ? AND s.revoked_at IS NULL').all(author.guestId) as unknown as Array<{ id: string }>).map((r) => r.id);
  return member.length > 0 ? member : ['unknown'];
}

// ---- walking live content ---------------------------------------------------------------------------------------------------------------------------------

/** A piece of live, visible content: characters (`perChar`, one clock each), one attribute or record string, or a stroke's bytes. */
interface Seg { client: number; clock: number; text: string; box: object; perChar: boolean; bytes?: Uint8Array }

function walk(type: Y.AbstractType<unknown>, out: Seg[]): Seg[] {
  for (let item = type._start; item !== null; item = item.right) {
    if (item.deleted) continue;
    const content = item.content;
    if (content instanceof Y.ContentString) out.push({ client: item.id.client, clock: item.id.clock, text: content.str, box: type, perChar: true });
    else if (content instanceof Y.ContentType) walk(content.type as Y.AbstractType<unknown>, out);
  }
  type._map.forEach((item, key) => {
    if (item.deleted) return;
    const content = item.content;
    const at = { client: item.id.client, clock: item.id.clock + item.length - 1, perChar: false };
    if (content instanceof Y.ContentType) return void walk(content.type as Y.AbstractType<unknown>, out);
    if (content instanceof Y.ContentBinary) {
      if (key === 'd') out.push({ ...at, text: '', box: item, bytes: content.content });
      return;
    }
    const value: unknown = content instanceof Y.ContentAny ? content.arr[content.arr.length - 1] : content instanceof Y.ContentString ? content.str : undefined;
    if (VISIBLE_ATTRS.has(key) && typeof value === 'string') out.push({ ...at, text: value, box: item });
    // The quoted text a PDF annotation stores is whatever its writer sent.
    else if (key === 'qt' && typeof value === 'object' && value !== null) for (const part of Object.values(value)) if (typeof part === 'string') out.push({ ...at, text: part, box: {} });
  });
  return out;
}

const segmentsOf = (type: unknown): Seg[] => (type instanceof Y.AbstractType ? walk(type as Y.AbstractType<unknown>, []) : []);
const allSegments = (doc: Y.Doc): Seg[] => [...doc.share.values()].flatMap((type) => walk(type as Y.AbstractType<unknown>, []));
const clocksOf = (seg: Seg): number => (seg.perChar ? seg.text.length : 1);

// ---- ranges -----------------------------------------------------------------------------------------------------------------------------------------------

interface Range { id: number; client: number; from: number; to: number; guestId: string; shares: string[]; itemId: string }
type RangeIndex = Map<number, Range[]>;

function loadRanges(db: Db, docId: string): RangeIndex {
  const rows = db.prepare('SELECT id, client, clock_from, clock_to, guest_id, guest_shares, item_id FROM guest_ranges WHERE doc_id = ? ORDER BY client, clock_from')
    .all(docId) as unknown as Array<{ id: number; client: number; clock_from: number; clock_to: number; guest_id: string; guest_shares: string; item_id: string }>;
  const index: RangeIndex = new Map();
  for (const r of rows) {
    const range = { id: r.id, client: r.client, from: r.clock_from, to: r.clock_to, guestId: r.guest_id, shares: parseShares(r.guest_shares), itemId: r.item_id };
    const held = index.get(r.client);
    if (held === undefined) index.set(r.client, [range]);
    else held.push(range);
  }
  return index;
}

/** The range holding one clock (ranges of a client never overlap). */
function rangeAt(index: RangeIndex, client: number, clock: number): Range | undefined {
  const ranges = index.get(client);
  if (ranges === undefined) return undefined;
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const range = ranges[mid]!;
    if (clock < range.from) high = mid - 1;
    else if (clock >= range.to) low = mid + 1;
    else return range;
  }
  return undefined;
}

function addRange(db: Db, at: { docId: string; itemId: string }, client: number, from: number, to: number, guestId: string, shares: string, source: 'received' | 'carried'): void {
  const grown = db.prepare('UPDATE guest_ranges SET clock_to = ? WHERE doc_id = ? AND client = ? AND clock_to = ? AND guest_id = ? AND guest_shares = ? AND source = ?').run(to, at.docId, client, from, guestId, shares, source);
  if (Number(grown.changes) > 0) return;
  db.prepare('INSERT INTO guest_ranges(doc_id, item_id, client, clock_from, clock_to, guest_id, guest_shares, source) VALUES(?, ?, ?, ?, ?, ?, ?, ?)').run(at.docId, at.itemId, client, from, to, guestId, shares, source);
}

/** Contiguous characters of one container that `ownerOf` answers for, with the shares behind them. */
interface Run { text: string; ids: Array<[number, number]>; guestId: string; shares: Set<string> }

function runsOf(segs: Seg[], ownerOf: (client: number, clock: number) => { guestId: string; shares: readonly string[] } | undefined): Run[] {
  const out: Run[] = [];
  let current: Run | null = null;
  let box: object | null = null;
  for (const seg of segs) {
    for (let i = 0; i < seg.text.length; i += seg.perChar ? 1 : seg.text.length) {
      const clock = seg.perChar ? seg.clock + i : seg.clock;
      const owner = ownerOf(seg.client, clock);
      if (seg.box !== box || owner === undefined) current = null;
      box = seg.box;
      if (owner === undefined) continue;
      if (current === null) out.push((current = { text: '', ids: [], guestId: owner.guestId, shares: new Set() }));
      const piece = seg.perChar ? seg.text[i]! : seg.text;
      current.text += piece;
      for (const share of owner.shares) current.shares.add(share);
      for (let k = 0; k < piece.length; k++) current.ids.push([seg.client, clock]);
    }
  }
  return out;
}

// ---- fingerprints -----------------------------------------------------------------------------------------------------------------------------------------

/** Values of one `IN (SELECT value FROM json_each(?))` statement. */
const HASH_BATCH = 5000;
/** Full-text lookups one write may spend asking whether the owner already had a phrase; past them a window is fingerprinted (it errs toward the guest's). */
const OWNER_LOOKUPS = 256;

const batches = <T>(values: T[]): T[][] => Array.from({ length: Math.ceil(values.length / HASH_BATCH) }, (_, i) => values.slice(i * HASH_BATCH, (i + 1) * HASH_BATCH));

function putPrints(db: Db, kind: 'text16' | 'run' | 'stroke', hashes: string[], at: { docId: string; itemId: string | null }, guestId: string, shares: string): void {
  if (hashes.length === 0) return;
  const insert = db.prepare('INSERT OR IGNORE INTO guest_prints(kind, hash, doc_id, item_id, guest_id, guest_shares) SELECT ?, value, ?, ?, ?, ? FROM json_each(?)');
  for (const part of batches(hashes)) insert.run(kind, at.docId, at.itemId, guestId, shares, JSON.stringify(part));
}

/**
 * Which of these windows the owner had already written: in this document before the write (one pass over it for all of them), or in any passage that holds no guest content (PD-280: such a phrase is not
 * fingerprinted). The full-text index narrows that search to the whole words inside a window; a window with none, and any past `OWNER_LOOKUPS`, is fingerprinted.
 */
function ownerKnown(db: Db, sameDoc: string, windows: Set<string>): Set<string> {
  const known = new Set<string>();
  for (let i = 0; i + SHINGLE <= sameDoc.length; i++) {
    const part = sameDoc.slice(i, i + SHINGLE);
    if (windows.has(part)) known.add(part);
  }
  const found = new Map<string, string[]>();
  let lookups = 0;
  let search: ReturnType<Db['prepare']> | undefined;
  for (const window of windows) {
    if (known.has(window)) continue;
    // A short run is only looked for in this document.
    if (window.length < SHINGLE) {
      if (lookups++ < OWNER_LOOKUPS && sameDoc.includes(window)) known.add(window);
      continue;
    }
    const words = [...window.matchAll(/[\p{L}\p{N}]+/gu)].filter((m) => m.index > 0 && m.index + m[0].length < window.length).map((m) => m[0]);
    if (words.length === 0) continue;
    const phrase = `"${words.join(' ')}"`;
    let texts = found.get(phrase);
    if (texts === undefined) {
      if (lookups >= OWNER_LOOKUPS) continue;
      lookups += 1;
      search ??= db.prepare('SELECT b.text FROM doc_blocks_fts JOIN doc_blocks b ON b.rowid = doc_blocks_fts.rowid WHERE doc_blocks_fts MATCH ? AND b.guest_shares IS NULL LIMIT 20');
      texts = (search.all(phrase) as unknown as Array<{ text: string }>).map((r) => norm(r.text));
      found.set(phrase, texts);
    }
    if (texts.some((value) => value.includes(window))) known.add(window);
  }
  return known;
}

/** Fingerprints guest strings, all of one write at once: the 16-character windows of each, or the whole of a short one. */
function printTexts(db: Db, raws: string[], at: { docId: string; itemId: string | null }, guestId: string, shares: string, sameDoc: string): void {
  const windows = new Set<string>();
  const short = new Set<string>();
  for (const raw of raws) {
    const text = norm(raw);
    if (text.length >= SHINGLE) for (const window of windowsOf(text)) windows.add(window);
    else if (text.length >= SHORT_RUN_MIN) short.add(text);
  }
  const known = ownerKnown(db, sameDoc, new Set([...windows, ...short]));
  const hashes = (values: Set<string>): string[] => [...values].filter((value) => !known.has(value)).map(sha);
  putPrints(db, 'text16', hashes(windows), at, guestId, shares);
  putPrints(db, 'run', hashes(short), at, guestId, shares);
}

/** Every substring of a text that could be a short guest run: between word boundaries, 4 to 15 characters. */
function shortRuns(text: string): string[] {
  const bounds = [...new Set([0, ...[...text.matchAll(/[^\p{L}\p{N}]+/gu)].flatMap((m) => [m.index, m.index + m[0].length]), text.length])].sort((a, b) => a - b);
  const out: string[] = [];
  for (let a = 0; a < bounds.length; a++) {
    for (let b = a + 1; b < bounds.length && bounds[b]! - bounds[a]! < SHINGLE; b++) if (bounds[b]! - bounds[a]! >= SHORT_RUN_MIN) out.push(text.slice(bounds[a], bounds[b]));
  }
  return out;
}

const windowsOf = (text: string): string[] => Array.from({ length: Math.max(0, text.length - SHINGLE + 1) }, (_, i) => text.slice(i, i + SHINGLE));

interface PrintMatcher {
  any: boolean;
  text(raw: string): string[];
  stroke(bytes: Uint8Array): string[];
}

/** What the ledger says about a passage of `itemId`: windows match anywhere, short runs only in the item the guest typed them in. */
function printMatcher(db: Db, itemId: string): PrintMatcher {
  const any = db.prepare('SELECT 1 AS x FROM guest_prints LIMIT 1').get() !== undefined;
  const short = any && db.prepare("SELECT 1 AS x FROM guest_prints WHERE item_id = ? AND kind = 'run' LIMIT 1").get(itemId) !== undefined;
  const window = db.prepare("SELECT DISTINCT guest_shares FROM guest_prints WHERE kind = ? AND hash IN (SELECT value FROM json_each(?))");
  const run = db.prepare("SELECT DISTINCT guest_shares FROM guest_prints WHERE kind = 'run' AND hash IN (SELECT value FROM json_each(?)) AND +item_id = ?");
  const shares = (rows: unknown[]): string[] => (rows as Array<{ guest_shares: string }>).flatMap((r) => parseShares(r.guest_shares));
  return {
    any,
    text(raw) {
      if (!any) return [];
      const text = norm(raw);
      const out = new Set<string>();
      for (const part of batches(windowsOf(text).map(sha))) for (const share of shares(window.all('text16', JSON.stringify(part)))) out.add(share);
      if (short) for (const part of batches(shortRuns(text).map(sha))) for (const share of shares(run.all(JSON.stringify(part), itemId))) out.add(share);
      return [...out];
    },
    stroke: (bytes) => (any ? shares(window.all('stroke', JSON.stringify([sha(bytes)]))) : []),
  };
}

/**
 * The fingerprint hashes that live content could match: the windows of its words and the bytes of its strokes. A scoped export (Milestone 1087) carries only these of the fingerprints recorded outside it, so
 * that a copied guest phrase stays restricted while nothing is told about content it does not hold.
 */
export function contentPrintHashes(texts: readonly string[], docs: readonly Y.Doc[]): { text16: Set<string>; stroke: Set<string> } {
  const text16 = new Set<string>();
  const stroke = new Set<string>();
  const words = [...texts];
  for (const doc of docs) {
    const segs = allSegments(doc);
    for (const run of runsOf(segs, () => ({ guestId: '', shares: [] }))) words.push(run.text);
    for (const seg of segs) if (seg.bytes !== undefined) stroke.add(sha(seg.bytes));
  }
  for (const raw of words) for (const window of windowsOf(norm(raw))) text16.add(sha(window));
  return { text16, stroke };
}

// ---- recording a document write ---------------------------------------------------------------------------------------------------------------------------

export interface GuestCapture {
  vector: Map<number, number>;
  /** The guest text that was there before the update. */
  guestRuns: Run[];
  /** The owner's text of this document before a guest's update. */
  ownerText: string;
}

/** Call BEFORE an update is applied to `doc`. Null when there is nothing to record: the writer is not a guest and the document holds nothing of one. */
export function captureGuestWrite(db: Db, docId: string, doc: Y.Doc, writerIsGuest: boolean): GuestCapture | null {
  const index = loadRanges(db, docId);
  if (index.size === 0 && !writerIsGuest) return null;
  const segs = allSegments(doc);
  return {
    vector: Y.decodeStateVector(Y.encodeStateVector(doc)),
    guestRuns: runsOf(segs, (client, clock) => rangeAt(index, client, clock)),
    ownerText: writerIsGuest ? norm(runsOf(segs, (client, clock) => (rangeAt(index, client, clock) === undefined ? { guestId: '', shares: [] } : undefined)).map((r) => r.text).join('\n')) : '',
  };
}

/** Call AFTER the update was applied, in the transaction that stores it: ranges, carry and prints (PD-274: recorded with the update itself). */
export function recordGuestContent(db: Db, write: { itemId: string; docId: string; doc: Y.Doc; capture: GuestCapture; update: Uint8Array; author?: GuestAuthor | undefined }): void {
  const { capture, author, doc } = write;
  const fresh = (client: number, clock: number): boolean => clock >= (capture.vector.get(client) ?? 0);
  const shares = author === undefined ? '' : sharesJson(sharesOfAuthor(db, author));
  // 1. Exact: what this update adds, by receipt.
  if (author !== undefined) {
    for (const struct of Y.decodeUpdate(write.update).structs) {
      if (struct instanceof Y.Skip) continue;
      const from = Math.max(struct.id.clock, capture.vector.get(struct.id.client) ?? 0);
      const to = struct.id.clock + struct.length;
      if (from < to) addRange(db, write, struct.id.client, from, to, author.guestId, shares, 'received');
    }
  }
  if (author === undefined && capture.guestRuns.length === 0) return;
  const after = allSegments(doc);
  // 2. Carry: guest text this update removed and re-inserted (a split, a merge, a retype by diff) keeps the mark.
  if (capture.guestRuns.length > 0) {
    const live = new Set<string>();
    for (const seg of after) for (let i = 0; i < clocksOf(seg); i++) live.add(`${seg.client}:${seg.clock + i}`);
    const removed: Run[] = [];
    for (const run of capture.guestRuns) {
      let current: Run | null = null;
      run.ids.forEach(([client, clock], i) => {
        if (live.has(`${client}:${clock}`)) { current = null; return; }
        if (current === null) removed.push((current = { text: '', ids: [], guestId: run.guestId, shares: run.shares }));
        current.text += run.text[i]!;
        current.ids.push([client, clock]);
      });
    }
    if (removed.length > 0) {
      const inserted = runsOf(after, (client, clock) => (fresh(client, clock) ? { guestId: '', shares: [] } : undefined));
      const index = loadRanges(db, write.docId);
      const taken = new Set<string>();
      let left = CARRY_STEPS;
      search: for (const gone of removed) {
        for (const run of inserted) {
          left -= run.text.length;
          if (left < 0) break search;
          for (let at = run.text.indexOf(gone.text); at >= 0; at = run.text.indexOf(gone.text, at + 1)) {
            left -= gone.text.length;
            if (left < 0) break search;
            for (const [client, clock] of run.ids.slice(at, at + gone.text.length)) {
              if (taken.has(`${client}:${clock}`) || rangeAt(index, client, clock) !== undefined) continue;
              taken.add(`${client}:${clock}`);
              addRange(db, write, client, clock, clock + 1, gone.guestId, sharesJson(gone.shares), 'carried');
            }
          }
        }
      }
      // Too many pieces to look for one by one: everything this update inserted is taken to be the guest's (it errs toward the guest's).
      if (left < 0) {
        const all = sharesJson(removed.flatMap((gone) => [...gone.shares]));
        const spans: Array<[number, number, number]> = [];
        for (const [client, clock] of inserted.flatMap((run) => run.ids)) {
          if (taken.has(`${client}:${clock}`) || rangeAt(index, client, clock) !== undefined) continue;
          const last = spans.at(-1);
          if (last !== undefined && last[0] === client && last[2] === clock) last[2] = clock + 1;
          else spans.push([client, clock, clock + 1]);
        }
        for (const [client, from, to] of spans) addRange(db, write, client, from, to, removed[0]!.guestId, all, 'carried');
      }
    }
  }
  // 3. Ledger: the guest runs this update added to, and the strokes it added.
  if (author === undefined) return;
  const index = loadRanges(db, write.docId);
  const parts: string[] = [];
  for (const run of runsOf(after, (client, clock) => rangeAt(index, client, clock))) {
    let first = -1;
    let last = -1;
    run.ids.forEach(([client, clock], i) => {
      if (!fresh(client, clock)) return;
      if (first < 0) first = i;
      last = i;
    });
    if (first < 0) continue;
    const part = run.text.length < SHINGLE ? run.text : run.text.slice(Math.max(0, first - PRINT_MARGIN), last + 1 + PRINT_MARGIN);
    parts.push(part);
  }
  printTexts(db, parts, write, author.guestId, shares, capture.ownerText);
  for (const seg of after) if (seg.bytes !== undefined && fresh(seg.client, seg.clock) && rangeAt(index, seg.client, seg.clock) !== undefined) putPrints(db, 'stroke', [sha(seg.bytes)], write, author.guestId, shares);
}

// ---- titles, names, properties, attachments ---------------------------------------------------------------------------------------------------------------

/** A title a guest set (create or rename). Call after the change, in its transaction. */
export function markGuestTitle(db: Db, itemId: string, title: string, author: GuestAuthor): void {
  if (title === '') return;
  const shares = sharesJson(sharesOfAuthor(db, author));
  db.prepare('UPDATE items SET title_guest_id = ?, title_guest_shares = ? WHERE id = ?').run(author.guestId, shares, itemId);
  printTexts(db, [title], { docId: `title:${itemId}`, itemId }, author.guestId, shares, '');
}

/** A tag or notebook name a guest created (or renamed). */
export function markGuestName(db: Db, table: 'tags' | 'collections', id: string, name: string, itemId: string | null, author: GuestAuthor): void {
  const shares = sharesJson(sharesOfAuthor(db, author));
  db.prepare(`UPDATE ${table} SET guest_id = ?, guest_shares = ? WHERE id = ?`).run(author.guestId, shares, id);
  printTexts(db, [name], { docId: `${table}:${id}`, itemId }, author.guestId, shares, '');
}

/** The revision of every stored property value of an item: what `markGuestProperties` compares against. */
export const propertyRevisions = (db: Db, itemId: string): Map<string, number> =>
  new Map((db.prepare('SELECT property_id, revision FROM item_properties WHERE item_id = ?').all(itemId) as unknown as Array<{ property_id: string; revision: number }>).map((r) => [r.property_id, r.revision]));

/** The values a guest's change wrote (a property write or task work): each is the guest's, then the item's property passages are classified again. */
export function markGuestProperties(db: Db, itemId: string, before: Map<string, number>, author: GuestAuthor): void {
  const shares = sharesJson(sharesOfAuthor(db, author));
  const rows = db.prepare('SELECT property_id, revision, value_text FROM item_properties WHERE item_id = ?').all(itemId) as unknown as Array<{ property_id: string; revision: number; value_text: string | null }>;
  for (const row of rows) {
    if (before.get(row.property_id) === row.revision) continue;
    db.prepare('UPDATE item_properties SET guest_id = ?, guest_shares = ? WHERE item_id = ? AND property_id = ?').run(author.guestId, shares, itemId, row.property_id);
    // Built-in values are choices and dates; only what a guest typed is worth finding again.
    if (row.value_text !== null && !row.property_id.startsWith('builtin:')) printTexts(db, [row.value_text], { docId: `property:${itemId}:${row.property_id}`, itemId }, author.guestId, shares, '');
  }
  classifyDerivedPassages(db, itemId);
}

/** A file a guest attached: its name and everything derived from it (the trigger covers artifacts made later). */
export function markGuestAttachment(db: Db, itemId: string, attachment: { id: string; name: string }, author: GuestAuthor): void {
  const shares = sharesJson(sharesOfAuthor(db, author));
  db.prepare('UPDATE attachments SET guest_id = ?, guest_shares = ? WHERE id = ?').run(author.guestId, shares, attachment.id);
  db.prepare('UPDATE derived_artifacts SET guest_id = ?, guest_shares = ? WHERE item_id = ? AND source_sha256 = (SELECT blob_sha256 FROM attachments WHERE id = ?)').run(author.guestId, shares, itemId, attachment.id);
  printTexts(db, [attachment.name], { docId: `attachment:${attachment.id}`, itemId }, author.guestId, shares, '');
  classifyDerivedPassages(db, itemId);
}

// ---- classifying passages ---------------------------------------------------------------------------------------------------------------------------------

/** The live content behind each passage block of a document, keyed by its `doc_blocks.block_id`. */
function noteBlocks(doc: Y.Doc): Map<string, Seg[]> {
  const out = new Map<string, Seg[]>();
  const visit = (node: Y.XmlFragment): void => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const id = child.getAttribute('blockId') as string | undefined;
      if (id) {
        const segs = segmentsOf(child);
        // Recognized handwriting is the guest's when a stroke is, whoever's device ran the recognition.
        if (child.nodeName === 'inkBlock' || child.nodeName === 'image') segs.push(...segmentsOf(doc.share.get(inkMapName(id))));
        out.set(id, [...(out.get(id) ?? []), ...segs]);
      }
      visit(child);
    }
  };
  visit(contentFragment(doc));
  return out;
}

function canvasBlocks(doc: Y.Doc): Map<string, Seg[]> {
  const elements = doc.getMap<Y.Map<unknown>>(ELEMENTS_MAP);
  const records = [...doc.getMap<{ lines?: Array<{ strokeIds: string[] }> }>('inktext:canvas').values()];
  const out = new Map<string, Seg[]>();
  for (const passage of canvasPassages(doc)) {
    const ids = passage.kind === 'ink'
      ? [passage.blockId, ...records.flatMap((record) => (record.lines ?? []).filter((line) => line.strokeIds.includes(passage.blockId)).flatMap((line) => line.strokeIds))]
      : [passage.blockId];
    out.set(passage.blockId, [...new Set(ids)].flatMap((id) => segmentsOf(elements.get(id))));
  }
  return out;
}

function annotationBlocks(doc: Y.Doc): Map<string, Seg[]> {
  const out = new Map<string, Seg[]>();
  for (const passage of annotationPassages(doc)) {
    const entry = doc.getMap<unknown>(`annot:${passage.pageIndex}`).get(passage.annotationId);
    out.set(annotationPassageBlockId(passage), segmentsOf(entry ?? doc.share.get(`ink:pg${passage.pageIndex}`)));
  }
  return out;
}

function sharesOfSegments(index: RangeIndex, prints: PrintMatcher, segs: Seg[]): string[] {
  const out = new Set<string>();
  for (const seg of segs) {
    if (index.size > 0) for (let i = 0; i < clocksOf(seg); i++) for (const share of rangeAt(index, seg.client, seg.clock + i)?.shares ?? []) out.add(share);
    if (seg.bytes !== undefined) for (const share of prints.stroke(seg.bytes)) out.add(share);
  }
  return [...out];
}

/** False when no passage in the ordinal range could be a guest's and none says it is: the rows are left as written (the owner's). */
function mayHoldGuest(db: Db, itemId: string, from: number, to: number): boolean {
  return db.prepare('SELECT 1 AS x FROM guest_prints LIMIT 1').get() !== undefined
    || db.prepare('SELECT 1 AS x FROM guest_ranges WHERE item_id = ? LIMIT 1').get(itemId) !== undefined
    || db.prepare('SELECT 1 AS x FROM doc_blocks WHERE item_id = ? AND ordinal >= ? AND ordinal < ? AND guest_shares IS NOT NULL LIMIT 1').get(itemId, from, to) !== undefined
    || db.prepare('SELECT 1 AS x FROM item_properties WHERE item_id = ? AND guest_id IS NOT NULL UNION ALL SELECT 1 FROM derived_artifacts WHERE item_id = ? AND guest_id IS NOT NULL LIMIT 1').get(itemId, itemId) !== undefined;
}

function writeClasses(db: Db, itemId: string, from: number, to: number, exact: (blockId: string) => Iterable<string>, prints: PrintMatcher): void {
  const rows = db.prepare('SELECT ordinal, block_id, text, guest_shares FROM doc_blocks WHERE item_id = ? AND ordinal >= ? AND ordinal < ?').all(itemId, from, to) as unknown as
    Array<{ ordinal: number; block_id: string; text: string; guest_shares: string | null }>;
  const update = db.prepare(`UPDATE doc_blocks SET guest_shares = ?, ai_class = ${aiClassSql('?')} WHERE item_id = ? AND ordinal = ?`);
  for (const row of rows) {
    const shares = new Set([...exact(row.block_id), ...prints.text(row.text)]);
    const next = shares.size === 0 ? null : sharesJson(shares);
    if (next !== row.guest_shares) update.run(next, next, itemId, row.ordinal);
  }
}

/** Classifies the passages of a note body or a canvas. Call in the transaction that wrote them. */
export function classifyDocPassages(db: Db, itemId: string, docId: string, doc: Y.Doc): void {
  if (!mayHoldGuest(db, itemId, 0, DERIVED_ORDINAL_BASE)) return;
  const index = loadRanges(db, docId);
  const prints = printMatcher(db, itemId);
  const blocks = index.size === 0 && !prints.any ? new Map<string, Seg[]>() : docId === canvasDocId(itemId) ? canvasBlocks(doc) : noteBlocks(doc);
  writeClasses(db, itemId, 0, DERIVED_ORDINAL_BASE, (id) => sharesOfSegments(index, prints, blocks.get(id) ?? []), prints);
}

/** Classifies the annotation passages of an item, over all its layers. */
export function classifyAnnotationPassages(db: Db, itemId: string, layers: ReadonlyArray<{ docId: string; doc: Y.Doc }>): void {
  if (!mayHoldGuest(db, itemId, ANNOTATION_ORDINAL_BASE, PROPERTY_ORDINAL_BASE)) return;
  const prints = printMatcher(db, itemId);
  const exact = new Map<string, Set<string>>();
  for (const layer of layers) {
    const index = loadRanges(db, layer.docId);
    if (index.size === 0 && !prints.any) continue;
    for (const [id, segs] of annotationBlocks(layer.doc)) exact.set(id, new Set([...(exact.get(id) ?? []), ...sharesOfSegments(index, prints, segs)]));
  }
  writeClasses(db, itemId, ANNOTATION_ORDINAL_BASE, PROPERTY_ORDINAL_BASE, (id) => exact.get(id) ?? [], prints);
}

const artifactOf = (blockId: string): string => blockId.slice(blockId.indexOf('.') + 1);

/** Classifies what is not a document: derived passages inherit from their artifact (and so its attachment), property passages from their value. */
export function classifyDerivedPassages(db: Db, itemId: string): void {
  if (!mayHoldGuest(db, itemId, DERIVED_ORDINAL_BASE, Number.MAX_SAFE_INTEGER)) return;
  const prints = printMatcher(db, itemId);
  const artifact = db.prepare('SELECT guest_shares FROM derived_artifacts WHERE id = ?');
  const property = db.prepare('SELECT guest_shares FROM item_properties WHERE item_id = ? AND property_id = ?');
  const stored = (row: unknown): string[] => parseShares((row as { guest_shares: string | null } | undefined)?.guest_shares);
  writeClasses(db, itemId, DERIVED_ORDINAL_BASE, ANNOTATION_ORDINAL_BASE, (id) => stored(artifact.get(artifactOf(id))), prints);
  writeClasses(db, itemId, PROPERTY_ORDINAL_BASE, Number.MAX_SAFE_INTEGER, (id) => stored(property.get(itemId, id)), prints);
}

function itemDocs(db: Db, itemId: string): Array<{ docId: string; kind: string; doc: Y.Doc }> {
  const rows = db.prepare('SELECT doc_id, kind, state FROM doc_state WHERE item_id = ?').all(itemId) as unknown as Array<{ doc_id: string; kind: string; state: Uint8Array }>;
  return rows.map((row) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, row.state);
    return { docId: row.doc_id, kind: row.kind, doc };
  });
}

/** Classifies every passage of an item again from its stored documents. */
export function reclassifyItem(db: Db, itemId: string): void {
  const docs = itemDocs(db, itemId);
  for (const d of docs) if (d.docId === noteBodyDocId(itemId) || d.docId === canvasDocId(itemId)) classifyDocPassages(db, itemId, d.docId, d.doc);
  classifyAnnotationPassages(db, itemId, docs.filter((d) => d.kind === 'pdf-annotations'));
  classifyDerivedPassages(db, itemId);
  for (const d of docs) d.doc.destroy();
}

// ---- "Treat as mine" --------------------------------------------------------------------------------------------------------------------------------------

export type MineTarget =
  | { kind: 'block'; itemId: string; blockId: string }
  | { kind: 'item'; itemId: string }
  | { kind: 'tag'; tagId: string }
  | { kind: 'notebook'; notebookId: string };

/** Takes one clock span out of a document's ranges. */
function clearSpan(db: Db, docId: string, client: number, from: number, to: number): void {
  const hit = db.prepare('SELECT id, item_id, clock_from, clock_to, guest_id, guest_shares, source FROM guest_ranges WHERE doc_id = ? AND client = ? AND clock_to > ? AND clock_from < ?')
    .all(docId, client, from, to) as unknown as Array<{ id: number; item_id: string; clock_from: number; clock_to: number; guest_id: string; guest_shares: string; source: 'received' | 'carried' }>;
  const insert = db.prepare('INSERT INTO guest_ranges(doc_id, item_id, client, clock_from, clock_to, guest_id, guest_shares, source) VALUES(?, ?, ?, ?, ?, ?, ?, ?)');
  for (const r of hit) {
    db.prepare('DELETE FROM guest_ranges WHERE id = ?').run(r.id);
    if (r.clock_from < from) insert.run(docId, r.item_id, client, r.clock_from, from, r.guest_id, r.guest_shares, r.source);
    if (r.clock_to > to) insert.run(docId, r.item_id, client, to, r.clock_to, r.guest_id, r.guest_shares, r.source);
  }
}

function forgetText(db: Db, itemId: string | null, raw: string): void {
  const text = norm(raw);
  const window = db.prepare("DELETE FROM guest_prints WHERE kind = 'text16' AND hash IN (SELECT value FROM json_each(?))");
  for (const part of batches(windowsOf(text).map(sha))) window.run(JSON.stringify(part));
  const run = db.prepare("DELETE FROM guest_prints WHERE kind = 'run' AND hash = ? AND (item_id = ? OR item_id IS NULL)");
  for (const part of shortRuns(text)) run.run(sha(part), itemId);
}

/** Items whose passages say a guest wrote them: losing a fingerprint can change any of them. */
const markedItems = (db: Db): string[] => (db.prepare('SELECT DISTINCT item_id FROM doc_blocks WHERE guest_shares IS NOT NULL').all() as unknown as Array<{ item_id: string }>).map((r) => r.item_id);

/** Changes whenever something stops being marked as a guest's (a split range covers fewer clocks): "Treat as mine" compares it to tell whether it loosened anything. */
export function guestMarkSignature(db: Db): string {
  const count = (sql: string): string => String((db.prepare(sql).get() as { n: number | bigint }).n);
  return [
    'SELECT COALESCE(SUM(clock_to - clock_from), 0) AS n FROM guest_ranges',
    'SELECT COUNT(*) AS n FROM guest_prints',
    'SELECT COUNT(*) AS n FROM doc_blocks WHERE guest_shares IS NOT NULL',
    'SELECT COUNT(*) AS n FROM items WHERE title_guest_id IS NOT NULL',
    ...['item_properties', 'attachments', 'derived_artifacts', 'task_completions', 'tags', 'collections'].map((table) => `SELECT COUNT(*) AS n FROM ${table} WHERE guest_id IS NOT NULL`),
  ].map(count).join(':');
}

/** The owner takes content as their own: its ranges, fingerprints and columns are removed. False when there is no such thing. Call inside a transaction. */
export function treatAsMine(db: Db, target: MineTarget): boolean {
  if (target.kind === 'tag' || target.kind === 'notebook') {
    const table = target.kind === 'tag' ? 'tags' : 'collections';
    const id = target.kind === 'tag' ? target.tagId : target.notebookId;
    const row = db.prepare(`SELECT name FROM ${table} WHERE id = ?`).get(id) as { name: string } | undefined;
    if (row === undefined) return false;
    db.prepare(`UPDATE ${table} SET guest_id = NULL, guest_shares = NULL WHERE id = ?`).run(id);
    db.prepare('DELETE FROM guest_prints WHERE doc_id = ?').run(`${table}:${id}`);
    forgetText(db, null, row.name);
    for (const itemId of markedItems(db)) reclassifyItem(db, itemId);
    return true;
  }
  const { itemId } = target;
  const item = db.prepare('SELECT title FROM items WHERE id = ?').get(itemId) as { title: string } | undefined;
  if (item === undefined) return false;
  const blockId = target.kind === 'block' ? target.blockId : undefined;
  const rows = db.prepare(`SELECT ordinal, block_id, text FROM doc_blocks WHERE item_id = ?${blockId === undefined ? '' : ' AND block_id = ?'}`)
    .all(...(blockId === undefined ? [itemId] : [itemId, blockId])) as unknown as Array<{ ordinal: number; block_id: string; text: string }>;
  if (blockId !== undefined && rows.length === 0) return false;
  for (const row of rows) forgetText(db, itemId, row.text);
  if (blockId === undefined) {
    db.prepare('DELETE FROM guest_ranges WHERE item_id = ?').run(itemId);
    forgetText(db, itemId, item.title);
    db.prepare('DELETE FROM guest_prints WHERE item_id = ?').run(itemId);
    db.prepare('UPDATE items SET title_guest_id = NULL, title_guest_shares = NULL WHERE id = ?').run(itemId);
    for (const table of ['item_properties', 'attachments', 'derived_artifacts']) db.prepare(`UPDATE ${table} SET guest_id = NULL, guest_shares = NULL WHERE item_id = ?`).run(itemId);
    db.prepare('UPDATE task_completions SET guest_id = NULL WHERE task_id = ?').run(itemId);
  } else {
    const docs = itemDocs(db, itemId);
    for (const d of docs) {
      const blocks = d.kind === 'pdf-annotations' ? annotationBlocks(d.doc) : d.docId === canvasDocId(itemId) ? canvasBlocks(d.doc) : noteBlocks(d.doc);
      for (const seg of blocks.get(blockId) ?? []) {
        clearSpan(db, d.docId, seg.client, seg.clock, seg.clock + clocksOf(seg));
        forgetText(db, itemId, seg.text);
        if (seg.bytes !== undefined) db.prepare("DELETE FROM guest_prints WHERE kind = 'stroke' AND hash = ?").run(sha(seg.bytes));
      }
      d.doc.destroy();
    }
    for (const row of rows) {
      if (row.ordinal >= PROPERTY_ORDINAL_BASE) db.prepare('UPDATE item_properties SET guest_id = NULL, guest_shares = NULL WHERE item_id = ? AND property_id = ?').run(itemId, blockId);
      else if (row.ordinal >= DERIVED_ORDINAL_BASE && row.ordinal < ANNOTATION_ORDINAL_BASE) db.prepare('UPDATE derived_artifacts SET guest_id = NULL, guest_shares = NULL WHERE item_id = ? AND id = ?').run(itemId, artifactOf(blockId));
    }
  }
  for (const id of new Set([itemId, ...markedItems(db)])) reclassifyItem(db, id);
  return true;
}
