import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import type { WriteStream } from 'node:fs';
import { once } from 'node:events';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { noteStateToMarkdown } from '@dude-devtools/savesphere-doc';
import { SAVESPHERE_DECK_EXPORT_CARDS_MAX } from '@dude-devtools/contracts/hub';
import type { SaveSphereDeckExportFormat } from '@dude-devtools/contracts/hub';
import { createScheduler, splitSections } from '@dude-devtools/savesphere-srs';
import type { CardKind, CardState, CardStateName, LogEntry } from '@dude-devtools/savesphere-srs';
import { buildCollectionRows, buildLegacyMediaMapJson } from '@dude-devtools/savesphere-srs/anki';
import type { AnkiCollectionRows, ExportNoteInput } from '@dude-devtools/savesphere-srs/anki';
import type { BlobStore } from '../../../blobs/blob-store.js';
import { SaveSphereError, auditEvent, commit, iso } from '../../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../../context.js';
import type { DocStore } from '../../docs/doc-store.js';
import { ZipOutError, createZipOut } from './apkg-zip-out.js';
import { ownerTitleOf } from '../../links-service.js';

/**
 * The deck exporter (32-SS5, Milestone 1019, PD-250 "Anki export"). A deck, its sub-collections (the recursive scope of `cards-service.ts`) or every deck exports to:
 *
 * - `apkg`: the legacy Anki package (`collection.anki2`, schema 11, which Anki desktop, AnkiDroid and the importer still open; the `media` JSON map; the media files named by their index). Basic, reversed (ONE note, two
 *   cards) and cloze notes, the FSRS state of each card and the LIVE review history as revlog (an undone review is cancelled by `buildCollectionRows`). Media are the attachments a card's Markdown links to
 *   (`[image: name](/api/v1/savesphere/blobs/<sha256>)`, `[audio: ...]`), streamed from the blob store into the zip (`apkg-zip-out.ts`, bounded memory, no ZIP64);
 * - `markdown`: a plain list (`# deck`, then `- front :: back`; `:::` for a reversed card, a small block for a multi-line card, tags as `#tag`), no Anki HTML, media links reduced to their label;
 * - `csv`: `front,back,deck,tags`, RFC 4180 (CRLF rows) with the formula-injection defence: a cell that begins with `=`, `+`, `-`, `@`, a tab or a CR is prefixed with a single quote.
 *
 * A trashed item, a trashed collection and a vault item are never exported (a vault item has no `items` row); the exporter reads cards, their sides, tags and review log and nothing else of the owner's data. Deck names
 * are untrusted text: control characters are removed and `::` (the Anki separator) is never produced inside one name. More than `SAVESPHERE_DECK_EXPORT_CARDS_MAX` cards, or a package that would need ZIP64, is refused as
 * `limit-exceeded`; an unknown or trashed collection is `not-found`. The finished file is a temp file under `dir` (the route streams it and then calls `release`); files older than a day are swept when the exporter is made.
 * The audit row `savesphere.deck-exported` carries ids, the format and counts only: never a deck name or a card text.
 *
 * A real Anki and AnkiDroid open of the package is an owed live pass; the round trip through the importer's reader is specced in `deck-export.spec.ts`.
 */
export interface DeckExportCounts { decks: number; notes: number; cards: number; reviews: number; media: number }
export interface DeckExportResult {
  /** The temp file (absolute, under the exporter's directory). */
  file: string;
  fileName: string;
  mediaType: string;
  bytes: number;
  counts: DeckExportCounts;
}
export interface DeckExportInput {
  /** The deck (or any collection) to export with its sub-collections; `null` exports every deck. */
  deckId: string | null;
  format: SaveSphereDeckExportFormat;
  actor: SaveSphereActor;
  signal?: AbortSignal;
}
export interface DeckExporter {
  exportDeck(input: DeckExportInput): Promise<DeckExportResult>;
  /** Deletes a finished export file (only inside the exporter's directory). */
  release(file: string): void;
}
export interface DeckExporterDeps {
  ctx: SaveSphereContext;
  docs: Pick<DocStore, 'getState'>;
  blobs: Pick<BlobStore, 'open' | 'stat'>;
  /** The scratch directory (created on demand, mode 0700). */
  dir: string;
  /** A LOWER card ceiling (specs); never above `SAVESPHERE_DECK_EXPORT_CARDS_MAX`. */
  cardsMax?: number;
}

const REVIEWS_MAX = 1_000_000;
const MEDIA_MAX = 10_000;
const SWEEP_AFTER_MS = 86_400_000;
const YIELD_EVERY = 200;
const COLLECTION_DEPTH_MAX = 32;
const MEDIA_LINK = /\[(image|audio): ([^\]\n]{0,300})\]\(\/api\/v1\/savesphere\/blobs\/([0-9a-f]{64})(?:\?[^)\s]*)?\)/g;
const EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/avif': 'avif', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'audio/wav': 'wav',
  'audio/x-wav': 'wav', 'audio/webm': 'webm', 'audio/flac': 'flac', 'audio/aac': 'aac',
};
const FORMATS: Readonly<Record<SaveSphereDeckExportFormat, { ext: string; mediaType: string }>> = {
  apkg: { ext: 'apkg', mediaType: 'application/octet-stream' },
  markdown: { ext: 'md', mediaType: 'text/markdown; charset=utf-8' },
  csv: { ext: 'csv', mediaType: 'text/csv; charset=utf-8' },
};

const SCOPE_CTE = (seed: string): string => `WITH RECURSIVE sub(id) AS (
  SELECT id FROM collections WHERE ${seed} AND trashed_at IS NULL
  UNION SELECT c.id FROM collections c JOIN sub ON c.parent_id = sub.id WHERE c.trashed_at IS NULL)`;

interface CardRow {
  item_id: string; ordinal: number; kind: string; due: string; stability: number; difficulty: number; elapsed_days: number; scheduled_days: number; learning_step: number; reps: number; lapses: number;
  state: string; last_review: string | null; title: string;
}
interface ReviewRow { id: string; ordinal: number; kind: string; rating: number | null; reviewed_at: string; duration_ms: number; target_id: string | null }

const stateOf = (row: CardRow): CardState => ({
  due: row.due, stability: row.stability, difficulty: row.difficulty, elapsedDays: row.elapsed_days, scheduledDays: row.scheduled_days, learningStep: row.learning_step, reps: row.reps, lapses: row.lapses,
  state: row.state as CardStateName, ...(row.last_review === null ? {} : { lastReview: row.last_review }),
});

// ---------------------------------------------------------------------------------------------------------------------------------- names

/** One deck path component: no control characters, no `::` (Anki's separator), trimmed and bounded. */
export function cleanDeckName(name: string): string {
  let text = name.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ');
  while (text.includes('::')) text = text.split('::').join(':');
  text = text.replace(/^[:\s]+|[:\s]+$/g, '').slice(0, 120).trim();
  return text === '' ? 'Untitled' : text;
}

/** A file name that is safe on every system and as an Anki media name: no separators, brackets, quotes or control characters, never hidden, bounded. */
export function safeMediaName(name: string, mediaType: string | undefined): string {
  let text = name.replace(/[\u0000-\u001f\u007f-\u009f\\/:*?"<>|[\]{}]/g, '_').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 100).trim();
  if (text === '') text = 'media';
  const extension = mediaType === undefined ? undefined : EXTENSIONS[mediaType.toLowerCase().split(';')[0]!.trim()];
  if (extension !== undefined && !/\.[A-Za-z0-9]{1,8}$/.test(text)) text = `${text}.${extension}`;
  return text;
}

const slugOf = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10).replace(/-/g, '');

// ---------------------------------------------------------------------------------------------------------------------------------- text formats

/** A heading marker at the start of a line in card text would break the list: escape it. */
const guardLines = (text: string): string => text.split('\n').map((line) => (/^\s*#/.test(line) ? `\\${line.trimStart()}` : line)).join('\n');
const oneLine = (text: string): string => text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
const tagText = (tags: readonly string[]): string => tags.map((tag) => `#${oneLine(tag).replace(/^#+/, '').split(' ').join('_')}`).filter((tag) => tag.length > 1).join(' ');

/** RFC 4180 with the formula-injection defence: a leading `=`, `+`, `-`, `@`, tab or CR gets a single quote in front, before the cell is quoted. */
export function csvCell(text: string): string {
  const guarded = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(guarded) ? `"${guarded.split('"').join('""')}"` : guarded;
}
const csvRow = (cells: readonly string[]): string => `${cells.map(csvCell).join(',')}\r\n`;

/** The list entry of one note. `::` is the single-line form (`:::` when the card also asks in reverse: the Obsidian spaced repetition plugin's convention); a multi-line card is a small indented block. */
function markdownEntry(note: ExportNoteInput): string {
  const tags = tagText(note.tags);
  const front = guardLines(note.front);
  const back = guardLines(note.back);
  if (!front.includes('\n') && !back.includes('\n')) {
    const separator = note.kind === 'reversed' ? ' ::: ' : ' :: ';
    return `- ${front}${back === '' ? '' : `${separator}${back}`}${tags === '' ? '' : ` ${tags}`}\n`;
  }
  const indent = (text: string): string => text.split('\n').map((line) => `  ${line}`).join('\n');
  return `- **Front**${note.kind === 'reversed' ? ' (and reversed)' : ''}\n${indent(front)}\n${back === '' ? '' : `  **Back**\n${indent(back)}\n`}${tags === '' ? '' : `  ${tags}\n`}`;
}

class FileOut {
  private readonly stream: WriteStream;
  private failure: unknown;
  constructor(readonly file: string) {
    this.stream = createWriteStream(file, { flags: 'wx', mode: 0o600 });
    this.stream.on('error', (error) => { this.failure ??= error; });
  }
  async write(text: string): Promise<void> {
    if (this.failure !== undefined) throw this.failure;
    if (!this.stream.write(text, 'utf8')) await once(this.stream, 'drain');
  }
  async end(): Promise<number> {
    if (!this.stream.closed) { const closed = once(this.stream, 'close').catch(() => undefined); this.stream.end(); await closed; }
    if (this.failure !== undefined) throw this.failure;
    return statSync(this.file).size;
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------- the legacy collection

const NOTES_DDL = 'create table notes (id integer primary key, guid text not null, mid integer not null, mod integer not null, usn integer not null, tags text not null, flds text not null, sfld integer not null, csum integer not null, flags integer not null, data text not null)';
const CARDS_DDL = 'create table cards (id integer primary key, nid integer not null, did integer not null, ord integer not null, mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null, ivl integer not null, factor integer not null, reps integer not null, lapses integer not null, left integer not null, odue integer not null, odid integer not null, flags integer not null, data text not null)';
const REVLOG_DDL = 'create table revlog (id integer primary key, cid integer not null, usn integer not null, ease integer not null, ivl integer not null, lastIvl integer not null, factor integer not null, time integer not null, type integer not null)';
const COL_DDL = 'create table col (id integer primary key, crt integer not null, mod integer not null, scm integer not null, ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null, models text not null, decks text not null, dconf text not null, tags text not null)';
const GRAVES_DDL = 'create table graves (usn integer not null, oid integer not null, type integer not null)';
const INDEXES = 'create index ix_notes_usn on notes (usn); create index ix_cards_usn on cards (usn); create index ix_revlog_usn on revlog (usn); create index ix_cards_nid on cards (nid); create index ix_cards_sched on cards (did, queue, due); create index ix_revlog_cid on revlog (cid); create index ix_notes_csum on notes (csum)';
const FIELD_SEPARATOR = '\x1f';

/** Writes the row sets as a legacy (schema 11) `collection.anki2` at `file`. */
function writeLegacyCollection(file: string, rows: AnkiCollectionRows): void {
  const db = new DatabaseSync(file);
  try {
    db.exec('pragma journal_mode=delete');
    for (const ddl of [COL_DDL, NOTES_DDL, CARDS_DDL, REVLOG_DDL, GRAVES_DDL]) db.exec(ddl);
    db.exec('begin');
    const modMs = rows.mod * 1000;
    db.prepare('insert into col values (1,?,?,?,11,0,0,0,?,?,?,?,?)').run(rows.crt, modMs, modMs, rows.json.conf, rows.json.models, rows.json.decks, rows.json.dconf, rows.json.tags);
    const insertNote = db.prepare('insert into notes values (?,?,?,?,-1,?,?,?,?,0,?)');
    for (const note of rows.notes) insertNote.run(note.id, note.guid, note.mid, note.mod, note.tags, note.fields.join(FIELD_SEPARATOR), note.sfld, note.csum, '');
    const insertCard = db.prepare('insert into cards values (?,?,?,?,?,-1,?,?,?,?,?,?,?,0,0,?,0,?)');
    for (const card of rows.cards) insertCard.run(card.id, card.nid, card.did, card.ord, rows.mod, card.type, card.queue, card.due, card.ivl, card.factor, card.reps, card.lapses, card.odid, '');
    const insertReview = db.prepare('insert into revlog values (?,?,-1,?,?,?,?,?,?)');
    for (const review of rows.revlog) insertReview.run(review.id, review.cid, review.ease, review.ivl, review.lastIvl, review.factor, review.time, review.type);
    db.exec('commit');
    db.exec(INDEXES);
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------- the exporter

interface MediaEntry { sha256: string; name: string }
interface Collected { notes: ExportNoteInput[]; log: LogEntry[]; media: MediaEntry[]; cards: number; reviews: number }

const tick = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });

export function createDeckExporter(deps: DeckExporterDeps): DeckExporter {
  const { ctx, docs, blobs } = deps;
  const dir = path.resolve(deps.dir);
  const db = ctx.db;
  const scheduler = createScheduler();
  const cardsMax = Math.min(deps.cardsMax ?? SAVESPHERE_DECK_EXPORT_CARDS_MAX, SAVESPHERE_DECK_EXPORT_CARDS_MAX);

  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Leftovers of an export that died (a crash, a client that never fetched): anything of ours older than a day goes.
  for (const name of readdirSync(dir)) {
    if (!/^(deck|scratch)-/.test(name)) continue;
    try { if (Date.now() - statSync(path.join(dir, name)).mtimeMs > SWEEP_AFTER_MS) rmSync(path.join(dir, name), { force: true }); } catch { /* a file that vanished or is busy stays for the next sweep */ }
  }

  const release = (file: string): void => {
    const resolved = path.resolve(file);
    if (path.dirname(resolved) === dir) rmSync(resolved, { force: true });
  };

  function requireCollection(id: string): string {
    const row = db.prepare('SELECT name FROM collections WHERE id = ? AND trashed_at IS NULL').get(id) as { name: string } | undefined;
    if (row === undefined) throw new SaveSphereError('not-found', 'That deck does not exist.');
    return row.name;
  }

  /** The deck path of every live collection (`Parent::Child`), cleaned. */
  function collectionPaths(): Map<string, string> {
    const rows = db.prepare('SELECT id, name, parent_id FROM collections WHERE trashed_at IS NULL').all() as unknown as Array<{ id: string; name: string; parent_id: string | null }>;
    const byId = new Map(rows.map((row) => [row.id, row] as const));
    const paths = new Map<string, string>();
    for (const row of rows) {
      const parts: string[] = [];
      let at: typeof row | undefined = row;
      for (let depth = 0; at !== undefined && depth < COLLECTION_DEPTH_MAX; depth++) {
        parts.unshift(cleanDeckName(at.name));
        at = at.parent_id === null ? undefined : byId.get(at.parent_id);
      }
      paths.set(row.id, parts.join('::'));
    }
    return paths;
  }

  function cardRows(seed: string, params: string[]): CardRow[] {
    const scope = SCOPE_CTE(seed);
    const members = 'SELECT m.item_id FROM collection_members m WHERE m.collection_id IN (SELECT id FROM sub)';
    const total = (db.prepare(`${scope} SELECT COUNT(*) AS n FROM card_state s JOIN items i ON i.id = s.item_id WHERE i.trashed_at IS NULL AND s.item_id IN (${members})`).get(...params) as { n: number }).n;
    if (total > cardsMax) throw new SaveSphereError('limit-exceeded', `An export holds at most ${cardsMax} cards; this one has ${total}. Export a smaller deck.`);
    return db.prepare(
      `${scope} SELECT s.item_id, s.ordinal, s.kind, s.due, s.stability, s.difficulty, s.elapsed_days, s.scheduled_days, s.learning_step, s.reps, s.lapses, s.state, s.last_review, i.title
         FROM card_state s JOIN items i ON i.id = s.item_id WHERE i.trashed_at IS NULL AND s.item_id IN (${members}) ORDER BY s.item_id, s.ordinal`,
    ).all(...params) as unknown as CardRow[];
  }

  function membershipsOf(seed: string, params: string[]): Map<string, string[]> {
    const rows = db.prepare(
      `${SCOPE_CTE(seed)} SELECT m.item_id, m.collection_id FROM collection_members m JOIN items i ON i.id = m.item_id AND i.trashed_at IS NULL WHERE m.collection_id IN (SELECT id FROM sub)`,
    ).all(...params) as unknown as Array<{ item_id: string; collection_id: string }>;
    const byItem = new Map<string, string[]>();
    for (const row of rows) { const held = byItem.get(row.item_id); if (held === undefined) byItem.set(row.item_id, [row.collection_id]); else held.push(row.collection_id); }
    return byItem;
  }

  const tagStatement = db.prepare('SELECT t.name AS name FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = ? ORDER BY t.name');
  const reviewStatement = db.prepare('SELECT id, ordinal, kind, rating, reviewed_at, duration_ms, target_id FROM card_reviews WHERE item_id = ? ORDER BY reviewed_at, id');
  const attachmentStatement = db.prepare('SELECT name, media_type FROM attachments WHERE blob_sha256 = ? ORDER BY (item_id = ?) DESC, created_at, id LIMIT 1');

  function sidesOf(itemId: string, title: string, kind: CardKind): { front: string; back: string } {
    try {
      // The Markdown copy marks every block with ` ^<block id>`; the card sections are the text without those marks.
      const body = noteStateToMarkdown(docs.getState(itemId).state, { titleOf: ownerTitleOf(db) }).replace(/ \^[A-Za-z0-9_-]+$/gm, '');
      const sections = splitSections(body);
      if (kind === 'cloze') {
        const front = sections.front ?? (sections.back === undefined ? body.trim() : '');
        return { front: front === '' ? title : front, back: sections.back ?? '' };
      }
      return { front: sections.front === undefined || sections.front === '' ? title : sections.front, back: sections.back ?? '' };
    } catch { return { front: title, back: '' }; /* an unreadable body shows the title */ }
  }

  /** The media a text links to, resolved once per package: index, unique file name, and only for a blob that is stored. */
  function mediaRegistry(): { media: MediaEntry[]; resolve(text: string, itemId: string): Promise<string> } {
    const media: MediaEntry[] = [];
    const bySha = new Map<string, number | null>();
    const used = new Set<string>();
    const resolveOne = async (sha256: string, itemId: string): Promise<number | null> => {
      const known = bySha.get(sha256);
      if (known !== undefined) return known;
      let index: number | null = null;
      if ((await blobs.stat(sha256)) !== null) {
        const attachment = attachmentStatement.get(sha256, itemId) as { name: string; media_type: string } | undefined;
        let name = safeMediaName(attachment?.name ?? sha256.slice(0, 12), attachment?.media_type);
        if (used.has(name.toLowerCase())) {
          const dot = name.lastIndexOf('.');
          const stem = dot > 0 ? name.slice(0, dot) : name;
          const ext = dot > 0 ? name.slice(dot) : '';
          for (let n = 2; used.has(name.toLowerCase()); n++) name = `${stem}-${n}${ext}`;
        }
        if (media.length >= MEDIA_MAX) throw new SaveSphereError('limit-exceeded', `An export holds at most ${MEDIA_MAX} media files.`);
        used.add(name.toLowerCase());
        index = media.push({ sha256, name }) - 1;
      }
      bySha.set(sha256, index);
      return index;
    };
    return {
      media,
      async resolve(text, itemId) {
        if (!text.includes('/api/v1/savesphere/blobs/')) return text;
        for (const match of text.matchAll(MEDIA_LINK)) await resolveOne(match[3]!, itemId);
        return text.replace(MEDIA_LINK, (_whole, kind: string, label: string, sha256: string) => {
          const index = bySha.get(sha256);
          return index === null || index === undefined ? `[${kind}: ${label}]` : `[${kind}: ${(media[index] as MediaEntry).name}](media:${index})`;
        });
      },
    };
  }

  /** Reads the cards of the scope into export notes: deck path, sides, tags, FSRS state and the review log. */
  async function collect(rows: CardRow[], memberships: Map<string, string[]>, paths: Map<string, string>, withMedia: boolean, signal: AbortSignal | undefined): Promise<Collected> {
    const registry = mediaRegistry();
    const notes: ExportNoteInput[] = [];
    const log: LogEntry[] = [];
    const placeholder = scheduler.newCardState(iso(ctx.now()));
    let reviews = 0;
    let at = 0;
    while (at < rows.length) {
      const first = rows[at] as CardRow;
      let end = at;
      while (end < rows.length && (rows[end] as CardRow).item_id === first.item_id) end++;
      const group = rows.slice(at, end);
      at = end;
      if ((notes.length + 1) % YIELD_EVERY === 0) { await tick(); }
      if (signal?.aborted === true) throw new SaveSphereError('invalid', 'The export was cancelled.');

      const kind: CardKind = first.kind === 'reversed' || first.kind === 'cloze' ? first.kind : 'basic';
      const deck = (memberships.get(first.item_id) ?? []).map((id) => paths.get(id)).filter((p): p is string => p !== undefined).sort()[0] ?? 'Default';
      const sides = sidesOf(first.item_id, first.title, kind);
      const front = withMedia ? await registry.resolve(sides.front, first.item_id) : sides.front.replace(MEDIA_LINK, '[$1: $2]');
      const back = withMedia ? await registry.resolve(sides.back, first.item_id) : sides.back.replace(MEDIA_LINK, '[$1: $2]');
      const tags = (tagStatement.all(first.item_id) as unknown as Array<{ name: string }>).map((row) => row.name);
      notes.push({
        id: first.item_id, kind, front, back, tags, deck,
        cards: group.map((row) => ({ id: `${first.item_id}:${row.ordinal}`, ordinal: row.ordinal, state: stateOf(row) })),
      });
      if (withMedia) {
        const live = new Set(group.map((row) => row.ordinal));
        for (const row of reviewStatement.all(first.item_id) as unknown as ReviewRow[]) {
          if (!live.has(row.ordinal)) continue;
          if (++reviews > REVIEWS_MAX) throw new SaveSphereError('limit-exceeded', 'This deck has too many reviews to export.');
          const cardId = `${first.item_id}:${row.ordinal}`;
          log.push(row.kind === 'undo' && row.target_id !== null
            ? { id: row.id, cardId, kind: 'undo', targetId: row.target_id, at: row.reviewed_at }
            : { id: row.id, cardId, kind: 'review', rating: row.rating as 1 | 2 | 3 | 4, at: row.reviewed_at, durationMs: row.duration_ms, stateBefore: placeholder });
        }
      }
    }
    notes.sort((a, b) => (a.deck < b.deck ? -1 : a.deck > b.deck ? 1 : 0));
    return { notes, log, media: registry.media, cards: rows.length, reviews };
  }

  async function writeApkg(file: string, collected: Collected, nowMs: number, signal: AbortSignal | undefined): Promise<{ bytes: number; reviews: number }> {
    const rows = buildCollectionRows({ notes: collected.notes, log: collected.log, now: new Date(nowMs), sha1: (bytes) => createHash('sha1').update(bytes).digest(), mediaName: (index) => collected.media[index]?.name });
    const scratch = path.join(dir, `scratch-${randomUUID()}.db`);
    const zip = createZipOut(file, { now: nowMs });
    try {
      writeLegacyCollection(scratch, rows);
      await zip.addStream('collection.anki2', createReadStream(scratch), 8, signal);
      for (const [index, entry] of collected.media.entries()) await zip.addStream(String(index), await blobs.open(entry.sha256), 0, signal);
      await zip.addBuffer('media', Buffer.from(buildLegacyMediaMapJson(collected.media.map((entry) => entry.name))), 8);
      return { bytes: await zip.finish(), reviews: rows.revlog.length };
    } catch (error) {
      await zip.abort();
      if (error instanceof ZipOutError && error.code === 'zip64-required') throw new SaveSphereError('limit-exceeded', 'This deck is too large to export as one Anki package. Export a smaller deck.');
      throw error;
    } finally {
      rmSync(scratch, { force: true });
    }
  }

  async function writeMarkdown(file: string, notes: readonly ExportNoteInput[]): Promise<number> {
    const out = new FileOut(file);
    try {
      let deck: string | undefined;
      for (const note of notes) {
        if (note.deck !== deck) { await out.write(`${deck === undefined ? '' : '\n'}# ${oneLine(note.deck)}\n\n`); deck = note.deck; }
        await out.write(markdownEntry(note));
      }
      return await out.end();
    } catch (error) { await out.end().catch(() => 0); throw error; }
  }

  async function writeCsv(file: string, notes: readonly ExportNoteInput[]): Promise<number> {
    const out = new FileOut(file);
    try {
      await out.write(csvRow(['front', 'back', 'deck', 'tags']));
      for (const note of notes) await out.write(csvRow([note.front, note.back, note.deck, note.tags.map((tag) => oneLine(tag).split(' ').join('_')).join(' ')]));
      return await out.end();
    } catch (error) { await out.end().catch(() => 0); throw error; }
  }

  async function exportDeck(input: DeckExportInput): Promise<DeckExportResult> {
    const { deckId, format, signal } = input;
    const rootName = deckId === null ? null : requireCollection(deckId);
    const seed = deckId === null ? 'is_deck = 1' : 'id = ?';
    const params = deckId === null ? [] : [deckId];
    const rows = cardRows(seed, params);
    const collected = await collect(rows, membershipsOf(seed, params), collectionPaths(), format === 'apkg', signal);
    const nowMs = ctx.now();
    const { ext, mediaType } = FORMATS[format];
    const file = path.join(dir, `deck-${randomUUID()}.${ext}`);
    try {
      let bytes: number;
      let reviews = 0;
      if (format === 'apkg') ({ bytes, reviews } = await writeApkg(file, collected, nowMs, signal));
      else bytes = format === 'markdown' ? await writeMarkdown(file, collected.notes) : await writeCsv(file, collected.notes);
      const counts: DeckExportCounts = { decks: new Set(collected.notes.map((note) => note.deck)).size, notes: collected.notes.length, cards: collected.cards, reviews, media: format === 'apkg' ? collected.media.length : 0 };
      commit(ctx, () => auditEvent(ctx, {
        event: 'savesphere.deck-exported', actor: input.actor, at: nowMs, dedupeKey: `deck.exported:${ctx.newId()}`,
        detail: { deckId: deckId ?? 'all', format, ...counts, bytes },
      }));
      const slug = rootName === null ? 'all-decks' : slugOf(rootName) || 'deck';
      return { file, fileName: `dude-${slug}-${dayOf(nowMs)}.${ext}`, mediaType, bytes, counts };
    } catch (error) {
      rmSync(file, { force: true });
      throw error;
    }
  }

  return { exportDeck, release };
}
