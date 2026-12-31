import { HIGHLIGHT_CLOSE, HIGHLIGHT_OPEN, normalizeTagName, parseHighlighted, toFtsQuery, isItemBaseKind, ITEM_BASE_KINDS, transcriptMoment } from '@dude-devtools/savesphere';
import type { HighlightRange, ItemBaseKind } from '@dude-devtools/savesphere';
import { transaction } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { SaveSphereError, clampLimit } from './context.js';
import type { SaveSphereContext } from './context.js';
import type { ItemView, ItemsService } from './items-service.js';
import { checkSearchIndex, rebuildSearchIndex } from '../savesphere-db/search-index.js';
import { resolvePassageAttachment } from './replica-passages.js';

/** Every non-vault item type is searchable (note, file, bookmark, canvas and the five 32-SS5 kinds); the vault never is (PD-176). */
const SEARCHABLE_TYPE_LIST = ITEM_BASE_KINDS.map((type) => `'${type}'`).join(', ');

/**
 * Full-text search (32-SS2, Milestone 869, PD-168, PD-176) over the two external-content FTS5 indexes of migration 0010: `doc_blocks_fts` (the passages
 * the materializer writes) and `items_fts` (titles). One MATCH expression (`toFtsQuery`, which quotes every term so user input is never FTS syntax)
 * runs against both; an item's score is its BEST hit (BM25, lower is better, a title hit counts double), so a note is found by its title or by any single
 * block. Terms are ANDed within one title or one passage. The last bare term is a prefix match.
 *
 * Filters join in SQL: `items.type` (only `note`, `file`, `bookmark` and `canvas` are ever returned, the vault is never indexed), tag, collection (optionally its
 * descendants), a date range on `updated_at` or `created_at`, `archived` and `trashed` (the trash is excluded by default; trash and restore therefore need no
 * index change). Results are items plus structured highlights: `snippet()` markers are parsed into plain text and ranges (`parseHighlighted`), never
 * returned as markup. Paging is by offset (at most `SEARCH_MAX_OFFSET`); `limit` is capped at `SEARCH_MAX_LIMIT`.
 *
 * Bookmarks (32-SS3, Milestone 896): a bookmark is searched by its title and by its own note passages like a note, and by the readable text of its page, which the `capture.readable-text`
 * job writes as derived passages into `doc_blocks` (`processing/derived-passages.ts`, kind `snapshot`), so a hit on the snapshot ranks and highlights like any other passage.
 *
 * Linked titles (32-SS6, Milestone 1058, PD-273): a wikilink by ID stores no title, so a passage holds none. A note is still found by what it links to through `doc_link_text_fts` (migration 0040: a block's text
 * beside the linked titles, so terms may be split between them). The index is OWNER-ONLY: a search a guest may run must not read it, or an unshared title could be probed for.
 *
 * Canvases (32-SS4, Milestone 994, PD-232): a canvas is searched by its title and by its passages, the text elements (kind `paragraph`) and the recognized handwriting (kind `ink`) that the canvas indexer
 * (`docs/canvas-cards.ts`) writes into `doc_blocks`; the snippet's `blockId` is the element ID the result jumps to. The route schemas of `@dude-devtools/contracts/hub` still list only `note`, `file` and `bookmark` for the `type` filter.
 *
 * It is a read: no feed row, no audit row. The materializer, the items service and a purge's cascade keep the index current through the triggers of
 * migration 0010; `rebuildIndex` and `checkIndex` are the repair tools (a restore rebuilds in `backup/restore.ts`).
 */
export const SEARCH_DEFAULT_LIMIT = 20;
export const SEARCH_MAX_LIMIT = 50;
export const SEARCH_MAX_OFFSET = 500;
export const SEARCH_QUERY_MAX = 256;
/** A title hit is worth this many body hits of the same BM25 value (a title is short, but a title match is the user's strongest signal). */
export const SEARCH_TITLE_BOOST = 2;
const SNIPPET_TOKENS = 20;
const ELLIPSIS = '…';

export interface SearchQuery {
  /** The user's raw input. */
  q: string;
  type?: ItemBaseKind;
  /** A tag name in any case. */
  tag?: string;
  collectionId?: string;
  includeDescendants?: boolean;
  /** Inclusive instants on `dateField` (default `updated`). */
  from?: string;
  to?: string;
  dateField?: 'updated' | 'created';
  /** Default `'any'`. */
  archived?: boolean | 'any';
  /** Default `false` (the trash is excluded); `true` only the trash; `'any'` both. */
  trashed?: boolean | 'any';
  limit?: number;
  offset?: number;
}

export interface SearchSnippet {
  blockId: string;
  kind: string;
  text: string;
  ranges: HighlightRange[];
  /** For an `ocr` or `annotation` passage (Milestone 988, PD-232): the PDF or image attachment the text was found in, when the Hub can tell. The page is in `blockId` (`passageAnchor`). */
  attachmentId?: string;
  /** For a `transcript` passage (Milestone 1030): its start and end in the recording, in milliseconds (`transcriptMoment`). */
  startMs?: number;
  endMs?: number;
}

/** Sets the derived-passage location fields of a snippet: the attachment (`ocr`, `annotation`, `transcript`) and the moment (`transcript`). */
export function locateSnippet(db: Db, itemId: string, snippet: SearchSnippet): void {
  if (snippet.kind !== 'ocr' && snippet.kind !== 'annotation' && snippet.kind !== 'transcript') return;
  const attachmentId = resolvePassageAttachment(db, itemId, snippet.kind, snippet.blockId);
  if (attachmentId !== null) snippet.attachmentId = attachmentId;
  const moment = transcriptMoment(snippet.kind, snippet.blockId);
  if (moment !== null) { snippet.startMs = moment.startMs; if (moment.endMs !== null) snippet.endMs = moment.endMs; }
}

export interface SearchHit {
  item: ItemView;
  /** BM25 of the best hit; lower is better and a match is negative. Comparable only within one result set. */
  score: number;
  titleRanges: HighlightRange[];
  snippet: SearchSnippet | null;
}

export interface SearchPage {
  results: SearchHit[];
  nextOffset: number | null;
}

export interface SearchService {
  /** `maxLimit` raises the page cap for the Hub's own callers (the hybrid search's keyword pool); a route never passes it. */
  search(query: SearchQuery, maxLimit?: number): SearchPage;
  /**
   * Which of `ids` pass the query's FILTERS (type, tag, collection, date range, archived, trashed) and are searchable items at all: in `items` (the vault never is), of a searchable kind, and not in the trash unless
   * the query asks for it. One statement, the same SQL predicate `search` uses. The hybrid search (Milestone 1029) runs every vector hit through it, so a vector can never admit what the full-text path would refuse.
   * Throws `invalid` for the same bad input `search` refuses (a date, a type); a tag that normalizes to nothing allows none.
   */
  allowedItemIds(query: SearchQuery, ids: readonly string[]): Set<string>;
  /** Rebuilds both indexes from the content tables (repair; one transaction). */
  rebuildIndex(): void;
  /** Throws when an index disagrees with its content (FTS5 `integrity-check`). */
  checkIndex(): void;
}

interface CandidateRow {
  item_id: string;
  score: number;
  /** 1 for a passage hit, 0 for a title hit, 2 for a hit in a block's text and linked titles. */
  src: number;
  /** The rowid of the passage in `doc_blocks_fts` (for a passage hit). */
  ref: number;
}

interface TopRow {
  ref: number;
  score: number;
}

interface Candidate {
  id: string;
  /** The item's best hit over both indexes. */
  score: number;
  /** The `doc_blocks_fts` rowid of its best passage hit among the rows seen, or null when none was. */
  passage: number | null;
}

/** The first candidate pool holds at least this many hits per index; a larger page widens it proportionally. */
const CANDIDATE_STEPS = [400, 6_000] as const;
const CANDIDATE_FACTOR = 8;

/**
 * One entry per item (its best hit and its best passage), best first, keeping only items scoring strictly under `cutoff` (their rank is certain). The
 * best passage is taken from every row, whatever its score: a note whose title won still shows the body text that matched when a passage hit was seen.
 */
function rankItems(rows: readonly CandidateRow[], cutoff: number): Candidate[] {
  const best = new Map<string, Candidate & { passageScore: number }>();
  for (const row of rows) {
    let entry = best.get(row.item_id);
    if (entry === undefined) { entry = { id: row.item_id, score: row.score, passage: null, passageScore: Number.POSITIVE_INFINITY }; best.set(row.item_id, entry); }
    if (row.score < entry.score) entry.score = row.score;
    if (row.src === 1 && row.score < entry.passageScore) { entry.passage = row.ref; entry.passageScore = row.score; }
  }
  return [...best.values()]
    .filter((entry) => cutoff === Number.POSITIVE_INFINITY || entry.score < cutoff)
    .map(({ id, score, passage }) => ({ id, score, passage }))
    .sort((x, y) => x.score - y.score || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
}

function instant(value: string, name: string): string {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) throw new SaveSphereError('invalid', `The ${name} date is not valid.`);
  return new Date(ms).toISOString();
}

export interface SearchTuning {
  /** The first and second candidate pool sizes (default `CANDIDATE_STEPS`); a spec shrinks them to force the widening and the exact path. */
  steps?: readonly number[];
  /** Pool size per page slot (default `CANDIDATE_FACTOR`). */
  factor?: number;
}

interface BuiltFilters {
  /** The ANDed predicate over `items` aliased `i`. */
  filters: string;
  filterParams: (string | number)[];
  /** A leading `sub(id) AS (...)` CTE term (with its trailing comma) for the collection-descendants filter, or ''. */
  cte: string;
  cteParams: (string | number)[];
}

/** The filters of a query as plain SQL over `items` (alias `i`); the vault is refused here as well as in the index (PD-176). Null when the query can match nothing (a tag that normalizes to nothing). */
function buildFilters(query: SearchQuery, from: string | undefined, to: string | undefined): BuiltFilters | null {
  const where: string[] = [`i.type IN (${SEARCHABLE_TYPE_LIST})`];
  const filterParams: (string | number)[] = [];
  let cte = '';
  const cteParams: (string | number)[] = [];
  if (query.type !== undefined) { where.push('i.type = ?'); filterParams.push(query.type); }
  const trashed = query.trashed ?? false;
  if (trashed === true) where.push('i.trashed_at IS NOT NULL');
  else if (trashed === false) where.push('i.trashed_at IS NULL');
  const archived = query.archived ?? 'any';
  if (archived === true) where.push('i.archived = 1');
  else if (archived === false) where.push('i.archived = 0');
  if (query.tag !== undefined) {
    const name = normalizeTagName(query.tag);
    if (name === null) return null;
    where.push('EXISTS (SELECT 1 FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = i.id AND t.name = ?)');
    filterParams.push(name);
  }
  if (query.collectionId !== undefined) {
    if (query.includeDescendants === true) {
      cte = 'sub(id) AS (SELECT ? UNION ALL SELECT c.id FROM collections c JOIN sub ON c.parent_id = sub.id), ';
      cteParams.push(query.collectionId);
      where.push('i.id IN (SELECT m.item_id FROM collection_members m WHERE m.collection_id IN (SELECT id FROM sub))');
    } else {
      where.push('i.id IN (SELECT m.item_id FROM collection_members m WHERE m.collection_id = ?)');
      filterParams.push(query.collectionId);
    }
  }
  const dateColumn = query.dateField === 'created' ? 'i.created_at' : 'i.updated_at';
  if (from !== undefined) { where.push(`${dateColumn} >= ?`); filterParams.push(from); }
  if (to !== undefined) { where.push(`${dateColumn} <= ?`); filterParams.push(to); }
  return { filters: where.join(' AND '), filterParams, cte, cteParams };
}

/** The validation both `search` and `allowedItemIds` apply to a query's filters; returns the normalized instants. */
function checkFilters(query: SearchQuery): { from: string | undefined; to: string | undefined } {
  if (query.type !== undefined && !isItemBaseKind(query.type)) throw new SaveSphereError('invalid', 'Unknown item type.');
  const from = query.from === undefined ? undefined : instant(query.from, 'from');
  const to = query.to === undefined ? undefined : instant(query.to, 'to');
  if (from !== undefined && to !== undefined && from > to) throw new SaveSphereError('invalid', 'The from date is after the to date.');
  return { from, to };
}

export function createSearchService(ctx: SaveSphereContext, deps: { items: ItemsService; tuning?: SearchTuning }): SearchService {
  const { db } = ctx;
  const steps = deps.tuning?.steps ?? CANDIDATE_STEPS;
  const factor = deps.tuning?.factor ?? CANDIDATE_FACTOR;
  // `node:sqlite` binds a JS number as a REAL, and FTS5 silently ignores a `rowid = <real>` constraint that sits next to a MATCH (it returns the first
  // match instead), so every rowid parameter is cast to an INTEGER here.
  const snippetStmt = db.prepare(
    `SELECT b.block_id AS block_id, b.kind AS kind, snippet(doc_blocks_fts, 0, '${HIGHLIGHT_OPEN}', '${HIGHLIGHT_CLOSE}', '${ELLIPSIS}', ${SNIPPET_TOKENS}) AS s
     FROM doc_blocks_fts JOIN doc_blocks b ON b.rowid = doc_blocks_fts.rowid WHERE doc_blocks_fts MATCH ? AND doc_blocks_fts.rowid = CAST(? AS INTEGER)`,
  );
  const itemRowid = db.prepare('SELECT rowid FROM items WHERE id = ?');
  // A block found only through the title of something it links to: the snippet is of whichever column matched (`-1`).
  const linkedStmt = db.prepare(
    `SELECT d.block_id AS block_id, COALESCE((SELECT b.kind FROM doc_blocks b WHERE b.item_id = d.item_id AND b.block_id = d.block_id ORDER BY b.ordinal LIMIT 1), 'paragraph') AS kind,
            snippet(doc_link_text_fts, -1, '${HIGHLIGHT_OPEN}', '${HIGHLIGHT_CLOSE}', '${ELLIPSIS}', ${SNIPPET_TOKENS}) AS s
     FROM doc_link_text_fts JOIN doc_link_text d ON d.rowid = doc_link_text_fts.rowid WHERE doc_link_text_fts MATCH ? AND d.item_id = ? ORDER BY bm25(doc_link_text_fts) LIMIT 1`,
  );
  const titleStmt = db.prepare(`SELECT highlight(items_fts, 0, '${HIGHLIGHT_OPEN}', '${HIGHLIGHT_CLOSE}') AS h FROM items_fts WHERE items_fts MATCH ? AND rowid = CAST(? AS INTEGER)`);

  const linkedExcerpt = (match: string, itemId: string): SearchSnippet | null => {
    const found = linkedStmt.get(match, itemId) as { block_id: string; kind: string; s: string } | undefined;
    if (found === undefined) return null;
    const parsed = parseHighlighted(found.s);
    return { blockId: found.block_id, kind: found.kind, text: parsed.text, ranges: parsed.ranges };
  };

  const excerpt = (match: string, passageRowid: number | null, itemId: string): SearchSnippet | null => {
    if (passageRowid === null) return linkedExcerpt(match, itemId);
    const passage = snippetStmt.get(match, passageRowid) as { block_id: string; kind: string; s: string } | undefined;
    if (passage === undefined) return null;
    const parsed = parseHighlighted(passage.s);
    const snippet: SearchSnippet = { blockId: passage.block_id, kind: passage.kind, text: parsed.text, ranges: parsed.ranges };
    // A derived passage says which attachment it was found in, so the result can open the PDF at the page its block ID names (PD-232).
    locateSnippet(db, itemId, snippet);
    return snippet;
  };

  function search(query: SearchQuery, maxLimit: number = SEARCH_MAX_LIMIT): SearchPage {
    if (typeof query.q !== 'string' || query.q.length > SEARCH_QUERY_MAX) throw new SaveSphereError('invalid', 'The search text is missing or too long.');
    const limit = clampLimit(query.limit, SEARCH_DEFAULT_LIMIT, maxLimit);
    const offset = query.offset ?? 0;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > SEARCH_MAX_OFFSET) throw new SaveSphereError('invalid', `The offset must be between 0 and ${SEARCH_MAX_OFFSET}.`);
    const { from, to } = checkFilters(query);
    const match = toFtsQuery(query.q);
    const empty: SearchPage = { results: [], nextOffset: null };
    if (match === null) return empty;

    const built = buildFilters(query, from, to);
    if (built === null) return empty;
    const { filters, filterParams, cte, cteParams } = built;

    // Candidate selection, cheapest first. A search term that is in most of 170,000 passages costs FTS5 about 80 ms just to rank, and joining every match to
    // `doc_blocks` and `items` to filter it costs about as much again, so the filters are applied to the TOP of the ranking first:
    //   1. each index returns its best `cap` hits by BM25 with no join (a second statement then keeps the ones whose item passes the filters);
    //   2. hits beyond `cap` are no better than the `cap`-th, so an item whose best surviving hit scores strictly under the weaker truncated index's
    //      cut-off is certain to be ranked exactly; when at least `needed` items are certain the answer is exact and final;
    //   3. otherwise `cap` grows once, and after that the exact path joins every match inside one statement (correct for any filter, just slower).
    // The common case (no tag or collection filter) ends at step 1.
    const needed = offset + limit + 1;
    // The exact path: every match of both indexes, joined and filtered in SQL, one row per item (its best hit), best first.
    const exactCandidates = (): CandidateRow[] => db.prepare(`WITH RECURSIVE ${cte}cand(item_id, score, src, ref) AS MATERIALIZED (
        SELECT b.item_id, bm25(doc_blocks_fts), 1, doc_blocks_fts.rowid FROM doc_blocks_fts JOIN doc_blocks b ON b.rowid = doc_blocks_fts.rowid JOIN items i ON i.id = b.item_id
          WHERE doc_blocks_fts MATCH ? AND ${filters}
        UNION ALL
        SELECT i.id, bm25(items_fts) * ${SEARCH_TITLE_BOOST}, 0, items_fts.rowid FROM items_fts JOIN items i ON i.rowid = items_fts.rowid
          WHERE items_fts MATCH ? AND ${filters}
        UNION ALL
        SELECT d.item_id, bm25(doc_link_text_fts), 2, doc_link_text_fts.rowid FROM doc_link_text_fts JOIN doc_link_text d ON d.rowid = doc_link_text_fts.rowid JOIN items i ON i.id = d.item_id
          WHERE doc_link_text_fts MATCH ? AND ${filters}
      ), per(item_id, score, src, ref) AS (SELECT item_id, MIN(score), src, ref FROM cand GROUP BY item_id, src)
      SELECT item_id, score, src, ref FROM per WHERE item_id IN (SELECT item_id FROM per GROUP BY item_id ORDER BY MIN(score), item_id LIMIT ${needed})`)
      .all(...cteParams, match, ...filterParams, match, ...filterParams, match, ...filterParams) as unknown as CandidateRow[];
    let ranked: Candidate[] | undefined;
    for (const base of steps) {
      const cap = Math.max(base, needed * factor);
      const topPassages = db.prepare(`SELECT rowid AS ref, bm25(doc_blocks_fts) AS score FROM doc_blocks_fts WHERE doc_blocks_fts MATCH ? ORDER BY score LIMIT ${cap}`).all(match) as unknown as TopRow[];
      const topTitles = db.prepare(`SELECT rowid AS ref, bm25(items_fts) * ${SEARCH_TITLE_BOOST} AS score FROM items_fts WHERE items_fts MATCH ? ORDER BY score LIMIT ${cap}`).all(match) as unknown as TopRow[];
      const topLinked = db.prepare(`SELECT rowid AS ref, bm25(doc_link_text_fts) AS score FROM doc_link_text_fts WHERE doc_link_text_fts MATCH ? ORDER BY score LIMIT ${cap}`).all(match) as unknown as TopRow[];
      const cutoff = Math.min(...[topPassages, topTitles, topLinked].map((top) => (top.length >= cap ? top[top.length - 1]!.score : Number.POSITIVE_INFINITY)));
      const allowed = (table: 'doc_blocks' | 'items' | 'doc_link_text', top: readonly TopRow[]): Map<number, string> => {
        const map = new Map<number, string>();
        if (top.length === 0) return map;
        const itemId = table === 'items' ? 'i.id' : 'b.item_id';
        const from = table === 'items' ? 'items i' : `${table} b JOIN items i ON i.id = b.item_id`;
        const key = table === 'items' ? 'i.rowid' : 'b.rowid';
        const found = db.prepare(`${cte.length === 0 ? '' : `WITH RECURSIVE ${cte.replace(/, $/, '')} `}SELECT ${key} AS ref, ${itemId} AS item_id FROM ${from} WHERE ${key} IN (SELECT value FROM json_each(?)) AND ${filters}`)
          .all(...cteParams, JSON.stringify(top.map((row) => row.ref)), ...filterParams) as unknown as Array<{ ref: number; item_id: string }>;
        for (const row of found) map.set(row.ref, row.item_id);
        return map;
      };
      const passageItems = allowed('doc_blocks', topPassages);
      const titleItems = allowed('items', topTitles);
      const linkedItems = allowed('doc_link_text', topLinked);
      const rows: CandidateRow[] = [
        ...topPassages.flatMap((row) => { const id = passageItems.get(row.ref); return id === undefined ? [] : [{ item_id: id, score: row.score, src: 1, ref: row.ref }]; }),
        ...topTitles.flatMap((row) => { const id = titleItems.get(row.ref); return id === undefined ? [] : [{ item_id: id, score: row.score, src: 0, ref: row.ref }]; }),
        ...topLinked.flatMap((row) => { const id = linkedItems.get(row.ref); return id === undefined ? [] : [{ item_id: id, score: row.score, src: 2, ref: row.ref }]; }),
      ];
      const certain = rankItems(rows, cutoff);
      if (cutoff === Number.POSITIVE_INFINITY || certain.length >= needed) { ranked = certain; break; }
    }
    ranked ??= rankItems(exactCandidates(), Number.POSITIVE_INFINITY);
    const rows = ranked.slice(offset, offset + limit + 1);
    const page = rows.slice(0, limit);
    const views = new Map(deps.items.getMany(page.map((row) => row.id)).map((view) => [view.id, view]));
    const results: SearchHit[] = [];
    for (const row of page) {
      const item = views.get(row.id);
      if (item === undefined) continue;
      const irow = (itemRowid.get(row.id) as { rowid: number } | undefined)?.rowid;
      const title = irow === undefined ? undefined : titleStmt.get(match, irow) as { h: string } | undefined;
      const snippet = excerpt(match, row.passage, row.id);
      // The ranges of a title are offsets into `item.title`; `highlight()` returns the whole title with markers, so the text is the title itself.
      const titleRanges = title === undefined ? [] : parseHighlighted(title.h).ranges;
      results.push({ item, score: row.score, titleRanges, snippet });
    }
    const next = offset + limit;
    return { results, nextOffset: rows.length > limit && next <= SEARCH_MAX_OFFSET ? next : null };
  }

  function allowedItemIds(query: SearchQuery, ids: readonly string[]): Set<string> {
    const { from, to } = checkFilters(query);
    const built = buildFilters(query, from, to);
    if (built === null || ids.length === 0) return new Set();
    const { filters, filterParams, cte, cteParams } = built;
    const found = db.prepare(`${cte.length === 0 ? '' : `WITH RECURSIVE ${cte.replace(/, $/, '')} `}SELECT i.id AS id FROM items i WHERE i.id IN (SELECT value FROM json_each(?)) AND ${filters}`)
      .all(...cteParams, JSON.stringify(ids), ...filterParams) as unknown as Array<{ id: string }>;
    return new Set(found.map((row) => row.id));
  }

  return {
    search,
    allowedItemIds,
    rebuildIndex: () => transaction(db, () => rebuildSearchIndex(db)),
    checkIndex: () => checkSearchIndex(db),
  };
}
