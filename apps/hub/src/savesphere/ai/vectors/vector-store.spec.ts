import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { VECTOR_DEFAULT_INT8_SCALE, VECTOR_INT8_MAX_ABS, dequantizeInt8, quantizeInt8 } from './vector-constants.js';
import { VectorStoreError, vectorProcessorIdentity } from './vector-store.js';
import type { VectorEntry } from './vector-store.js';
import { REAL_LIBRARY_SKIP_NOTE, TEST_MODEL, bruteForceNearest, openStoreHarness, realLibraryLoads, seededVectors } from './vectors-fixture.js';
import type { StoreHarness } from './vectors-fixture.js';

/**
 * Milestone 1028 (PD-255 as amended by spike 1002): the vector component. The absent-library path is injected, so it runs everywhere; the rest runs against the real, hash-pinned sqlite-vec library and is skipped with a
 * clear message on a machine where it cannot load (it loads on Windows x64 after `npm run hub:sqlite-vec`, and on the glibc Docker image).
 */
const open: StoreHarness[] = [];
afterEach(() => { while (open.length > 0) open.pop()!.cleanup(); });
const harness = (options?: Parameters<typeof openStoreHarness>[0]): StoreHarness => { const h = openStoreHarness(options); open.push(h); return h; };
const code = (work: () => unknown): string | undefined => { try { work(); } catch (e) { return (e as VectorStoreError).code; } return undefined; };

const entry = (itemId: string, blockId: string, vector: ArrayLike<number>, extra: Partial<VectorEntry> = {}): VectorEntry => ({ itemId, blockId, seq: 0, chunk: 0, kind: 'paragraph', contentHash: `h-${itemId}-${blockId}`, vector, ...extra });

describe('quantization (the fixed global scale)', () => {
  it('uses the scale 235.9 (127 over the largest unit-vector component 0.538), fills the int8 range with a unit vector and clamps', () => {
    expect(VECTOR_DEFAULT_INT8_SCALE).toBe(235.9);
    expect(VECTOR_INT8_MAX_ABS).toBeCloseTo(127 / 235.9, 12);
    const v = [0, 0.001, -0.001, 0.25, -VECTOR_INT8_MAX_ABS, VECTOR_INT8_MAX_ABS, 5, -5, Number.NaN, Number.POSITIVE_INFINITY];
    const q = quantizeInt8(v);
    expect([...q]).toEqual([0, 0, 0, 59, -127, 127, 127, -127, 0, 0]);
    // Inside the representable range the error is at most half a step (0.5 / scale); outside it clamps to the end of the range.
    const back = dequantizeInt8(q);
    for (const i of [0, 1, 2, 3, 4, 5]) expect(Math.abs((back[i] as number) - (v[i] as number))).toBeLessThanOrEqual(0.5 / VECTOR_DEFAULT_INT8_SCALE + 1e-9);
    expect(back[6]).toBeCloseTo(VECTOR_INT8_MAX_ABS, 3);
  });

  it('quantizes a query with the same scale the store records (an explicit scale is honoured)', () => {
    expect([...quantizeInt8([1, 2], 2)]).toEqual([2, 4]);
  });
});

describe('an absent library (injected): available() is false, nothing is ever created, every call is a closed error', () => {
  it('reports unavailable and creates no vectors.db', async () => {
    const h = harness({ loadLibrary: () => ({ available: false, reason: 'vec0.so not found at /opt/x/vec0.so' }) });
    expect(h.store.available()).toBe(false);
    expect(h.store.unavailableReason()).toContain('not found');
    expect(h.store.open()).toBe(false);
    expect(h.store.modelMeta()).toBeNull();
    expect(code(() => h.store.ensureModel(TEST_MODEL))).toBe('vectors-unavailable');
    expect(code(() => h.store.upsert([entry('a', 'b', new Float32Array(384))]))).toBe('vectors-unavailable');
    expect(code(() => h.store.knn(new Float32Array(384), 3))).toBe('vectors-unavailable');
    await expect(h.store.knnBatch([new Float32Array(384)], 3)).rejects.toMatchObject({ code: 'vectors-unavailable' });
    expect(code(() => h.store.count())).toBe('vectors-unavailable');
    expect(h.store.deleteByItem('a')).toBe(0);
    expect(h.store.status()).toMatchObject({ available: false, initialized: false, vectors: 0, fileBytes: 0 });
    expect(existsSync(h.file)).toBe(false);
  });

  it('treats a library that throws while loading as unavailable too', () => {
    const h = harness({ loadLibrary: () => { throw new Error('boom'); } });
    expect(h.store.available()).toBe(false);
    expect(h.store.unavailableReason()).toContain('loadExtension failed');
    expect(existsSync(h.file)).toBe(false);
  });
});

describe.skipIf(!realLibraryLoads)(`the vector store over the real sqlite-vec library${realLibraryLoads ? '' : ` (${REAL_LIBRARY_SKIP_NOTE})`}`, () => {
  it('loads the pinned library, creates the file only when a model is set, and records the model, scale and identity', () => {
    const h = harness();
    expect(h.store.available()).toBe(true);
    expect(h.store.open()).toBe(false); // no file yet: open creates nothing
    expect(existsSync(h.file)).toBe(false);
    expect(h.store.ensureModel(TEST_MODEL)).toEqual({ action: 'created' });
    expect(existsSync(h.file)).toBe(true);
    expect(h.store.modelMeta()).toEqual(TEST_MODEL);
    expect(vectorProcessorIdentity(TEST_MODEL)).toBe(`bge-small-en-v1.5-int8|int8|${VECTOR_DEFAULT_INT8_SCALE}|tok-a`);
    expect(h.store.ensureModel(TEST_MODEL)).toEqual({ action: 'unchanged' });
    expect(h.store.status()).toMatchObject({ available: true, initialized: true, vectors: 0, items: 0, model: TEST_MODEL });
    // A new store on the same file reads the model back (WAL file, its own meta table, no migration chain).
    const again = h.reopen();
    expect(again.open()).toBe(true);
    expect(again.modelMeta()).toEqual(TEST_MODEL);
  });

  it('scans in the worker thread with the answers of the in-thread scan, and again after a close', async () => {
    const h = harness();
    h.store.ensureModel(TEST_MODEL);
    const vectors = seededVectors(50);
    h.store.upsert(vectors.map((v, i) => entry(`item-${i}`, 'b', v, { contentHash: `h${i}` })));
    const queries = seededVectors(3, 384, 99);
    expect(await h.store.knnBatch(queries, 5)).toEqual(queries.map((q) => h.store.knn(q, 5)));
    h.store.close();
    expect((await h.store.knnBatch([vectors[7] as Float32Array], 1))[0]![0]!.itemId).toBe('item-7');
  });

  it('chunks a new store finely and orders equal distances by rowid, in the thread and in the worker', async () => {
    const h = harness();
    h.store.ensureModel(TEST_MODEL);
    const [v, other] = seededVectors(2) as [Float32Array, Float32Array];
    // 300 identical vectors span three chunks; one different vector sits among them.
    h.store.upsert(Array.from({ length: 300 }, (_, i) => entry(`item-${i}`, 'b', i === 5 ? other : v)));
    const db = new DatabaseSync(h.file, { readOnly: true });
    try {
      expect((db.prepare("SELECT sql FROM sqlite_master WHERE name = 'block_vec'").get() as { sql: string }).sql).toContain('chunk_size=128');
    } finally {
      db.close();
    }
    const rowids = h.store.knn(v, 299).map((hit) => hit.rowid);
    expect(rowids).toEqual(Array.from({ length: 300 }, (_, i) => i + 1).filter((n) => n !== 6));
    expect((await h.store.knnBatch([v], 299))[0]!.map((hit) => hit.rowid)).toEqual(rowids);
  });

  it('is exact: recall@10 is 1.0 against a brute-force scan over 2,000 rows, with the distances of the scan', () => {
    const h = harness();
    h.store.ensureModel(TEST_MODEL);
    const vectors = seededVectors(2000);
    const q = vectors.map((v) => quantizeInt8(v, TEST_MODEL.scale));
    const entries = vectors.map((v, i) => entry(`item-${Math.floor(i / 4)}`, `b${i % 4}`, v, { contentHash: `h${i}` }));
    for (let i = 0; i < entries.length; i += 500) expect(h.store.upsert(entries.slice(i, i + 500))).toEqual({ written: 500 });
    expect(h.store.count()).toBe(2000);
    expect(h.store.countItems()).toBe(500);
    const queries = seededVectors(25, 384, 99);
    let found = 0;
    for (const query of queries) {
      const expected = bruteForceNearest(vectors.map((_, i) => ({ id: `item-${Math.floor(i / 4)}/b${i % 4}`, q: q[i] as Int8Array })), quantizeInt8(query, TEST_MODEL.scale), 10);
      const hits = h.store.knn(query, 10);
      expect(hits).toHaveLength(10);
      const got = new Set(hits.map((x) => `${x.itemId}/${x.blockId}`));
      for (const e of expected) if (got.has(e.id)) found += 1;
      hits.forEach((hit, i) => expect(hit.distance).toBeCloseTo((expected[i] as { distance: number }).distance, 3));
    }
    expect(found / (queries.length * 10)).toBe(1);
  });

  it('maps rowids to block keys in application code (item, block, seq, chunk, kind, content hash)', () => {
    const h = harness();
    h.store.ensureModel(TEST_MODEL);
    const [v0, v1] = seededVectors(2);
    h.store.upsert([entry('i1', 'blk', v0!, { seq: 2, chunk: 1, kind: 'ocr', contentHash: 'ch' }), entry('i2', 'other', v1!)]);
    expect(h.store.knn(v0!, 1)[0]).toMatchObject({ itemId: 'i1', blockId: 'blk', seq: 2, chunk: 1, kind: 'ocr', contentHash: 'ch', distance: 0 });
  });

  it('upserts by key: a second write replaces the vector, keeps the row count and updates the hash', () => {
    const h = harness();
    h.store.ensureModel(TEST_MODEL);
    const [a, b] = seededVectors(2);
    h.store.upsert([entry('i', 'b', a!, { contentHash: 'old' })]);
    h.store.upsert([entry('i', 'b', b!, { contentHash: 'new' })]);
    expect(h.store.count()).toBe(1);
    expect(h.store.knn(b!, 1)[0]).toMatchObject({ distance: 0, contentHash: 'new' });
    expect(h.store.knn(a!, 1)[0]!.distance).toBeGreaterThan(100);
  });

  it('deletes by item, deletes stale passages (changed text, gone passages) and named passages', () => {
    const h = harness();
    h.store.ensureModel(TEST_MODEL);
    const v = seededVectors(7);
    h.store.upsert([
      entry('a', 'b0', v[0]!, { contentHash: 'h0' }), entry('a', 'b1', v[1]!, { contentHash: 'h1' }), entry('a', 'b2', v[2]!, { contentHash: 'h2' }),
      entry('a', 'b2', v[3]!, { contentHash: 'h2', chunk: 1 }), entry('b', 'b0', v[4]!), entry('b', 'b1', v[5]!), entry('c', 'b0', v[6]!),
    ]);
    // b0 unchanged, b1's text changed, b2 gone: only b0 survives (b2's two chunks both go).
    expect(h.store.deleteStale('a', [{ blockId: 'b0', seq: 0, contentHash: 'h0' }, { blockId: 'b1', seq: 0, contentHash: 'CHANGED' }])).toBe(3);
    expect(h.store.entriesOfItem('a').map((r) => r.blockId)).toEqual(['b0']);
    expect(h.store.deletePassages('b', [{ blockId: 'b1', seq: 0 }])).toBe(1);
    expect(h.store.entriesOfItem('b').map((r) => r.blockId)).toEqual(['b0']);
    expect(h.store.deleteByItem('a')).toBe(1);
    expect(h.store.deleteByItem('a')).toBe(0);
    expect(h.store.count()).toBe(2);
    // The deleted rows are gone from the scan too, not only from the map.
    expect(h.store.knn(v[0]!, 10).map((x) => x.itemId).sort()).toEqual(['b', 'c']);
  });

  it('filters a scan by item, by excluded item and by passage kind, without losing the exact nearest of the allowed set', () => {
    const h = harness();
    h.store.ensureModel(TEST_MODEL);
    const v = seededVectors(60, 384, 21);
    h.store.upsert(v.map((x, i) => entry(`item-${i % 6}`, `b${i}`, x, { kind: i % 2 === 0 ? 'paragraph' : 'ocr' })));
    const query = seededVectors(1, 384, 5)[0]!;
    const only = h.store.knn(query, 5, { itemIds: ['item-1', 'item-2'] });
    expect(only.length).toBe(5);
    expect(only.every((x) => x.itemId === 'item-1' || x.itemId === 'item-2')).toBe(true);
    const oracle = bruteForceNearest(v.flatMap((x, i) => (i % 6 === 1 || i % 6 === 2 ? [{ id: `item-${i % 6}/b${i}`, q: quantizeInt8(x, TEST_MODEL.scale) }] : [])), quantizeInt8(query, TEST_MODEL.scale), 5);
    expect(only.map((x) => `${x.itemId}/${x.blockId}`)).toEqual(oracle.map((o) => o.id));
    expect(h.store.knn(query, 60, { excludeItemIds: ['item-0'] }).some((x) => x.itemId === 'item-0')).toBe(false);
    expect(h.store.knn(query, 60, { kinds: ['ocr'] })).toHaveLength(30);
    expect(h.store.knn(query, 5, { itemIds: ['nobody'] })).toEqual([]);
    expect(h.store.knn(query, 0)).toEqual([]);
  });

  it('a different model resets the store: two models never mix (model id, tokenizer hash, scale or dimension)', () => {
    const h = harness();
    h.store.ensureModel(TEST_MODEL);
    const v = seededVectors(3);
    h.store.upsert(v.map((x, i) => entry('a', `b${i}`, x)));
    expect(h.store.count()).toBe(3);
    for (const [changed, expected] of [
      [{ modelId: 'another-model' }, 0], [{ tokenizerHash: 'tok-b' }, 0], [{ scale: 0.25 }, 0],
    ] as const) {
      h.store.upsert(v.map((x, i) => entry('a', `b${i}`, x)));
      expect(h.store.ensureModel({ ...h.store.modelMeta()!, ...changed })).toEqual({ action: 'reset' });
      expect(h.store.count()).toBe(expected);
    }
    // A new dimension recreates the vec0 table with it; a vector of the old size is refused.
    const small = { ...TEST_MODEL, dimension: 8, modelId: 'tiny' };
    expect(h.store.ensureModel(small)).toEqual({ action: 'reset' });
    expect(code(() => h.store.upsert([entry('a', 'b', new Float32Array(384))]))).toBe('dimension-mismatch');
    h.store.upsert([entry('a', 'b', Float32Array.from({ length: 8 }, (_, i) => i * 10))]);
    expect(h.store.knn(Float32Array.from({ length: 8 }, (_, i) => i * 10), 1)[0]).toMatchObject({ itemId: 'a', distance: 0 });
    expect(code(() => h.store.knn(new Float32Array(384), 1))).toBe('dimension-mismatch');
    // The reset is durable: a reopened store holds the new model and no old vectors.
    const again = h.reopen();
    expect(again.open()).toBe(true);
    expect(again.modelMeta()).toMatchObject({ modelId: 'tiny', dimension: 8 });
    expect(again.count()).toBe(1);
  });

  it('reset(meta) empties the store and stamps the rebuild time; float32 and a malformed model are refused', () => {
    let clock = Date.parse('2026-12-17T10:00:00Z');
    const h = harness({ now: () => clock });
    h.store.ensureModel(TEST_MODEL);
    h.store.upsert([entry('a', 'b', seededVectors(1)[0]!)]);
    clock += 60_000;
    h.store.reset(TEST_MODEL);
    expect(h.store.count()).toBe(0);
    expect(h.store.status().rebuiltAt).toBe('2026-12-17T10:01:00.000Z');
    expect(code(() => h.store.ensureModel({ ...TEST_MODEL, quantization: 'float32' }))).toBe('unsupported-quantization');
    expect(code(() => h.store.ensureModel({ ...TEST_MODEL, dimension: 0 }))).toBe('invalid-meta');
    expect(code(() => h.store.ensureModel({ ...TEST_MODEL, scale: -1 }))).toBe('invalid-meta');
    expect(code(() => h.store.ensureModel({ ...TEST_MODEL, modelId: '' }))).toBe('invalid-meta');
  });

  it('keeps the vectors across a reopen and pages item ids in order', () => {
    const h = harness();
    h.store.ensureModel(TEST_MODEL);
    const v = seededVectors(5);
    h.store.upsert(['c', 'a', 'e', 'b', 'd'].map((id, i) => entry(id, 'b', v[i]!)));
    const again = h.reopen();
    expect(again.open()).toBe(true);
    expect(again.count()).toBe(5);
    expect(again.itemIdsAfter(null, 2)).toEqual(['a', 'b']);
    expect(again.itemIdsAfter('b', 10)).toEqual(['c', 'd', 'e']);
  });

  it('starts afresh over a file it cannot read (derived data): the next ensureModel recreates it', () => {
    const h = harness();
    h.store.ensureModel(TEST_MODEL);
    h.store.close();
    // Damage the metadata so it no longer names a schema version this build knows.
    const second = h.reopen();
    expect(second.open()).toBe(true);
    second.close();
    const raw = new DatabaseSync(h.file);
    raw.exec("UPDATE vector_meta SET value = '999' WHERE key = 'schema_version'");
    raw.close();
    const third = h.reopen();
    expect(third.open()).toBe(false);
    expect(third.ensureModel(TEST_MODEL)).toEqual({ action: 'created' });
    expect(third.count()).toBe(0);
  });

  it('destroy() deletes vectors.db and its WAL files and nothing else', () => {
    const h = harness();
    h.store.ensureModel(TEST_MODEL);
    h.store.upsert([entry('a', 'b', seededVectors(1)[0]!)]);
    h.store.destroy();
    expect(existsSync(h.file)).toBe(false);
    expect(existsSync(`${h.file}-wal`)).toBe(false);
    expect(h.reopen().open()).toBe(false);
  });
});

