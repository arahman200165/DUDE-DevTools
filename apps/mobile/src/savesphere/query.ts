import { isItemBaseKind, normalizeTagName } from '@dude-devtools/savesphere/item';
import { HIGHLIGHT_CLOSE, HIGHLIGHT_OPEN, parseHighlighted, toFtsQuery } from '@dude-devtools/savesphere/fts-query';
import type { SqlConnection, SqlValue } from '../storage/sql';
import type { ItemRow } from './context';
import { ITEM_COLUMNS, hydrateItems } from './context';
import { ReplicaError } from './types';
import type { ItemFilter, ReplicaBookmark, ReplicaItem, SearchHit, SearchOptions, SearchPage } from './types';

/**
 * Reads over the replica: the list with its filters, FTS5 search over passages and titles (the 869 conventions: `toFtsQuery` quotes every term, BM25 with a
 * title hit counted double, structured highlights from `parseHighlighted`, never markup), backlinks, collections and tags. Everything here answers from this
 * device alone.
 */

export const LIST_DEFAULT_LIMIT = 50;
export const LIST_MAX_LIMIT = 500;
export const SEARCH_DEFAULT_LIMIT = 20;
export const SEARCH_MAX_LIMIT = 50;
export const SEARCH_MAX_OFFSET = 500;
export const SEARCH_QUERY_MAX = 256;
export const SEARCH_TITLE_BOOST = 2;
const SNIPPET_TOKENS = 20;
const ELLIPSIS = '…';
/** Rows the FTS scan keeps before grouping by item (a replica is one person's library, so this is generous). */
const SEARCH_ROW_CAP = 5000;

const clamp = (value: number | undefined, fallback: number, max: number): number => {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1) throw new ReplicaError('invalid', 'The limit must be a positive whole number.');
  return Math.min(value, max);
};

const descendantsCte = (): string => `WITH RECURSIVE tree(id) AS (SELECT ? UNION SELECT c.collection_id FROM collections c JOIN tree t ON c.parent_id = t.id)`;

interface Where {
  sql: string;
  params: SqlValue[];
  /** The WITH clause that must precede the statement, when a filter needs one. */
  with: string;
  withParams: SqlValue[];
}

function itemWhere(f: Pick<ItemFilter, 'collectionId' | 'includeDescendants' | 'tag' | 'type' | 'archived' | 'trashed'> & { needsReview?: boolean; pinned?: boolean; from?: string; to?: string; dateField?: 'updated' | 'created' }, defaults: { archived: boolean | 'any' }): Where {
  const parts: string[] = [];
  const params: SqlValue[] = [];
  let withClause = '';
  const withParams: SqlValue[] = [];
  if (f.type !== undefined) {
    if (!isItemBaseKind(f.type)) throw new ReplicaError('vault-type', 'Only notes, files, bookmarks, canvases and the other base kinds exist on a replica.');
    parts.push('i.type = ?'); params.push(f.type);
  }
  const trashed = f.trashed ?? false;
  if (trashed === true) parts.push('i.trashed_at IS NOT NULL'); else if (trashed === false) parts.push('i.trashed_at IS NULL');
  const archived = f.archived ?? defaults.archived;
  if (archived === true) parts.push('i.archived = 1'); else if (archived === false) parts.push('i.archived = 0');
  if (f.pinned !== undefined) parts.push(f.pinned ? 'i.pinned = 1' : 'i.pinned = 0');
  if (f.needsReview !== undefined) parts.push(f.needsReview ? 'i.needs_review = 1' : 'i.needs_review = 0');
  if (f.tag !== undefined) {
    const name = normalizeTagName(f.tag);
    if (name === null) parts.push('0');
    else { parts.push('EXISTS (SELECT 1 FROM item_tags t WHERE t.item_id = i.item_id AND t.name = ?)'); params.push(name); }
  }
  if (f.collectionId !== undefined) {
    if (f.includeDescendants === true) {
      withClause = descendantsCte();
      withParams.push(f.collectionId);
      parts.push('EXISTS (SELECT 1 FROM item_collections m WHERE m.item_id = i.item_id AND m.collection_id IN (SELECT id FROM tree))');
    } else {
      parts.push('EXISTS (SELECT 1 FROM item_collections m WHERE m.item_id = i.item_id AND m.collection_id = ?)'); params.push(f.collectionId);
    }
  }
  const dateColumn = f.dateField === 'created' ? 'i.created_at' : 'i.updated_at';
  if (f.from !== undefined) { parts.push(`${dateColumn} >= ?`); params.push(f.from); }
  if (f.to !== undefined) { parts.push(`${dateColumn} <= ?`); params.push(f.to); }
  return { sql: parts.length === 0 ? '1 = 1' : parts.join(' AND '), params, with: withClause, withParams };
}

/** The list: archived and trashed items are hidden unless asked for. Default order is newest update first. */
export async function listItems(db: SqlConnection, filter: ItemFilter = {}): Promise<ReplicaItem[]> {
  const where = itemWhere(filter, { archived: false });
  const limit = clamp(filter.limit, LIST_DEFAULT_LIMIT, LIST_MAX_LIMIT);
  const offset = filter.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0) throw new ReplicaError('invalid', 'The offset must be a whole number of 0 or more.');
  const sort = filter.sort ?? 'updated';
  const direction = (filter.direction ?? (sort === 'title' ? 'asc' : 'desc')) === 'asc' ? 'ASC' : 'DESC';
  const column = sort === 'created' ? 'i.created_at' : sort === 'title' ? 'i.title COLLATE NOCASE' : sort === 'trashed' ? 'i.trashed_at' : 'i.updated_at';
  const rows = await db.all<ItemRow>(
    `${where.with} SELECT ${ITEM_COLUMNS} FROM items i WHERE ${where.sql} ORDER BY ${column} ${direction}, i.item_id ${direction} LIMIT ? OFFSET ?`,
    ...where.withParams, ...where.params, limit, offset,
  );
  return hydrateItems(db, rows);
}

/** Conflict copies and items edited after they were deleted elsewhere (PD-160), trashed ones included. */
export function needsReview(db: SqlConnection, limit = LIST_DEFAULT_LIMIT): Promise<ReplicaItem[]> {
  return listItems(db, { needsReview: true, trashed: 'any', archived: 'any', limit });
}

interface Hit { itemId: string; score: number; passageId: number | null; linkId: number | null }

export async function searchItems(db: SqlConnection, q: string, options: SearchOptions = {}): Promise<SearchPage> {
  if (typeof q !== 'string' || q.length > SEARCH_QUERY_MAX) throw new ReplicaError('invalid', 'The search text is missing or too long.');
  const limit = clamp(options.limit, SEARCH_DEFAULT_LIMIT, SEARCH_MAX_LIMIT);
  const offset = options.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > SEARCH_MAX_OFFSET) throw new ReplicaError('invalid', `The offset must be between 0 and ${SEARCH_MAX_OFFSET}.`);
  const where = itemWhere(options, { archived: 'any' });
  const match = toFtsQuery(q);
  if (match === null) return { results: [], nextOffset: null };

  const best = new Map<string, Hit>();
  const take = (itemId: string, score: number, passageId: number | null, linkId: number | null = null): void => {
    const known = best.get(itemId);
    if (known === undefined || score < known.score) best.set(itemId, { itemId, score, passageId: passageId ?? known?.passageId ?? null, linkId: linkId ?? known?.linkId ?? null });
    else { known.passageId ??= passageId; known.linkId ??= linkId; }
  };
  for (const r of await db.all<{ item_id: string; score: number; pid: number }>(
    `${where.with} SELECT p.item_id AS item_id, bm25(passages_fts) AS score, p.id AS pid FROM passages_fts JOIN passages p ON p.id = passages_fts.rowid
      JOIN items i ON i.item_id = p.item_id WHERE passages_fts MATCH ? AND ${where.sql} ORDER BY score LIMIT ${SEARCH_ROW_CAP}`,
    ...where.withParams, match, ...where.params,
  )) take(r.item_id, r.score, r.pid);
  for (const r of await db.all<{ item_id: string; score: number }>(
    `${where.with} SELECT i.item_id AS item_id, bm25(items_fts) * ${SEARCH_TITLE_BOOST} AS score FROM items_fts JOIN items i ON i.rid = items_fts.rowid
      WHERE items_fts MATCH ? AND ${where.sql} ORDER BY score LIMIT ${SEARCH_ROW_CAP}`,
    ...where.withParams, match, ...where.params,
  )) take(r.item_id, r.score, null);
  // A block's text and the titles it links to (Milestone 1080): a wikilink by ID stores no title, so no passage holds it.
  for (const r of await db.all<{ item_id: string; score: number; lid: number }>(
    `${where.with} SELECT t.item_id AS item_id, bm25(link_text_fts) AS score, t.id AS lid FROM link_text_fts JOIN link_text t ON t.id = link_text_fts.rowid
      JOIN items i ON i.item_id = t.item_id WHERE link_text_fts MATCH ? AND ${where.sql} ORDER BY score LIMIT ${SEARCH_ROW_CAP}`,
    ...where.withParams, match, ...where.params,
  )) take(r.item_id, r.score, null, r.lid);

  const ordered = [...best.values()].sort((a, b) => a.score - b.score || (a.itemId < b.itemId ? -1 : 1));
  const page = ordered.slice(offset, offset + limit);
  const rows = page.length === 0 ? [] : await db.all<ItemRow>(`SELECT ${ITEM_COLUMNS} FROM items i WHERE i.item_id IN (${page.map(() => '?').join(', ')})`, ...page.map((h) => h.itemId));
  const byId = new Map((await hydrateItems(db, rows)).map((it) => [it.id, it]));

  const results: SearchHit[] = [];
  for (const hit of page) {
    const item = byId.get(hit.itemId);
    if (item === undefined) continue;
    let snippet: SearchHit['snippet'] = null;
    if (hit.passageId !== null) {
      const row = await db.first<{ block_id: string; kind: string; attachment_id: string | null; s: string }>(
        `SELECT p.block_id AS block_id, p.kind AS kind, p.attachment_id AS attachment_id, snippet(passages_fts, 0, '${HIGHLIGHT_OPEN}', '${HIGHLIGHT_CLOSE}', '${ELLIPSIS}', ${SNIPPET_TOKENS}) AS s
         FROM passages_fts JOIN passages p ON p.id = passages_fts.rowid WHERE passages_fts MATCH ? AND passages_fts.rowid = CAST(? AS INTEGER)`,
        match, hit.passageId,
      );
      if (row !== null) {
        const parsed = parseHighlighted(row.s);
        snippet = { blockId: row.block_id, kind: row.kind, text: parsed.text, ranges: parsed.ranges, ...(row.attachment_id === null ? {} : { attachmentId: row.attachment_id }) };
      }
    } else if (hit.linkId !== null) {
      // A hit only through the linked-title index shows what matched there: the block's text or the title it links to.
      const row = await db.first<{ block_id: string; kind: string; s: string }>(
        `SELECT t.block_id AS block_id, COALESCE((SELECT p.kind FROM passages p WHERE p.item_id = t.item_id AND p.block_id = t.block_id LIMIT 1), 'paragraph') AS kind,
           snippet(link_text_fts, -1, '${HIGHLIGHT_OPEN}', '${HIGHLIGHT_CLOSE}', '${ELLIPSIS}', ${SNIPPET_TOKENS}) AS s
         FROM link_text_fts JOIN link_text t ON t.id = link_text_fts.rowid WHERE link_text_fts MATCH ? AND link_text_fts.rowid = CAST(? AS INTEGER)`,
        match, hit.linkId,
      );
      if (row !== null) {
        const parsed = parseHighlighted(row.s);
        snippet = { blockId: row.block_id, kind: row.kind, text: parsed.text, ranges: parsed.ranges };
      }
    }
    const rid = (await db.first<{ rid: number }>('SELECT rid FROM items WHERE item_id = ?', hit.itemId))?.rid;
    const title = rid === undefined ? null : await db.first<{ h: string }>(`SELECT highlight(items_fts, 0, '${HIGHLIGHT_OPEN}', '${HIGHLIGHT_CLOSE}') AS h FROM items_fts WHERE items_fts MATCH ? AND rowid = CAST(? AS INTEGER)`, match, rid);
    results.push({ item, score: hit.score, titleRanges: title === null ? [] : parseHighlighted(title.h).ranges, snippet });
  }
  return { results, nextOffset: offset + limit < ordered.length ? offset + limit : null };
}

export interface BacklinkRow {
  linkId: string;
  kind: string;
  source: string;
  label: string | null;
  fromItemId: string;
  fromTitle: string;
  fromTrashed: boolean;
  fromBlockId: string | null;
  toBlockId: string | null;
  createdAt: string;
}

/** Links that point at an item, from items on this device (links from trashed items hidden unless asked for); a Hub link and a locally derived twin count once. */
export async function backlinks(db: SqlConnection, itemId: string, options: { includeTrashed?: boolean } = {}): Promise<BacklinkRow[]> {
  const rows = await db.all<{ link_id: string; kind: string; source: string; label: string | null; from_item_id: string; title: string; trashed_at: string | null; from_block_id: string | null; to_block_id: string | null; created_at: string; local_derived: number }>(
    `SELECT l.link_id, l.kind, l.source, l.label, l.from_item_id, i.title, i.trashed_at, l.from_block_id, l.to_block_id, l.created_at, l.local_derived
      FROM links l JOIN items i ON i.item_id = l.from_item_id WHERE l.to_item_id = ? ${options.includeTrashed === true ? '' : 'AND i.trashed_at IS NULL'} ORDER BY l.created_at, l.link_id`,
    itemId,
  );
  const seen = new Map<string, BacklinkRow>();
  for (const r of rows) {
    const key = `${r.kind}|${r.from_item_id}|${r.from_block_id ?? ''}|${r.to_block_id ?? ''}`;
    if (seen.has(key) && r.local_derived === 1) continue;
    seen.set(key, { linkId: r.link_id, kind: r.kind, source: r.source, label: r.label, fromItemId: r.from_item_id, fromTitle: r.title, fromTrashed: r.trashed_at !== null, fromBlockId: r.from_block_id, toBlockId: r.to_block_id, createdAt: r.created_at });
  }
  return [...seen.values()];
}

export interface CollectionRow {
  id: string;
  kind: string;
  name: string;
  parentId: string | null;
  sort: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
  trashedAt: string | null;
  /** A smart collection (PD-246, Milestone 1013): a live saved search names it in `smartCollectionOf`. Its members are that search evaluated at read time, never `item_collections`. */
  smart: boolean;
  /** The saved search that is the membership of a smart collection; null for an ordinary one. */
  smartSearchId: string | null;
}

export async function listCollections(db: SqlConnection, options: { includeTrashed?: boolean } = {}): Promise<CollectionRow[]> {
  const smart = new Map<string, string>();
  for (const row of await db.all<{ id: string; smart_collection_of: string }>(
    'SELECT id, smart_collection_of FROM saved_searches WHERE smart_collection_of IS NOT NULL AND deleted_at IS NULL AND conflict_of IS NULL ORDER BY position, id',
  )) if (!smart.has(row.smart_collection_of)) smart.set(row.smart_collection_of, row.id);
  return (await db.all<{ collection_id: string; kind: string; name: string; parent_id: string | null; sort: number; revision: number; created_at: string; updated_at: string; trashed_at: string | null }>(
    `SELECT * FROM collections ${options.includeTrashed === true ? '' : 'WHERE trashed_at IS NULL'} ORDER BY COALESCE(parent_id, ''), sort, name COLLATE NOCASE`,
  )).map(r => ({
    id: r.collection_id, kind: r.kind, name: r.name, parentId: r.parent_id, sort: r.sort, revision: r.revision, createdAt: r.created_at, updatedAt: r.updated_at, trashedAt: r.trashed_at,
    smart: smart.has(r.collection_id), smartSearchId: smart.get(r.collection_id) ?? null,
  }));
}

export async function listTags(db: SqlConnection): Promise<Array<{ name: string; id: string | null; itemCount: number }>> {
  return (await db.all<{ name: string; id: string | null; n: number }>(
    `SELECT it.name AS name, t.tag_id AS id, COUNT(*) AS n FROM item_tags it JOIN items i ON i.item_id = it.item_id AND i.trashed_at IS NULL
      LEFT JOIN tags t ON t.name = it.name GROUP BY it.name ORDER BY it.name`,
  )).map((r) => ({ name: r.name, id: r.id, itemCount: r.n }));
}

export async function countItems(db: SqlConnection): Promise<{ items: number; notes: number; files: number; bookmarks: number; trashed: number }> {
  const row = await db.first<{ items: number; notes: number; files: number; bookmarks: number; trashed: number }>(
    "SELECT COUNT(*) AS items, COALESCE(SUM(type IN ('note', 'task', 'journal', 'flashcard', 'person', 'event')), 0) AS notes, COALESCE(SUM(type = 'file'), 0) AS files, COALESCE(SUM(type = 'bookmark'), 0) AS bookmarks, COALESCE(SUM(trashed_at IS NOT NULL), 0) AS trashed FROM items",
  );
  return row ?? { items: 0, notes: 0, files: 0, bookmarks: 0, trashed: 0 };
}

interface BookmarkRow {
  item_id: string; url: string; normalized_url: string; final_url: string | null; site_name: string | null; description: string | null; icon_sha256: string | null;
  image_sha256: string | null; fetch_state: ReplicaBookmark['fetchState']; fetch_error: string | null; fetched_at: string | null; archive_state: ReplicaBookmark['archiveState']; archive_error: string | null;
}

/** The URL fields of a bookmark item, as the Hub last sent them (null for an item that is not a bookmark, or whose row has not arrived yet). */
export async function getBookmark(db: SqlConnection, itemId: string): Promise<ReplicaBookmark | null> {
  const r = await db.first<BookmarkRow>('SELECT * FROM bookmarks WHERE item_id = ?', itemId);
  return r === null ? null : {
    itemId: r.item_id, url: r.url, normalizedUrl: r.normalized_url, finalUrl: r.final_url, siteName: r.site_name, description: r.description, iconSha256: r.icon_sha256,
    imageSha256: r.image_sha256, fetchState: r.fetch_state, fetchError: r.fetch_error, fetchedAt: r.fetched_at, archiveState: r.archive_state, archiveError: r.archive_error,
  };
}

export interface LinkRow {
  linkId: string;
  kind: string;
  source: string;
  label: string | null;
  fromItemId: string;
  fromBlockId: string | null;
  toItemId: string | null;
  toBlockId: string | null;
  targetText: string | null;
  toTitle: string | null;
  createdAt: string;
}

/** Links an item makes (typed links, derived and Hub-derived wikilinks); a Hub link and a locally derived twin count once. Targets in the trash keep their title. */
export async function listLinks(db: SqlConnection, itemId: string): Promise<LinkRow[]> {
  const rows = await db.all<{ link_id: string; kind: string; source: string; label: string | null; from_item_id: string; from_block_id: string | null; to_item_id: string | null; to_block_id: string | null; target_text: string | null; title: string | null; created_at: string; local_derived: number }>(
    `SELECT l.link_id, l.kind, l.source, l.label, l.from_item_id, l.from_block_id, l.to_item_id, l.to_block_id, l.target_text, t.title, l.created_at, l.local_derived
      FROM links l LEFT JOIN items t ON t.item_id = l.to_item_id WHERE l.from_item_id = ? ORDER BY l.created_at, l.link_id`,
    itemId,
  );
  const seen = new Map<string, LinkRow>();
  for (const r of rows) {
    const key = `${r.kind}|${r.from_block_id ?? ''}|${r.to_item_id ?? ''}|${r.to_block_id ?? ''}|${r.target_text ?? ''}`;
    if (seen.has(key) && r.local_derived === 1) continue;
    seen.set(key, {
      linkId: r.link_id, kind: r.kind, source: r.source, label: r.label, fromItemId: r.from_item_id, fromBlockId: r.from_block_id, toItemId: r.to_item_id, toBlockId: r.to_block_id,
      targetText: r.target_text, toTitle: r.title, createdAt: r.created_at,
    });
  }
  return [...seen.values()];
}

export interface AttachmentRow {
  id: string;
  itemId: string;
  sha256: string;
  name: string;
  mediaType: string;
  size: number;
  role: string;
  trashedAt: string | null;
  createdAt: string;
  blob: 'absent' | 'partial' | 'present';
}

const ATTACHMENT_SELECT = `SELECT a.attachment_id, a.item_id, a.sha256, a.name, a.media_type, a.size, a.role, a.trashed_at, a.created_at, COALESCE(b.state, 'absent') AS blob
  FROM attachments a LEFT JOIN blobs b ON b.sha256 = a.sha256`;
type AttachmentSql = { attachment_id: string; item_id: string; sha256: string; name: string; media_type: string; size: number; role: string; trashed_at: string | null; created_at: string; blob: 'absent' | 'partial' | 'present' };
const toAttachment = (r: AttachmentSql): AttachmentRow => ({
  id: r.attachment_id, itemId: r.item_id, sha256: r.sha256, name: r.name, mediaType: r.media_type, size: r.size, role: r.role, trashedAt: r.trashed_at, createdAt: r.created_at, blob: r.blob,
});

/** An item's attachments (trashed ones included, marked) with whether their bytes are on this device. */
export async function listAttachments(db: SqlConnection, itemId: string): Promise<AttachmentRow[]> {
  return (await db.all<AttachmentSql>(`${ATTACHMENT_SELECT} WHERE a.item_id = ? ORDER BY a.created_at, a.attachment_id`, itemId)).map(toAttachment);
}

export async function getAttachment(db: SqlConnection, attachmentId: string): Promise<AttachmentRow | null> {
  const row = await db.first<AttachmentSql>(`${ATTACHMENT_SELECT} WHERE a.attachment_id = ?`, attachmentId);
  return row === null ? null : toAttachment(row);
}

export interface PassageRow {
  blockId: string;
  kind: string;
  text: string;
}

/**
 * The text of a note in block order, as the writer derived it (PD-158). Android shows this as plain paragraphs until the editor WebView renders the document
 * (Milestone 881): native code never decodes the Yjs bytes. Insertion order is block order because `replaceDerived` writes a document's passages in one pass.
 */
export async function listPassages(db: SqlConnection, itemId: string): Promise<PassageRow[]> {
  return (await db.all<{ block_id: string; kind: string; text: string }>("SELECT block_id, kind, text FROM passages WHERE item_id = ? AND origin = 'doc' ORDER BY id", itemId))
    .map((r) => ({ blockId: r.block_id, kind: r.kind, text: r.text }));
}
