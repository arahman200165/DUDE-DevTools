import { DatabaseSync } from 'node:sqlite';
import { HIGHLIGHT_CLOSE, HIGHLIGHT_OPEN, parseHighlighted, toFtsQuery } from '@dude-devtools/savesphere';
import { SAVESPHERE_GUEST_SEARCH_LIMITS } from '@dude-devtools/contracts/hub';
import type { SaveSphereGuestSearchHit, SaveSphereGuestSearchResponse } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import { clampLimit, decodeCursor, encodeCursor } from '../context.js';
import { resolvePassageAttachment } from '../replica-passages.js';
import { guestDocPassages } from './guest-copy.js';
import type { GuestPassage } from './guest-copy.js';
import { createGrantResolver } from './grant-resolver.js';
import type { GuestAccess } from './grant-resolver.js';
import { describeGuestItem } from './guest-read-model.js';
import type { ReachEngine } from './target-reach.js';

/**
 * Guest search (32-SS6, Milestone 1058, PD-270, PD-272, PD-273). It answers ONLY about items the guest may search, and matches ONLY words that guest can be shown:
 * - candidates are the items of the shares that hold `search` (the grant resolver decides);
 * - the owner's indexes (`doc_blocks_fts`, `items_fts`) narrow the candidates, and nothing else comes from them: no text, rank or score. The owner-only linked-title index is not read at all;
 * - every candidate is then matched again against the title and a prepared throwaway copy of its documents (`guest-copy.ts`), plus, with `aiText`, the OCR and transcript text of its live files. Snapshots,
 *   summaries and property values are not searched;
 * - the order is newest change first. No score, count or total leaves, and the cursor is the place of the last result, so nothing about other content shows in an answer.
 */
export interface GuestSearch {
  /** Null when `shareId` names no share of this guest that may be searched. Throws `SaveSphereError('invalid')` for an unreadable cursor. */
  search(guestId: string, query: { q: string; shareId?: string | undefined; cursor?: string | undefined; limit?: number | undefined }): SaveSphereGuestSearchResponse | null;
}

const isKey = (value: unknown): value is [string, string] => Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === 'string');
const ALL = Number.MAX_SAFE_INTEGER - 1;
const SNIPPET_TOKENS = 20;

/** A private full-text index of ONE item's guest-visible words, so matching and snippets follow the owner's search rules without its corpus. */
function createMatcher(): (match: string, title: string, passages: readonly GuestPassage[]) => Pick<SaveSphereGuestSearchHit, 'titleRanges' | 'snippet'> | null {
  const scratch = new DatabaseSync(':memory:');
  scratch.exec("CREATE VIRTUAL TABLE t USING fts5(text, tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3')");
  const clear = scratch.prepare('DELETE FROM t');
  const insert = scratch.prepare('INSERT INTO t(rowid, text) VALUES(CAST(? AS INTEGER), ?)');
  const titled = scratch.prepare(`SELECT highlight(t, 0, '${HIGHLIGHT_OPEN}', '${HIGHLIGHT_CLOSE}') AS h FROM t WHERE t MATCH ? AND rowid = 1`);
  const best = scratch.prepare(`SELECT rowid AS n, snippet(t, 0, '${HIGHLIGHT_OPEN}', '${HIGHLIGHT_CLOSE}', '…', ${SNIPPET_TOKENS}) AS s FROM t WHERE t MATCH ? AND rowid > 1 ORDER BY bm25(t), rowid LIMIT 1`);
  return (match, title, passages) => {
    clear.run();
    insert.run(1, title);
    passages.forEach((passage, i) => insert.run(i + 2, passage.text));
    const inTitle = titled.get(match) as { h: string } | undefined;
    const inText = best.get(match) as { n: number; s: string } | undefined;
    clear.run();
    if (inTitle === undefined && inText === undefined) return null;
    let snippet: SaveSphereGuestSearchHit['snippet'] = null;
    if (inText !== undefined) {
      const passage = passages[Number(inText.n) - 2]!;
      const parsed = parseHighlighted(inText.s);
      snippet = { blockId: passage.blockId, kind: passage.kind, text: parsed.text, ranges: parsed.ranges, ...(passage.attachmentId === undefined ? {} : { attachmentId: passage.attachmentId }) };
    }
    return { titleRanges: inTitle === undefined ? [] : parseHighlighted(inTitle.h).ranges, snippet };
  };
}

export function createGuestSearch(options: { db: Db; now?: () => number; engine?: () => ReachEngine | undefined }): GuestSearch {
  const { db } = options;
  const resolver = createGrantResolver(options);
  const matcher = createMatcher();

  /** OCR and transcript text of the item's live files (the text of a trashed or removed file is not there). */
  function readText(itemId: string): GuestPassage[] {
    const rows = db.prepare("SELECT block_id, kind, text FROM doc_blocks WHERE item_id = ? AND kind IN ('ocr', 'transcript') ORDER BY ordinal").all(itemId) as unknown as Array<{ block_id: string; kind: string; text: string }>;
    const cache = new Map<string, string | null>();
    const live = db.prepare('SELECT 1 AS x FROM attachments WHERE id = ? AND item_id = ? AND trashed_at IS NULL');
    return rows.flatMap((row) => {
      const attachmentId = resolvePassageAttachment(db, itemId, row.kind, row.block_id, cache);
      return attachmentId === null || live.get(attachmentId, itemId) === undefined ? [] : [{ blockId: row.block_id, kind: row.kind, text: row.text, attachmentId }];
    });
  }

  /** The ids of every item the guest may search, or null when the named share may not be searched. */
  function searchable(access: GuestAccess, shareId: string | undefined): string[] | null {
    const shares = access.shares.filter((share) => share.capabilities.includes('search') && (shareId === undefined || share.id === shareId));
    if (shareId !== undefined && shares.length === 0) return null;
    const ids = new Set(shares.flatMap((share) => access.itemIds({ shareId: share.id, limit: ALL })?.ids ?? []));
    return [...ids].filter((id) => access.can(id, 'search'));
  }

  return {
    search(guestId, query) {
      const after = decodeCursor(query.cursor, isKey);
      const limit = clampLimit(query.limit, SAVESPHERE_GUEST_SEARCH_LIMITS.default, SAVESPHERE_GUEST_SEARCH_LIMITS.max);
      const access = resolver.access(guestId);
      const ids = searchable(access, query.shareId);
      if (ids === null) return null;
      const match = toFtsQuery(query.q);
      if (match === null || ids.length === 0) return { results: [], nextCursor: null };
      const rows = db.prepare(
        `SELECT i.id AS id, i.updated_at AS updatedAt, i.title AS title, i.type AS type FROM items i
          WHERE i.id IN (SELECT value FROM json_each(?))
            AND (i.rowid IN (SELECT rowid FROM items_fts WHERE items_fts MATCH ?)
              OR i.id IN (SELECT b.item_id FROM doc_blocks_fts JOIN doc_blocks b ON b.rowid = doc_blocks_fts.rowid WHERE doc_blocks_fts MATCH ?))
            ${after === undefined ? '' : 'AND (i.updated_at < ? OR (i.updated_at = ? AND i.id > ?))'}
          ORDER BY i.updated_at DESC, i.id`,
      ).all(JSON.stringify(ids), match, match, ...(after === undefined ? [] : [after[0], after[0], after[1]])) as unknown as Array<{ id: string; updatedAt: string; title: string; type: string }>;

      const results: SaveSphereGuestSearchHit[] = [];
      let more = false;
      for (const row of rows) {
        const passages = guestDocPassages(db, row.id, row.type);
        if (access.can(row.id, 'aiText')) passages.push(...readText(row.id));
        const found = matcher(match, row.title, passages);
        const item = found === null ? undefined : describeGuestItem(db, access, row.id)?.item;
        if (found === null || item === undefined) continue;
        if (results.length === limit) {
          more = true;
          break;
        }
        results.push({ item, ...found });
      }
      const last = results.at(-1)?.item;
      return { results, nextCursor: more && last !== undefined ? encodeCursor([last.updatedAt, last.id]) : null };
    },
  };
}
