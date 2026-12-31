import { itemTypeRowId } from '@dude-devtools/savesphere';
import { COPILOT_LIMITS, contentWords } from '@dude-devtools/savesphere-ai';
import type { SaveSphereCopilotScope } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import { SaveSphereError } from '../context.js';
import type { HybridSearchService } from '../ai/hybrid/hybrid-search.js';
import { eligibleItem } from '../ai/pipeline/source.js';
import { DERIVED_ORDINAL_BASE } from '../processing/derived-passages.js';
import { aiAllows } from '../sharing/ai-eligibility.js';
import { neverCloud } from '../recognition/cloud-slot.js';
import { SEARCH_QUERY_MAX } from '../search-service.js';
import type { SearchService } from '../search-service.js';

/**
 * Copilot retrieval (32-SS5, Milestone 1035, PD-258, PD-255, PD-264): the passages a question is answered from. It runs the existing HYBRID SEARCH (never the vault: a vault item has no `items` row, and the search, the vector
 * leg and every id checked here go through the same `items` rows; the trash is excluded) bounded by the scope filters, and takes the best passage of each hit, best first, at most `COPILOT_LIMITS.maxPassages` (20).
 *
 * - **Query.** The first attempt is the whole question in hybrid mode (the vector leg understands a sentence). The keyword leg ANDs its terms, so a sentence rarely matches; when the answer is empty a bounded ladder of
 *   keyword-only attempts follows over the question's content words (the four longest together, the two longest, then each of the four alone, longest first). It stops at the first attempt with a hit. Each word is tried
 *   alone because the vector leg has a relevance floor (Milestone 1091): a passage that shares only a shorter word with the question must still be found.
 * - **Scope.** `collectionId` or `notebookId` (both: the intersection), `dateFrom` and `dateTo` go into the search filters; `typeId` is applied to the hits; `onlyItemId` keeps only that item and the items it links to or is
 *   linked from (live, not the vault), and fills from the item's OWN passages in document order, so "ask about this item" always has the item's text to read.
 * - **Passages.** One per item: the passage the search found, as its full stored text (never the 200-character excerpt), else the item's first text passage. A `summary` passage is never used (an AI result does not feed an AI
 *   prompt, PD-254). The text is the passage as stored; titles, ids and block ids stay on the Hub and never reach the prompt.
 * - **Never to cloud.** For a cloud provider an item marked never send to cloud is left out (and counted), so one such item does not refuse the whole question; the broker still checks every id it is given.
 */
export interface RetrievedPassage {
  itemId: string;
  blockId: string;
  kind: string;
  title: string;
  text: string;
  /** The shares guest writing in this passage came through (PD-280); empty is the owner's. */
  guestShares: string[];
}

export interface Retrieval {
  /** Best first, at most 20. */
  passages: RetrievedPassage[];
  mode: 'hybrid' | 'fts' | 'semantic';
  degraded: string | null;
  excludedNeverCloud: number;
}

export interface RetrieverDeps {
  db: Db;
  hybrid: Pick<HybridSearchService, 'search'>;
  search: Pick<SearchService, 'allowedItemIds'>;
}

export interface RetrieveInput {
  question: string;
  scope: SaveSphereCopilotScope;
  /** True when the chosen provider is a cloud one. */
  excludeNeverCloud: boolean;
}

export interface Retriever {
  retrieve(input: RetrieveInput): Promise<Retrieval>;
}

const POOL = 50;
const LINKED_MAX = 40;
const FILL_PER_LINKED = 1;
const MAX_TERMS = 4;

interface BlockRow { block_id: string; kind: string; text: string; ordinal: number | bigint; guest_shares: string | null }

/** The content words of a question as typed (lowercase, stop words and one-letter words out), longest first, at most `MAX_TERMS`. */
export function keywordTerms(question: string): string[] {
  const tokens = question.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const token of tokens) {
    if (token.length < 3 || seen.has(token) || contentWords(token).size === 0) continue;
    seen.add(token);
    terms.push(token);
  }
  return terms.sort((a, b) => b.length - a.length).slice(0, MAX_TERMS);
}

export function createRetriever(deps: RetrieverDeps): Retriever {
  const { db } = deps;

  const titleOf = (itemId: string): string => (db.prepare('SELECT title FROM items WHERE id = ?').get(itemId) as { title: string } | undefined)?.title ?? '';

  /** The text passages of an item below the derived range or in it, owner and extracted text alike, but never an AI summary or guest writing under `excluded`. */
  function passagesOf(itemId: string): BlockRow[] {
    return (db.prepare(`SELECT block_id, kind, text, ordinal, guest_shares FROM doc_blocks WHERE item_id = ? AND kind <> 'summary' AND length(trim(text)) > 0 AND ${aiAllows('cite')} ORDER BY ordinal`).all(itemId) as unknown as BlockRow[])
      .filter((row) => !/^s\./u.test(row.block_id));
  }

  /** The stored text of the block a hit pointed at (matching its excerpt when a block id repeats), or the item's first text passage. */
  function bestPassage(itemId: string, hit: { blockId: string; text: string } | null): BlockRow | undefined {
    const rows = passagesOf(itemId);
    if (hit !== null) {
      const flat = hit.text.replace(/\s+/g, ' ').replace(/…/g, '').trim();
      const probe = flat.slice(0, 40);
      const same = rows.filter((row) => row.block_id === hit.blockId);
      const exact = probe === '' ? undefined : same.find((row) => row.text.replace(/\s+/g, ' ').includes(probe));
      if (exact !== undefined) return exact;
      if (same.length > 0) return same[0];
    }
    return rows.find((row) => Number(row.ordinal) < DERIVED_ORDINAL_BASE) ?? rows[0];
  }

  /** The item and the live items it links to or is linked from (never the vault, never the trash). */
  function neighbourhood(itemId: string): string[] {
    const rows = db.prepare('SELECT from_item_id AS a, to_item_id AS b FROM links WHERE to_item_id IS NOT NULL AND (from_item_id = ?1 OR to_item_id = ?1) LIMIT 200').all(itemId) as unknown as Array<{ a: string; b: string }>;
    const out: string[] = [];
    for (const row of rows) {
      const other = row.a === itemId ? row.b : row.a;
      if (other !== itemId && !out.includes(other) && eligibleItem(db, other)) out.push(other);
      if (out.length >= LINKED_MAX) break;
    }
    return out;
  }

  function typeAllowed(ids: readonly string[], typeId: string): Set<string> {
    if (ids.length === 0) return new Set();
    const rows = db.prepare('SELECT id, type, type_id FROM items WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(ids)) as unknown as Array<{ id: string; type: string; type_id: string | null }>;
    return new Set(rows.filter((row) => itemTypeRowId({ type: row.type, typeId: row.type_id }) === typeId).map((row) => row.id));
  }

  async function retrieve(input: RetrieveInput): Promise<Retrieval> {
    const { scope } = input;
    if (scope.onlyItemId !== undefined && !eligibleItem(db, scope.onlyItemId)) throw new SaveSphereError('not-found', 'That item does not exist.');
    const limitTo = scope.onlyItemId === undefined ? null : new Set([scope.onlyItemId, ...neighbourhood(scope.onlyItemId)]);
    const primary = scope.collectionId ?? scope.notebookId;
    const filters = {
      ...(primary === undefined ? {} : { collectionId: primary, includeDescendants: true }),
      ...(scope.dateFrom === undefined ? {} : { from: scope.dateFrom }),
      ...(scope.dateTo === undefined ? {} : { to: scope.dateTo }),
    };
    const question = input.question.trim().slice(0, SEARCH_QUERY_MAX);

    // The same validation a search applies (a bad date is a 400), before anything is read.
    deps.search.allowedItemIds({ q: 'x', ...filters }, []);

    let header: { mode: Retrieval['mode']; degraded: string | null } = { mode: 'hybrid', degraded: null };
    let hits: Array<{ itemId: string; snippet: { blockId: string; text: string } | null }> = [];
    const attempts: Array<{ q: string; mode?: 'fts' }> = [{ q: question }];
    const terms = keywordTerms(question);
    for (const q of [terms.join(' '), terms.slice(0, 2).join(' '), ...terms]) {
      if (q !== '' && !attempts.some((a) => a.q === q)) attempts.push({ q, mode: 'fts' });
    }
    for (const [index, attempt] of attempts.entries()) {
      if (question === '') break;
      const page = await deps.hybrid.search({ q: attempt.q, limit: POOL, ...(attempt.mode === undefined ? {} : { mode: attempt.mode }), ...filters });
      if (index === 0) header = { mode: page.header.mode, degraded: page.header.degraded };
      const ids = page.results.map((hit) => hit.item.id);
      // Every hit is checked once more against the live `items` rows (not the trash, not the vault) and the remaining scope filters.
      let allowed = new Set(ids.filter((id) => eligibleItem(db, id)));
      if (scope.notebookId !== undefined && scope.collectionId !== undefined) allowed = new Set([...allowed].filter((id) => deps.search.allowedItemIds({ q: 'x', collectionId: scope.notebookId!, includeDescendants: true }, [id]).has(id)));
      if (scope.typeId !== undefined) { const typed = typeAllowed([...allowed], scope.typeId); allowed = new Set([...allowed].filter((id) => typed.has(id))); }
      if (limitTo !== null) allowed = new Set([...allowed].filter((id) => limitTo.has(id)));
      hits = page.results.filter((hit) => allowed.has(hit.item.id)).map((hit) => ({ itemId: hit.item.id, snippet: hit.snippet === null ? null : { blockId: hit.snippet.blockId, text: hit.snippet.text } }));
      if (hits.length > 0) break;
    }

    const passages: RetrievedPassage[] = [];
    const used = new Set<string>();
    let excluded = 0;
    const excludedItems = new Set<string>();
    const take = (itemId: string, row: BlockRow | undefined): boolean => {
      if (row === undefined || used.has(`${itemId}\u0000${row.block_id}`)) return false;
      if (input.excludeNeverCloud && neverCloud(db, itemId)) {
        if (!excludedItems.has(itemId)) { excludedItems.add(itemId); excluded += 1; }
        return false;
      }
      used.add(`${itemId}\u0000${row.block_id}`);
      passages.push({ itemId, blockId: row.block_id, kind: row.kind, title: titleOf(itemId), text: row.text, guestShares: row.guest_shares === null ? [] : (JSON.parse(row.guest_shares) as string[]) });
      return true;
    };
    for (const hit of hits) {
      if (passages.length >= COPILOT_LIMITS.maxPassages) break;
      take(hit.itemId, bestPassage(hit.itemId, hit.snippet));
    }
    // "Only this item and its links": the item's own text in document order, then the first passage of each linked item that the search did not return.
    if (scope.onlyItemId !== undefined) {
      for (const row of passagesOf(scope.onlyItemId)) {
        if (passages.length >= COPILOT_LIMITS.maxPassages) break;
        take(scope.onlyItemId, row);
      }
      for (const itemId of limitTo ?? []) {
        if (passages.length >= COPILOT_LIMITS.maxPassages) break;
        if (itemId === scope.onlyItemId || passages.some((p) => p.itemId === itemId)) continue;
        for (const row of passagesOf(itemId).slice(0, FILL_PER_LINKED)) take(itemId, row);
      }
    }
    return { passages: passages.slice(0, COPILOT_LIMITS.maxPassages), mode: header.mode, degraded: header.degraded, excludedNeverCloud: excluded };
  }

  return { retrieve };
}
