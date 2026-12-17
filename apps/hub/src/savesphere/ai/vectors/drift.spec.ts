import { afterEach, describe, expect, it } from 'vitest';
import { openPipelineFixture, sha } from '../pipeline/pipeline-fixture.js';
import type { PipelineFixture } from '../pipeline/pipeline-fixture.js';
import { runDriftCheck } from './drift.js';
import { embeddablePassagesOf } from './passages.js';
import { REAL_LIBRARY_SKIP_NOTE, TEST_MODEL, openStoreHarness, realLibraryLoads, seededVectors } from './vectors-fixture.js';
import type { StoreHarness } from './vectors-fixture.js';

/**
 * Milestone 1028 (PD-255): the drift check compares vectors.db with the passage table by an application query and reports missing, stale, orphaned and model-mismatched vectors; the vault and the trash are excluded by
 * construction; a repair enqueues `ai.embed` through the pipeline and deletes orphans. Runs over a real savesphere.db and the real sqlite-vec library.
 */
const fixtures: PipelineFixture[] = [];
const stores: StoreHarness[] = [];
afterEach(() => { while (fixtures.length > 0) fixtures.pop()!.close(); while (stores.length > 0) stores.pop()!.cleanup(); });

function world() {
  const f = openPipelineFixture({ tasks: ['summaries', 'embeddings'] });
  fixtures.push(f);
  const h = openStoreHarness();
  stores.push(h);
  h.store.ensureModel(TEST_MODEL);
  let n = 0;
  /** Embeds every embeddable passage of an item as the (future) embedding processor would: one vector per passage. */
  const embed = (itemId: string): void => {
    const passages = embeddablePassagesOf(f.db, itemId);
    const vectors = seededVectors(Math.max(1, passages.length), 384, 1000 + (n += 1));
    h.store.upsert(passages.map((p, i) => ({ itemId, blockId: p.blockId, seq: p.seq, chunk: 0, kind: p.kind, contentHash: p.hash, vector: vectors[i]! })));
  };
  const drift = (extra: Partial<Parameters<typeof runDriftCheck>[0]> = {}) => runDriftCheck({ db: f.db, store: h.store, now: f.now, ...extra });
  return { f, h, embed, drift };
}

describe.skipIf(!realLibraryLoads)(`drift check${realLibraryLoads ? '' : ` (${REAL_LIBRARY_SKIP_NOTE})`}`, () => {
  it('is clean when every embeddable passage has its vector, and counts them (a chunked passage is one passage)', () => {
    const w = world();
    const a = w.f.note(['alpha one', 'alpha two']);
    const b = w.f.note(['beta']);
    w.embed(a); w.embed(b);
    // A second chunk of a long passage: still one passage, no drift.
    const first = embeddablePassagesOf(w.f.db, a)[0]!;
    w.h.store.upsert([{ itemId: a, blockId: first.blockId, seq: first.seq, chunk: 1, kind: first.kind, contentHash: first.hash, vector: seededVectors(1, 384, 5)[0]! }]);
    expect(w.drift()).toMatchObject({ comparable: true, items: 2, passages: 3, vectors: 4, missing: 0, stale: 0, orphaned: 0, itemsToEmbed: 0, modelMismatch: false });
  });

  it('reports a passage with no vector as missing and counts the item once', () => {
    const w = world();
    const a = w.f.note(['one']);
    w.embed(a);
    w.f.setText(a, ['one', 'two', 'three']);
    expect(w.drift()).toMatchObject({ passages: 3, missing: 2, stale: 0, orphaned: 0, itemsToEmbed: 1 });
    const b = w.f.note(['never embedded']);
    expect(b).toBeDefined();
    expect(w.drift()).toMatchObject({ missing: 3, itemsToEmbed: 2 });
  });

  it('reports a passage whose text changed since its vector as stale', () => {
    const w = world();
    const a = w.f.note(['original text', 'untouched']);
    w.embed(a);
    w.f.db.prepare("UPDATE doc_blocks SET text = 'edited text', hash = ? WHERE item_id = ? AND block_id = 'b0'").run(sha('edited text'), a);
    expect(w.drift()).toMatchObject({ passages: 2, missing: 0, stale: 1, orphaned: 0, itemsToEmbed: 1 });
  });

  it('reports a vector whose passage is gone as orphaned, and every vector of a trashed item or a vault id', () => {
    const w = world();
    const a = w.f.note(['keep', 'remove me']);
    const trashed = w.f.note(['will be trashed']);
    w.embed(a); w.embed(trashed);
    w.f.db.prepare("DELETE FROM doc_blocks WHERE item_id = ? AND block_id = 'b1'").run(a);
    w.f.db.prepare("UPDATE items SET trashed_at = '2026-12-17T10:00:00.000Z' WHERE id = ?").run(trashed);
    // A vault item: no `items` row, but a vector for its id (a future bug, or a crafted file) is an orphan and its passage can never be "missing".
    w.f.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES('vault-1', 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), 't', 't')").run();
    w.h.store.upsert([{ itemId: 'vault-1', blockId: 'b0', seq: 0, chunk: 0, kind: 'paragraph', contentHash: 'x', vector: seededVectors(1, 384, 8)[0]! }]);
    const report = w.drift();
    expect(report).toMatchObject({ items: 1, passages: 1, missing: 0, stale: 0, orphaned: 3 });
    expect(embeddablePassagesOf(w.f.db, trashed)).toEqual([]);
    expect(embeddablePassagesOf(w.f.db, 'vault-1')).toEqual([]);
  });

  it('never embeds a summary or a blank passage, and finds property, ocr and annotation passages', () => {
    const w = world();
    const a = w.f.note(['body']);
    const insert = (ordinal: number, blockId: string, kind: string, text: string): void => { w.f.db.prepare('INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, ?, ?, ?, ?, ?)').run(a, ordinal, blockId, kind, text, sha(text)); };
    insert(1_000_000_000, 's.x', 'summary', 'a summary');
    insert(1_000_000_001, 'p1.art', 'ocr', 'ocr line one');
    insert(1_000_000_002, 'p1.art', 'ocr', 'ocr line two'); // the same block id twice: seq 0 and 1
    insert(1_000_000_003, 't5.art', 'transcript', '   ');
    insert(2_000_000_000, 'ann1', 'annotation', 'margin note');
    insert(3_000_000_000, 'prop:status', 'property', 'status: done');
    const passages = embeddablePassagesOf(w.f.db, a);
    expect(passages.map((p) => `${p.kind}:${p.blockId}:${p.seq}`)).toEqual(['paragraph:b0:0', 'ocr:p1.art:0', 'ocr:p1.art:1', 'annotation:ann1:0', 'property:prop:status:0']);
    expect(w.drift()).toMatchObject({ passages: 5, missing: 5 });
  });

  it('reports a model mismatch against the expected model', () => {
    const w = world();
    const a = w.f.note(['x']);
    w.embed(a);
    expect(w.drift({ expectedModel: TEST_MODEL }).modelMismatch).toBe(false);
    expect(w.drift({ expectedModel: { ...TEST_MODEL, modelId: 'a-newer-model' } }).modelMismatch).toBe(true);
    expect(w.drift({ expectedModel: { ...TEST_MODEL, tokenizerHash: 'other' } }).modelMismatch).toBe(true);
    expect(w.drift().modelMismatch).toBe(false);
  });

  it('is not comparable without a store, and creates nothing', () => {
    const w = world();
    const none = openStoreHarness({ loadLibrary: () => ({ available: false, reason: 'vec0.so not found at /x' }) });
    stores.push(none);
    expect(runDriftCheck({ db: w.f.db, store: none.store, now: w.f.now })).toMatchObject({ comparable: false, missing: 0 });
    const empty = openStoreHarness();
    stores.push(empty);
    expect(runDriftCheck({ db: w.f.db, store: empty.store, now: w.f.now }).comparable).toBe(false); // the library loads but no model was ever set: no file
  });

  it('repair enqueues ai.embed for missing and stale items through the pipeline and deletes orphans; a second check is clean of orphans', () => {
    const w = world();
    // The embed processor is a fail-closed stub until its engine exists; a real (here fake) one makes the pipeline queue work.
    w.f.pipeline.registerAiProcessor({ kind: 'ai.embed', name: 'embed.fake', version: '1', run: () => Promise.resolve({ outcome: 'unchanged' as const }) });
    const stale = w.f.note(['will change']);
    const missing = w.f.note(['one']);
    const gone = w.f.note(['will be trashed']);
    w.embed(stale); w.embed(missing); w.embed(gone);
    w.f.db.prepare("UPDATE doc_blocks SET text = 'changed', hash = ? WHERE item_id = ?").run(sha('changed'), stale);
    w.f.setText(missing, ['one', 'added']);
    w.f.db.prepare("UPDATE items SET trashed_at = '2026-12-17T10:00:00.000Z' WHERE id = ?").run(gone);
    const queued: string[] = [];
    const report = w.drift({
      repair: true,
      enqueueItem: (itemId) => { const outcomes = w.f.pipeline.enqueueItem('ai.embed', itemId); if (outcomes.some((o) => o.state === 'queued')) queued.push(itemId); return outcomes.some((o) => o.state === 'queued'); },
    });
    expect(report).toMatchObject({ missing: 1, stale: 1, orphaned: 1, itemsToEmbed: 2, repair: { enqueuedItems: 2, skippedItems: 0, orphansDeleted: 1 } });
    expect(queued.sort()).toEqual([stale, missing].sort());
    expect(w.f.jobs('ai.embed')).toHaveLength(2);
    expect(w.h.store.entriesOfItem(gone)).toEqual([]);
    expect(w.drift()).toMatchObject({ orphaned: 0, missing: 1, stale: 1 }); // the jobs have not run: only the orphan is repaired here
  });
});
