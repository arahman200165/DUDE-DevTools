import { existsSync, rmSync, statSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { openSqliteDatabase, transaction } from '@dude-devtools/sqlite-store';
import { loadSqliteVecInto } from '../../../db/sqlite-vec.js';
import { createKnnWorker } from './knn-worker.js';
import type { SqliteVecState } from '../../../db/sqlite-vec.js';
import { VECTOR_CHUNK_SIZE, VECTOR_KNN_K_MAX, VECTOR_QUANTIZATIONS, VECTOR_SCHEMA_VERSION, dequantizeInt8, quantizeInt8 } from './vector-constants.js';
import type { VectorQuantization } from './vector-constants.js';

/**
 * The vector component (32-SS5, Milestone 1028; PD-255 amended by spike 1002): `<data>/vectors.db`, its own SQLite file in WAL, opened ONLY by this module. It sits outside the `savesphere.db` migration chain (its schema
 * is versioned by `vector_meta.schema_version`), is never `ATTACH`ed, never in a backup, an export, a support-bundle copy or a replica, and a Hub whose sqlite-vec library is absent never creates it: `available()` is false
 * and every call that needs the library throws the closed `vectors-unavailable` error.
 *
 * Layout. `block_vec` is a `vec0` table (`int8[<dimension>]`) whose rowid points at `block_vec_map`, a plain table of (item, block, seq, chunk) -> kind and content hash. A passage is identified by
 * (item id, block id, seq): `seq` is the rank among the item's passages that share one block id (an OCR page has several), `chunk` is the piece of a long passage that was split for the model (0 for a short one). One
 * rowid, one vector. Joins to the passages happen in application code (kNN -> rowids -> `block_vec_map`, nothing joins to `savesphere.db`), and a delete by item is one indexed statement.
 *
 * One model at a time. `vector_meta` records the model id, dimension, quantization, the fixed int8 scale, the tokenizer hash and the schema version; `ensureModel` with a different identity RESETS the store (drop and recreate), so
 * two models never mix. The vectors are derived data: nothing here is migrated, a model change or a restore is a rebuild by the pipeline's backfill.
 */
export type VectorStoreErrorCode = 'vectors-unavailable' | 'not-initialized' | 'unsupported-quantization' | 'invalid-meta' | 'dimension-mismatch';
export class VectorStoreError extends Error {
  readonly code: VectorStoreErrorCode;
  constructor(code: VectorStoreErrorCode, message: string) { super(message); this.name = 'VectorStoreError'; this.code = code; }
}

const MESSAGES: Readonly<Record<VectorStoreErrorCode, string>> = {
  'vectors-unavailable': 'Vector search is not available on this Hub (the sqlite-vec library is absent or did not load).',
  'not-initialized': 'The vector store has no model yet.',
  'unsupported-quantization': 'Only int8 vector storage is built.',
  'invalid-meta': 'The embedding model description is not valid.',
  'dimension-mismatch': 'A vector does not have the dimension of the stored model.',
};
const fail = (code: VectorStoreErrorCode): never => { throw new VectorStoreError(code, MESSAGES[code]); };
/** The closed `vectors-unavailable` error, for callers that check `available()` first. */
export const vectorsUnavailableError = (): VectorStoreError => new VectorStoreError('vectors-unavailable', MESSAGES['vectors-unavailable']);

/** What identifies the embedding model of a store. Anything that differs is a different model. */
export interface VectorModelMeta {
  modelId: string;
  dimension: number;
  quantization: VectorQuantization;
  /** The fixed global int8 scale (127 over the largest absolute component). */
  scale: number;
  /** A hash of the tokenizer files (part of the processor identity). */
  tokenizerHash: string;
}

/** The processor identity of PD-254: the model id, the quantization, the scale and the tokenizer hash. */
export const vectorProcessorIdentity = (meta: VectorModelMeta): string => `${meta.modelId}|${meta.quantization}|${meta.scale}|${meta.tokenizerHash}`;

export interface VectorKey { itemId: string; blockId: string; seq: number; chunk: number }
export interface VectorEntry extends VectorKey {
  /** The passage kind (`paragraph`, `property`, `ocr`, ...), for filters and the drift report. */
  kind: string;
  /** The `doc_blocks.hash` of the passage the vector was made from. */
  contentHash: string;
  /** The float vector; it is quantized with the stored scale on the way in. */
  vector: ArrayLike<number>;
}
export interface VectorRow extends VectorKey { rowid: number; kind: string; contentHash: string }
export interface KnnHit extends VectorKey { rowid: number; distance: number; kind: string; contentHash: string }
export interface KnnFilter {
  /** Only these items. */
  itemIds?: readonly string[];
  /** Never these items. */
  excludeItemIds?: readonly string[];
  /** Only these passage kinds. */
  kinds?: readonly string[];
}
export interface VectorStoreStatus {
  available: boolean;
  /** The sqlite-vec unavailable reason, which never carries more than the probe's own sentence. */
  unavailableReason: string | null;
  /** True when `vectors.db` exists and is open with a model. */
  initialized: boolean;
  model: VectorModelMeta | null;
  vectors: number;
  items: number;
  rebuiltAt: string | null;
  fileBytes: number;
}

export interface VectorStoreOptions {
  /** The absolute path of `vectors.db`. */
  file: string;
  now?: () => number;
  /** Loads the sqlite-vec library into a connection opened with `allowExtension`. The default is the Hub's pinned, hash-verified library; a spec injects an absent one. */
  loadLibrary?: (db: DatabaseSync) => SqliteVecState;
}

export interface VectorStore {
  /** Whether the library loads on this Hub (probed once, cached). False means no `vectors.db` is ever created. */
  available(): boolean;
  unavailableReason(): string | null;
  /** Opens an EXISTING `vectors.db` (creates nothing). Returns whether a store is open with a model. A no-op when the library is unavailable. */
  open(): boolean;
  /** Makes the store ready for `meta`: creates the file on first use, resets it when the stored model differs. Throws `vectors-unavailable` without the library. */
  ensureModel(meta: VectorModelMeta): { action: 'created' | 'reset' | 'unchanged' };
  modelMeta(): VectorModelMeta | null;
  /** Drops every vector and recreates the tables for `meta` (a model change, a rebuild). */
  reset(meta: VectorModelMeta): void;
  upsert(entries: readonly VectorEntry[]): { written: number };
  /** Removes every vector of an item. Returns how many rows went. */
  deleteByItem(itemId: string): number;
  /** Removes the vectors of the item's passages that are not in `live` (by block id, seq and content hash: a passage whose text changed is stale). Returns how many rows went. */
  deleteStale(itemId: string, live: ReadonlyArray<{ blockId: string; seq: number; contentHash: string }>): number;
  /** Removes every chunk of the named passages of an item. */
  deletePassages(itemId: string, passages: ReadonlyArray<{ blockId: string; seq: number }>): number;
  /** The `k` nearest passages (exact scan), nearest first, equal distances by rowid. The query vector is quantized with the stored scale. */
  knn(query: ArrayLike<number>, k: number, filter?: KnnFilter): KnnHit[];
  /** The `k` nearest passages of each query, scanned in a worker thread (Milestone 1091): the call a request path uses, so a scan never stalls the Hub. */
  knnBatch(queries: ReadonlyArray<ArrayLike<number>>, k: number): Promise<KnnHit[][]>;
  count(): number;
  countItems(): number;
  /** The vector rows of one item. */
  entriesOfItem(itemId: string): VectorRow[];
  /** The stored vector of one row, dequantized (Milestone 1032: near-duplicates compare an item's own vectors with its neighbours'). Undefined for an unknown row. */
  vectorOf(rowid: number): Float32Array | undefined;
  /** The next page of item ids that have vectors, in id order, after `after`. */
  itemIdsAfter(after: string | null, limit: number): string[];
  status(): VectorStoreStatus;
  close(): void;
  /** Closes the store and deletes `vectors.db` and its WAL files (a restore, a rebuild from nothing). Nothing else is touched. */
  destroy(): void;
}

const META_KEYS = ['schema_version', 'model_id', 'dimension', 'quantization', 'scale', 'tokenizer_hash', 'processor', 'rebuilt_at'] as const;

function validMeta(meta: VectorModelMeta): void {
  if (typeof meta.modelId !== 'string' || meta.modelId.length < 1 || meta.modelId.length > 128) fail('invalid-meta');
  if (!Number.isInteger(meta.dimension) || meta.dimension < 1 || meta.dimension > 4096) fail('invalid-meta');
  if (!Number.isFinite(meta.scale) || meta.scale <= 0 || meta.scale > 1e6) fail('invalid-meta');
  if (typeof meta.tokenizerHash !== 'string' || meta.tokenizerHash.length > 128) fail('invalid-meta');
  if (!(VECTOR_QUANTIZATIONS as readonly string[]).includes(meta.quantization)) fail('invalid-meta');
  if (meta.quantization !== 'int8') fail('unsupported-quantization');
}

const SCHEMA_META = 'CREATE TABLE vector_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT';
const SCHEMA_MAP = `CREATE TABLE block_vec_map (
  vec_rowid INTEGER PRIMARY KEY,
  item_id TEXT NOT NULL,
  block_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  chunk INTEGER NOT NULL,
  kind TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  UNIQUE (item_id, block_id, seq, chunk)
) STRICT;
CREATE INDEX idx_block_vec_map_item ON block_vec_map(item_id)`;

export function createVectorStore(options: VectorStoreOptions): VectorStore {
  const now = options.now ?? Date.now;
  const loadLibrary = options.loadLibrary ?? ((db: DatabaseSync): SqliteVecState => loadSqliteVecInto(db));
  let probed: SqliteVecState | undefined;
  let db: DatabaseSync | undefined;
  let meta: VectorModelMeta | null = null;
  let scale = 0;

  function probe(): SqliteVecState {
    if (probed !== undefined) return probed;
    const memory = openSqliteDatabase(':memory:', { allowExtension: true });
    try {
      probed = loadLibrary(memory);
    } catch (error) {
      probed = { available: false, reason: `loadExtension failed: ${error instanceof Error ? error.message : String(error)}` };
    } finally {
      memory.close();
    }
    return probed;
  }
  const available = (): boolean => probe().available;
  const requireAvailable = (): void => { if (!available()) fail('vectors-unavailable'); };

  function connect(): DatabaseSync {
    const connection = openSqliteDatabase(options.file, { allowExtension: true });
    const loaded = loadLibrary(connection);
    if (!loaded.available) {
      connection.close();
      probed = loaded;
      return fail('vectors-unavailable');
    }
    return connection;
  }

  function readMeta(connection: DatabaseSync): VectorModelMeta | null {
    const exists = connection.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'vector_meta'").get() !== undefined;
    if (!exists) return null;
    const map = new Map<string, string>();
    for (const row of connection.prepare('SELECT key, value FROM vector_meta').all() as unknown as Array<{ key: string; value: string }>) map.set(row.key, row.value);
    const version = Number(map.get('schema_version'));
    const dimension = Number(map.get('dimension'));
    const parsedScale = Number(map.get('scale'));
    const quantization = map.get('quantization');
    const modelId = map.get('model_id');
    if (version !== VECTOR_SCHEMA_VERSION || modelId === undefined || quantization !== 'int8' || !Number.isInteger(dimension) || !(parsedScale > 0)) return null;
    return { modelId, dimension, quantization, scale: parsedScale, tokenizerHash: map.get('tokenizer_hash') ?? '' };
  }

  function createSchema(connection: DatabaseSync, next: VectorModelMeta): void {
    transaction(connection, () => {
      connection.exec(SCHEMA_META);
      connection.exec(SCHEMA_MAP);
      connection.exec(`CREATE VIRTUAL TABLE block_vec USING vec0(embedding int8[${next.dimension}], chunk_size=${VECTOR_CHUNK_SIZE})`);
      const put = connection.prepare('INSERT INTO vector_meta(key, value) VALUES(?, ?)');
      const values: Record<(typeof META_KEYS)[number], string> = {
        schema_version: String(VECTOR_SCHEMA_VERSION), model_id: next.modelId, dimension: String(next.dimension), quantization: next.quantization, scale: String(next.scale),
        tokenizer_hash: next.tokenizerHash, processor: vectorProcessorIdentity(next), rebuilt_at: new Date(now()).toISOString(),
      };
      for (const key of META_KEYS) put.run(key, values[key]);
    });
  }

  function dropAll(connection: DatabaseSync): void {
    transaction(connection, () => {
      connection.exec('DROP TABLE IF EXISTS block_vec');
      connection.exec('DROP TABLE IF EXISTS block_vec_map');
      connection.exec('DROP TABLE IF EXISTS vector_meta');
    });
  }

  function adopt(connection: DatabaseSync, found: VectorModelMeta): void { db = connection; meta = found; scale = found.scale; }

  function open(): boolean {
    if (db !== undefined) return meta !== null;
    if (!available() || !existsSync(options.file)) return false;
    const connection = connect();
    const found = readMeta(connection);
    if (found === null) { connection.close(); return false; }
    adopt(connection, found);
    return true;
  }

  const same = (a: VectorModelMeta, b: VectorModelMeta): boolean => a.dimension === b.dimension && vectorProcessorIdentity(a) === vectorProcessorIdentity(b);

  function ensureModel(next: VectorModelMeta): { action: 'created' | 'reset' | 'unchanged' } {
    requireAvailable();
    validMeta(next);
    open();
    if (db === undefined) {
      // Either no file yet, or a file this store cannot read (another schema version, a damaged one): it holds only derived data, so it is started afresh.
      const connection = connect();
      const found = readMeta(connection);
      if (found === null) dropAll(connection);
      createSchema(connection, next);
      adopt(connection, next);
      return { action: 'created' };
    }
    if (meta !== null && same(meta, next)) return { action: 'unchanged' };
    reset(next);
    return { action: 'reset' };
  }

  function reset(next: VectorModelMeta): void {
    requireAvailable();
    validMeta(next);
    const connection = db ?? connect();
    dropAll(connection);
    createSchema(connection, next);
    adopt(connection, next);
  }

  function ready(): { connection: DatabaseSync; model: VectorModelMeta } {
    requireAvailable();
    if (db === undefined || meta === null) open();
    if (db === undefined || meta === null) return fail('not-initialized');
    return { connection: db, model: meta };
  }

  const rowidOf = (n: number | bigint): number => Number(n);

  function upsert(entries: readonly VectorEntry[]): { written: number } {
    const { connection, model } = ready();
    for (const entry of entries) if (entry.vector.length !== model.dimension) fail('dimension-mismatch');
    const find = connection.prepare('SELECT vec_rowid FROM block_vec_map WHERE item_id = ? AND block_id = ? AND seq = ? AND chunk = ?');
    const insertMap = connection.prepare('INSERT INTO block_vec_map(item_id, block_id, seq, chunk, kind, content_hash) VALUES(?, ?, ?, ?, ?, ?)');
    const updateMap = connection.prepare('UPDATE block_vec_map SET kind = ?, content_hash = ? WHERE vec_rowid = ?');
    const deleteVec = connection.prepare('DELETE FROM block_vec WHERE rowid = ?');
    const insertVec = connection.prepare('INSERT INTO block_vec(rowid, embedding) VALUES (?, vec_int8(?))');
    const quantized = new Int8Array(model.dimension);
    transaction(connection, () => {
      for (const entry of entries) {
        quantizeInt8(entry.vector, scale, quantized);
        const bytes = new Uint8Array(quantized.buffer, quantized.byteOffset, quantized.byteLength);
        const existing = find.get(entry.itemId, entry.blockId, entry.seq, entry.chunk) as { vec_rowid: number | bigint } | undefined;
        let rowid: number | bigint;
        if (existing !== undefined) {
          rowid = existing.vec_rowid;
          updateMap.run(entry.kind, entry.contentHash, rowid);
          deleteVec.run(BigInt(rowid));
        } else {
          rowid = insertMap.run(entry.itemId, entry.blockId, entry.seq, entry.chunk, entry.kind, entry.contentHash).lastInsertRowid;
        }
        insertVec.run(BigInt(rowid), bytes);
      }
    });
    return { written: entries.length };
  }

  function deleteRowids(connection: DatabaseSync, rowids: readonly number[]): number {
    if (rowids.length === 0) return 0;
    const deleteVec = connection.prepare('DELETE FROM block_vec WHERE rowid = ?');
    const deleteMap = connection.prepare('DELETE FROM block_vec_map WHERE vec_rowid = ?');
    transaction(connection, () => { for (const rowid of rowids) { deleteVec.run(BigInt(rowid)); deleteMap.run(rowid); } });
    return rowids.length;
  }

  function rowsOf(connection: DatabaseSync, itemId: string): VectorRow[] {
    return (connection.prepare('SELECT vec_rowid, item_id, block_id, seq, chunk, kind, content_hash FROM block_vec_map WHERE item_id = ? ORDER BY block_id, seq, chunk').all(itemId) as unknown as Array<{ vec_rowid: number | bigint; item_id: string; block_id: string; seq: number | bigint; chunk: number | bigint; kind: string; content_hash: string }>)
      .map((r) => ({ rowid: rowidOf(r.vec_rowid), itemId: r.item_id, blockId: r.block_id, seq: Number(r.seq), chunk: Number(r.chunk), kind: r.kind, contentHash: r.content_hash }));
  }

  function deleteByItem(itemId: string): number {
    if (db === undefined && !open()) return 0;
    const { connection } = ready();
    return deleteRowids(connection, rowsOf(connection, itemId).map((r) => r.rowid));
  }

  function deleteStale(itemId: string, live: ReadonlyArray<{ blockId: string; seq: number; contentHash: string }>): number {
    if (db === undefined && !open()) return 0;
    const { connection } = ready();
    const keep = new Set(live.map((p) => `${p.blockId}\u0000${p.seq}\u0000${p.contentHash}`));
    return deleteRowids(connection, rowsOf(connection, itemId).filter((r) => !keep.has(`${r.blockId}\u0000${r.seq}\u0000${r.contentHash}`)).map((r) => r.rowid));
  }

  function deletePassages(itemId: string, passages: ReadonlyArray<{ blockId: string; seq: number }>): number {
    if (db === undefined && !open()) return 0;
    const { connection } = ready();
    const drop = new Set(passages.map((p) => `${p.blockId}\u0000${p.seq}`));
    return deleteRowids(connection, rowsOf(connection, itemId).filter((r) => drop.has(`${r.blockId}\u0000${r.seq}`)).map((r) => r.rowid));
  }

  function allowedRowids(connection: DatabaseSync, filter: KnnFilter): number[] {
    const where: string[] = [];
    const params: string[] = [];
    if (filter.itemIds !== undefined) { where.push(`item_id IN (SELECT value FROM json_each(?))`); params.push(JSON.stringify(filter.itemIds)); }
    if (filter.excludeItemIds !== undefined && filter.excludeItemIds.length > 0) { where.push(`item_id NOT IN (SELECT value FROM json_each(?))`); params.push(JSON.stringify(filter.excludeItemIds)); }
    if (filter.kinds !== undefined) { where.push(`kind IN (SELECT value FROM json_each(?))`); params.push(JSON.stringify(filter.kinds)); }
    const sql = `SELECT vec_rowid FROM block_vec_map${where.length === 0 ? '' : ` WHERE ${where.join(' AND ')}`}`;
    return (connection.prepare(sql).all(...params) as unknown as Array<{ vec_rowid: number | bigint }>).map((r) => rowidOf(r.vec_rowid));
  }

  function knn(query: ArrayLike<number>, k: number, filter?: KnnFilter): KnnHit[] {
    const { connection, model } = ready();
    if (query.length !== model.dimension) fail('dimension-mismatch');
    const limit = Math.min(VECTOR_KNN_K_MAX, Math.max(0, Math.trunc(k)));
    if (limit === 0) return [];
    const quantized = quantizeInt8(query, scale);
    const bytes = new Uint8Array(quantized.buffer, quantized.byteOffset, quantized.byteLength);
    let raw: Array<{ rowid: number | bigint; distance: number }>;
    const hasFilter = filter !== undefined && (filter.itemIds !== undefined || (filter.excludeItemIds?.length ?? 0) > 0 || filter.kinds !== undefined);
    if (hasFilter) {
      const allowed = allowedRowids(connection, filter);
      if (allowed.length === 0) return [];
      raw = connection.prepare('SELECT rowid, distance FROM block_vec WHERE embedding MATCH vec_int8(?) AND k = ? AND rowid IN (SELECT value FROM json_each(?))').all(bytes, limit, JSON.stringify(allowed)) as unknown as typeof raw;
    } else {
      raw = connection.prepare('SELECT rowid, distance FROM block_vec WHERE embedding MATCH vec_int8(?) AND k = ?').all(bytes, limit) as unknown as typeof raw;
    }
    if (raw.length === 0) return [];
    // The join to the passages is done here, in application code: one lookup per hit (at most 4,096), no SQL join to savesphere.db.
    const lookup = connection.prepare('SELECT item_id, block_id, seq, chunk, kind, content_hash FROM block_vec_map WHERE vec_rowid = ?');
    const hits: KnnHit[] = [];
    for (const hit of raw) {
      const row = lookup.get(rowidOf(hit.rowid)) as { item_id: string; block_id: string; seq: number | bigint; chunk: number | bigint; kind: string; content_hash: string } | undefined;
      if (row === undefined) continue;
      hits.push({ rowid: rowidOf(hit.rowid), distance: hit.distance, itemId: row.item_id, blockId: row.block_id, seq: Number(row.seq), chunk: Number(row.chunk), kind: row.kind, contentHash: row.content_hash });
    }
    // The library's order among equal distances depends on its chunking, so ties are ordered by rowid.
    return hits.sort((a, b) => a.distance - b.distance || a.rowid - b.rowid);
  }

  const scanner = createKnnWorker<KnnHit>();

  async function knnBatch(queries: ReadonlyArray<ArrayLike<number>>, k: number): Promise<KnnHit[][]> {
    const { model } = ready();
    for (const query of queries) if (query.length !== model.dimension) fail('dimension-mismatch');
    const limit = Math.min(VECTOR_KNN_K_MAX, Math.max(0, Math.trunc(k)));
    if (limit === 0 || queries.length === 0) return queries.map(() => []);
    const loaded = probe();
    if (!loaded.available) return fail('vectors-unavailable');
    const bytes = queries.map((query) => new Uint8Array(quantizeInt8(query, scale).buffer));
    return scanner.scan({ file: options.file, library: loaded.path, queries: bytes, k: limit });
  }

  const scalar = (connection: DatabaseSync, sql: string): number => Number((connection.prepare(sql).get() as { n: number | bigint }).n);

  const status = (): VectorStoreStatus => {
    const base = { available: available(), unavailableReason: probed !== undefined && !probed.available ? probed.reason : null };
    const fileBytes = existsSync(options.file) ? statSync(options.file).size : 0;
    if (!base.available || (db === undefined && !open()) || db === undefined || meta === null) return { ...base, initialized: false, model: null, vectors: 0, items: 0, rebuiltAt: null, fileBytes };
    const rebuilt = db.prepare("SELECT value FROM vector_meta WHERE key = 'rebuilt_at'").get() as { value: string } | undefined;
    return { ...base, initialized: true, model: meta, vectors: scalar(db, 'SELECT COUNT(*) AS n FROM block_vec_map'), items: scalar(db, 'SELECT COUNT(DISTINCT item_id) AS n FROM block_vec_map'), rebuiltAt: rebuilt?.value ?? null, fileBytes };
  };

  function close(): void {
    scanner.close();
    if (db !== undefined) { try { db.close(); } catch { /* already closed */ } }
    db = undefined; meta = null; scale = 0;
  }

  return {
    available, unavailableReason: () => (probe().available ? null : (probed as { reason: string }).reason),
    open, ensureModel, modelMeta: () => { open(); return meta; }, reset, upsert, deleteByItem, deleteStale, deletePassages, knn, knnBatch,
    count: () => { const { connection } = ready(); return scalar(connection, 'SELECT COUNT(*) AS n FROM block_vec_map'); },
    countItems: () => { const { connection } = ready(); return scalar(connection, 'SELECT COUNT(DISTINCT item_id) AS n FROM block_vec_map'); },
    entriesOfItem: (itemId) => { const { connection } = ready(); return rowsOf(connection, itemId); },
    vectorOf: (rowid) => {
      const { connection, model } = ready();
      const row = connection.prepare('SELECT embedding FROM block_vec WHERE rowid = ?').get(rowid) as { embedding: Uint8Array } | undefined;
      if (row === undefined || row.embedding.byteLength !== model.dimension) return undefined;
      return dequantizeInt8(new Int8Array(row.embedding.buffer, row.embedding.byteOffset, row.embedding.byteLength), model.scale);
    },
    itemIdsAfter: (after, limit) => {
      const { connection } = ready();
      return (connection.prepare('SELECT DISTINCT item_id FROM block_vec_map WHERE (? IS NULL OR item_id > ?) ORDER BY item_id LIMIT ?').all(after, after, Math.max(1, Math.trunc(limit))) as unknown as Array<{ item_id: string }>).map((r) => r.item_id);
    },
    status, close,
    destroy: () => { close(); for (const suffix of ['', '-wal', '-shm']) rmSync(`${options.file}${suffix}`, { force: true }); },
  };
}

