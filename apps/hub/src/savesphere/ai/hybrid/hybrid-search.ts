import type { Db } from '@dude-devtools/sqlite-store';
import { SaveSphereError, clampLimit } from '../../context.js';
import type { ItemView, ItemsService } from '../../items-service.js';
import { SEARCH_DEFAULT_LIMIT, locateSnippet, SEARCH_MAX_LIMIT, SEARCH_MAX_OFFSET, SEARCH_QUERY_MAX } from '../../search-service.js';
import { AI_CLASS_GUEST_EXCLUDED } from '../../sharing/provenance.js';
import type { SearchHit, SearchPage, SearchQuery, SearchService, SearchSnippet } from '../../search-service.js';
import type { PassageEmbedder } from '../embeddings/embed-core.js';
import { similarityOfDistance } from '../vectors/vector-constants.js';
import type { VectorStore } from '../vectors/vector-store.js';
import { applyLinkBoost, fuseRanks, topHitIds } from './rrf.js';

/**
 * Hybrid search (32-SS5, Milestone 1029; PD-255, PD-264): the keyword search of 32-SS2 (`search-service.ts`: `items_fts`, `doc_blocks_fts` and the derived passages) and the vector nearest-neighbour search over
 * `vectors.db`, fused by reciprocal rank fusion (`rrf.ts`) with a bounded link boost, behind one function.
 *
 * **Legs.** (a) The keyword leg IS `SearchService.search` (the best 200): its filters, its vault exclusion, its trash handling and its snippet builder, unchanged. (b) The vector leg embeds the query on this Hub (the local model
 * through the 1028 embedder; nothing leaves the host), asks `VectorStore.knnBatch` (a worker thread) for `k = 200` passages (800 when the query has a narrowing filter, because the filter is applied AFTER the scan: the scan costs about the same for any
 * `k` used here, see `VECTOR_CHUNK_SIZE`), drops those under the relevance floor and maps the rest to items in application code. **Concurrency.** The keyword leg runs on the Hub thread and the scan does not; what also overlaps is the query embedding, which runs in
 * a child process (the 1028 worker path) and is started BEFORE the keyword leg, so the keyword leg runs while the child works (the child's spawn steps need event-loop turns, so a long keyword leg delays them; the overlap is
 * real but not complete). An embedded query is remembered (64 queries) so a repeated search embeds nothing.
 *
 * **Authorization.** Every vector hit goes through `SearchService.allowedItemIds` (the SAME predicate as the keyword path: an `items` row of a searchable kind, so a vault id, which has no `items` row, never passes; not
 * in the trash unless asked; the type, tag, collection, date and archive filters) and is then checked against `doc_blocks` (the passage must still exist with the same content hash, so a deleted or edited block is never
 * returned from a stale vector). `vectors.db` alone never decides what is shown, and a vector for something that is no longer readable is simply dropped.
 *
 * **Result.** One entry per item (its best passage and kind), best first, paged over a fixed pool (at most 200 items per leg). An item found by the keyword leg keeps its highlighted snippet from the
 * existing builder; an item only the vector leg found gets a plain excerpt of its best passage with no highlight ranges (there is no matched word to mark). `score` is the negated fused score.
 *
 * **Degradation.** Whatever stops the vector leg (no model, no vector library, an empty or still-filling index, a failed or slow query embedding) answers the plain keyword search, with the reason in the header; it never
 * throws for it. The `fts` mode is the keyword search exactly as before and reads nothing of the vector component.
 */
export type SearchMode = 'hybrid' | 'fts' | 'semantic';
export type SearchDegraded = 'no-model' | 'vectors-unavailable' | 'backfill-running' | 'vectors-empty' | 'query-embed-failed';
export interface HybridQuery extends SearchQuery { mode?: SearchMode }

export interface HybridHit extends SearchHit {
  /** Which leg found it. */
  matchedBy: 'fts' | 'vector' | 'both';
}

export interface HybridHeader {
  mode: SearchMode;
  degraded: SearchDegraded | null;
  ftsHits: number;
  vectorHits: number;
  vectorCoverage: number | null;
  timingMs: { fts: number; embed: number; vector: number; total: number };
}

export interface HybridPage {
  /** `matchedBy` is set only on a hybrid or semantic answer. */
  results: Array<SearchHit & { matchedBy?: HybridHit['matchedBy'] }>;
  nextOffset: number | null;
  header: HybridHeader;
}

/** What the readiness check reads (the embeddings status, cached by the service). */
export interface HybridVectorStatus { vectors: number; passages: number; backfillRunning: boolean }

export interface HybridSearchDeps {
  db: Db;
  search: SearchService;
  items: Pick<ItemsService, 'getMany'>;
  store: VectorStore;
  /** The query embedder (a dedicated 1028 runner, so a query never queues behind a backfill batch). */
  embedder: PassageEmbedder;
  /** `ready` once the real embedding processor is registered (model installed, runtime present, vector library loads). */
  engine: () => 'ready' | 'missing';
  /** The vector, passage and backfill counts. Read at most every 30 s (every 2 s while the index is empty). */
  status: () => HybridVectorStatus;
  /** The text put before the query for the model (the bge retrieval instruction); a spec with the fake embedder passes ''. */
  queryPrefix?: string;
  queryTimeoutMs?: number;
  /** Milliseconds, monotonic (default `performance.now`). */
  clock?: () => number;
  tuning?: { statusTtlMs?: number; k?: number; kFiltered?: number; minSimilarity?: number };
}

export interface HybridSearchService {
  search(query: HybridQuery): Promise<HybridPage>;
}

/** The bge-small-en-v1.5 retrieval instruction for a short query (the spike's `lib-embed.mjs`); passages are embedded without it. */
export const HYBRID_QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';
/** Items each leg contributes, and so the depth paging reaches (at least this, at most twice it). Fixed, not grown with the offset, so pages never reorder each other. */
export const HYBRID_FTS_POOL = 200;
export const HYBRID_VECTOR_K = 200;
export const HYBRID_VECTOR_K_FILTERED = 800;
export const HYBRID_VECTOR_POOL = 200;
/**
 * The vector leg's relevance floor (Milestone 1091): a passage less similar to the query than this is not a match, so a word nobody wrote lists nothing instead of the nearest passages. NOT tuned on a real corpus
 * (an owed pass): bge-small puts unrelated text well above zero, so move it only with measurements.
 */
export const HYBRID_MIN_SIMILARITY = 0.5;
export const HYBRID_QUERY_TIMEOUT_MS = 6_000;
export const HYBRID_STATUS_TTL_MS = 30_000;
const EMPTY_STATUS_TTL_MS = 2_000;
const QUERY_CACHE_SIZE = 64;
const EXCERPT_CHARS = 200;
const ELLIPSIS = '…';

interface PassageRow { item_id: string; block_id: string; ordinal: number | bigint; kind: string; text: string; hash: string; ai_class: number | bigint }
interface VectorCandidate { itemId: string; blockId: string; kind: string; text: string }

const hasNarrowingFilter = (q: SearchQuery): boolean => q.type !== undefined || q.tag !== undefined || q.collectionId !== undefined || q.from !== undefined || q.to !== undefined || (q.archived !== undefined && q.archived !== 'any') || (q.trashed !== undefined && q.trashed !== false);

/** A plain excerpt of a passage: whitespace collapsed, at most `EXCERPT_CHARS`, cut at a word boundary with an ellipsis. */
export function passageExcerpt(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= EXCERPT_CHARS) return flat;
  let end = EXCERPT_CHARS;
  const space = flat.lastIndexOf(' ', end);
  if (space >= EXCERPT_CHARS * 0.6) end = space;
  const code = flat.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return `${flat.slice(0, end).trimEnd()}${ELLIPSIS}`;
}

export function createHybridSearch(deps: HybridSearchDeps): HybridSearchService {
  const { db, search: keyword, store } = deps;
  const clock = deps.clock ?? (() => performance.now());
  const prefix = deps.queryPrefix ?? HYBRID_QUERY_PREFIX;
  const timeoutMs = deps.queryTimeoutMs ?? HYBRID_QUERY_TIMEOUT_MS;
  const statusTtl = deps.tuning?.statusTtlMs ?? HYBRID_STATUS_TTL_MS;
  const kPlain = deps.tuning?.k ?? HYBRID_VECTOR_K;
  const kFiltered = deps.tuning?.kFiltered ?? HYBRID_VECTOR_K_FILTERED;
  const minSimilarity = deps.tuning?.minSimilarity ?? HYBRID_MIN_SIMILARITY;
  const round = (ms: number): number => Math.round(ms * 10) / 10;

  // ---- the vector component's state ---------------------------------------------------------------------------------------------------------------------------------
  let cached: { at: number; value: HybridVectorStatus } | undefined;
  const readStatus = (): HybridVectorStatus => {
    const at = clock();
    if (cached !== undefined && at - cached.at < (cached.value.vectors === 0 ? EMPTY_STATUS_TTL_MS : statusTtl)) return cached.value;
    let value: HybridVectorStatus;
    try { value = deps.status(); } catch { value = { vectors: 0, passages: 0, backfillRunning: false }; }
    cached = { at, value };
    return value;
  };
  const coverageOf = (status: HybridVectorStatus): number | null => (status.passages <= 0 ? null : Math.min(1, status.vectors / status.passages));

  /** Why the vector leg cannot run now, or null. Cheap: the engine flag, the store's state and a cached count. */
  function degradedReason(): { reason: SearchDegraded | null; coverage: number | null } {
    if (deps.engine() !== 'ready') return { reason: 'no-model', coverage: null };
    let opened = false;
    try { opened = store.available() && store.open(); } catch { return { reason: 'vectors-unavailable', coverage: null }; }
    if (!store.available()) return { reason: 'vectors-unavailable', coverage: null };
    const status = readStatus();
    if (!opened || status.vectors === 0) return { reason: status.backfillRunning ? 'backfill-running' : 'vectors-empty', coverage: coverageOf(status) };
    return { reason: null, coverage: coverageOf(status) };
  }

  // ---- the query embedding ------------------------------------------------------------------------------------------------------------------------------------------
  const queryCache = new Map<string, Float32Array>();
  async function embedQuery(text: string): Promise<Float32Array | null> {
    const hit = queryCache.get(text);
    if (hit !== undefined) { queryCache.delete(text); queryCache.set(text, hit); return hit; }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('query embedding timed out')); }, timeoutMs); });
      const windows = await Promise.race([deps.embedder.embed([`${prefix}${text}`], { signal: controller.signal }), timeout]);
      const vector = windows[0]?.[0];
      if (vector === undefined || vector.length === 0) return null;
      queryCache.set(text, vector);
      if (queryCache.size > QUERY_CACHE_SIZE) queryCache.delete(queryCache.keys().next().value as string);
      return vector;
    } catch {
      return null;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  // ---- the vector leg -----------------------------------------------------------------------------------------------------------------------------------------------
  /** The passages the hits point at, as they are NOW: by item and block, the `seq`-th row of that block id by ordinal, kept only when its content hash is the one the vector was made from. */
  function livePassages(pairs: ReadonlyArray<readonly [string, string]>): Map<string, PassageRow> {
    const out = new Map<string, PassageRow>();
    if (pairs.length === 0) return out;
    const rows = db.prepare(
      `SELECT d.item_id AS item_id, d.block_id AS block_id, d.ordinal AS ordinal, d.kind AS kind, d.text AS text, d.hash AS hash, d.ai_class AS ai_class
         FROM json_each(?) j JOIN doc_blocks d ON d.item_id = json_extract(j.value, '$[0]') AND d.block_id = json_extract(j.value, '$[1]') ORDER BY d.item_id, d.block_id, d.ordinal`,
    ).all(JSON.stringify(pairs)) as unknown as PassageRow[];
    let last = '';
    let seq = 0;
    for (const row of rows) {
      const group = `${row.item_id}\u0000${row.block_id}`;
      seq = group === last ? seq + 1 : 0;
      last = group;
      out.set(`${group}\u0000${seq}`, row);
    }
    return out;
  }

  async function vectorLeg(query: SearchQuery, vector: Float32Array): Promise<VectorCandidate[]> {
    const scale = store.modelMeta()?.scale ?? 0;
    const [scanned = []] = await store.knnBatch([vector], hasNarrowingFilter(query) ? kFiltered : kPlain);
    const hits = scanned.filter((hit) => similarityOfDistance(hit.distance, scale) >= minSimilarity);
    if (hits.length === 0) return [];
    const allowed = deps.search.allowedItemIds(query, [...new Set(hits.map((hit) => hit.itemId))]);
    const live = livePassages(hits.filter((hit) => allowed.has(hit.itemId)).map((hit) => [hit.itemId, hit.blockId] as const));
    const out: VectorCandidate[] = [];
    const seen = new Set<string>();
    for (const hit of hits) {
      if (!allowed.has(hit.itemId) || seen.has(hit.itemId)) continue;
      const row = live.get(`${hit.itemId}\u0000${hit.blockId}\u0000${hit.seq}`);
      // A passage a guest's policy excludes has no business in the vector leg, even before its vector is purged (PD-280).
      if (row === undefined || row.hash !== hit.contentHash || Number(row.ai_class) >= AI_CLASS_GUEST_EXCLUDED) continue;
      seen.add(hit.itemId);
      out.push({ itemId: hit.itemId, blockId: hit.blockId, kind: row.kind, text: row.text });
      if (out.length >= HYBRID_VECTOR_POOL) break;
    }
    return out;
  }

  /** Links between a top hit and a pool item, either direction, both ends live (not in the trash, not the vault: only `items` rows are in `links`). */
  function linkPairs(top: readonly string[], pool: readonly string[]): Array<[string, string]> {
    if (top.length === 0 || pool.length < 2) return [];
    const rows = db.prepare(
      `SELECT l.from_item_id AS a, l.to_item_id AS b FROM links l
         JOIN items x ON x.id = l.from_item_id AND x.trashed_at IS NULL JOIN items y ON y.id = l.to_item_id AND y.trashed_at IS NULL
        WHERE l.to_item_id IS NOT NULL
          AND ((l.from_item_id IN (SELECT value FROM json_each(?1)) AND l.to_item_id IN (SELECT value FROM json_each(?2)))
            OR (l.to_item_id IN (SELECT value FROM json_each(?1)) AND l.from_item_id IN (SELECT value FROM json_each(?2))))`,
    ).all(JSON.stringify(top), JSON.stringify(pool)) as unknown as Array<{ a: string; b: string }>;
    return rows.map((row) => [row.a, row.b]);
  }

  // ---- the search ----------------------------------------------------------------------------------------------------------------------------------------------------
  const headerOf = (header: Partial<HybridHeader> & Pick<HybridHeader, 'mode' | 'degraded'>, total: number): HybridHeader => ({
    ftsHits: 0, vectorHits: 0, vectorCoverage: null, ...header, timingMs: { fts: 0, embed: 0, vector: 0, ...header.timingMs, total: round(total) },
  });

  /** The plain keyword answer, with the header saying why. */
  function keywordAnswer(query: HybridQuery, degraded: SearchDegraded | null, coverage: number | null, t0: number): HybridPage {
    const started = clock();
    const page = keyword.search(query);
    const ftsMs = clock() - started;
    return { ...page, header: headerOf({ mode: 'fts', degraded, ftsHits: page.results.length, vectorCoverage: coverage, timingMs: { fts: round(ftsMs), embed: 0, vector: 0, total: 0 } }, clock() - t0) };
  }

  async function search(query: HybridQuery): Promise<HybridPage> {
    const t0 = clock();
    const requested: SearchMode = query.mode ?? 'hybrid';
    if (requested === 'fts') return keywordAnswer(query, null, null, t0);
    // The same input checks as the keyword search, before any leg runs.
    if (typeof query.q !== 'string' || query.q.length > SEARCH_QUERY_MAX) throw new SaveSphereError('invalid', 'The search text is missing or too long.');
    const limit = clampLimit(query.limit, SEARCH_DEFAULT_LIMIT, SEARCH_MAX_LIMIT);
    const offset = query.offset ?? 0;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > SEARCH_MAX_OFFSET) throw new SaveSphereError('invalid', `The offset must be between 0 and ${SEARCH_MAX_OFFSET}.`);
    keyword.allowedItemIds(query, []); // validates the filters (a date, a type) like a real search, before any leg runs
    const state = degradedReason();
    if (state.reason !== null) return keywordAnswer(query, state.reason, state.coverage, t0);
    const text = query.q.trim();
    if (text === '') {
      return { results: [], nextOffset: null, header: headerOf({ mode: requested, degraded: null, vectorCoverage: state.coverage }, clock() - t0) };
    }

    // The embedding starts first (its child process works while the keyword leg runs on this thread).
    const embedStart = clock();
    const embedding = embedQuery(text).then((vector) => ({ vector, ms: clock() - embedStart }));
    await new Promise<void>((resolve) => { setImmediate(resolve); });
    let fts: { page: SearchPage; ms: number } | undefined;
    if (requested === 'hybrid') {
      const ftsStart = clock();
      const page = keyword.search({ ...query, limit: HYBRID_FTS_POOL, offset: 0 }, HYBRID_FTS_POOL);
      fts = { page, ms: clock() - ftsStart };
    }
    const { vector, ms: embedMs } = await embedding;
    if (vector === null) return keywordAnswer(query, 'query-embed-failed', state.coverage, t0);

    const vectorStart = clock();
    let candidates: VectorCandidate[];
    try {
      candidates = await vectorLeg(query, vector);
    } catch (error) {
      if (error instanceof SaveSphereError) throw error;
      return keywordAnswer(query, 'vectors-unavailable', state.coverage, t0);
    }
    const vectorMs = clock() - vectorStart;

    const ftsHits = fts?.page.results ?? [];
    const ftsById = new Map(ftsHits.map((hit) => [hit.item.id, hit]));
    const vectorById = new Map(candidates.map((candidate) => [candidate.itemId, candidate]));
    const fused = fuseRanks({ fts: ftsHits.map((hit) => hit.item.id), vector: candidates.map((candidate) => candidate.itemId) });
    const ranked = applyLinkBoost(fused, linkPairs(topHitIds(fused), fused.map((entry) => entry.id)));

    const next = offset + limit;
    const slice = ranked.slice(offset, next);
    const needed = slice.filter((entry) => !ftsById.has(entry.id)).map((entry) => entry.id);
    const views = new Map<string, ItemView>(deps.items.getMany(needed).map((view) => [view.id, view]));
    const results: HybridHit[] = [];
    for (const entry of slice) {
      const ftsHit = ftsById.get(entry.id);
      const item = ftsHit?.item ?? views.get(entry.id);
      if (item === undefined) continue;
      const candidate = vectorById.get(entry.id);
      let snippet: SearchSnippet | null = ftsHit?.snippet ?? null;
      if (snippet === null && candidate !== undefined) {
        snippet = { blockId: candidate.blockId, kind: candidate.kind, text: passageExcerpt(candidate.text), ranges: [] };
        locateSnippet(db, entry.id, snippet);
      }
      results.push({ item, score: -entry.score, titleRanges: ftsHit?.titleRanges ?? [], snippet, matchedBy: ftsHit !== undefined && candidate !== undefined ? 'both' : ftsHit !== undefined ? 'fts' : 'vector' });
    }
    return {
      results,
      nextOffset: next < ranked.length && next <= SEARCH_MAX_OFFSET ? next : null,
      header: headerOf({ mode: requested, degraded: null, ftsHits: ftsHits.length, vectorHits: candidates.length, vectorCoverage: state.coverage, timingMs: { fts: round(fts?.ms ?? 0), embed: round(embedMs), vector: round(vectorMs), total: 0 } }, clock() - t0),
    };
  }

  return { search };
}
