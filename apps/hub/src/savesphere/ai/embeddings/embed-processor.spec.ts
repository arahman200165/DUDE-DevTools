import { afterEach, describe, expect, it } from 'vitest';
import { fakeEmbedding } from '@dude-devtools/savesphere-ai';
import { AiJobFailure } from '../pipeline/failures.js';
import { createAiTriggers } from '../pipeline/triggers.js';
import { openPipelineFixture, sha } from '../pipeline/pipeline-fixture.js';
import type { PipelineFixture } from '../pipeline/pipeline-fixture.js';
import { embeddablePassagesOf } from '../vectors/passages.js';
import { REAL_LIBRARY_SKIP_NOTE, TEST_MODEL, openStoreHarness, realLibraryLoads } from '../vectors/vectors-fixture.js';
import type { StoreHarness } from '../vectors/vectors-fixture.js';
import { VECTOR_DEFAULT_INT8_SCALE } from '../vectors/vector-constants.js';
import { EMBEDDING_MODEL_META, EMBED_PROCESSOR_NAME } from './embed-constants.js';
import { createEmbedProcessor, embedProcessorVersion } from './embed-processor.js';
import { createFakeEmbedder } from './embedder-fixture.js';

/**
 * Milestone 1028 (PD-254, PD-255): the real `ai.embed` processor over a fake in-process embedder (the `savesphere-ai` fake provider's hash-based unit vectors) and the real sqlite-vec library: identity, idempotency (the same
 * content hash is never embedded twice), a version change re-queues lazily, the vectors of removed or changed passages are deleted, the vault and the trash are skipped, an absent model fails closed with
 * `model-not-installed`, the 8,000-character cap, and the backfill end to end with a kNN over the fixture corpus.
 */
const fixtures: PipelineFixture[] = [];
const stores: StoreHarness[] = [];
afterEach(() => { while (fixtures.length > 0) fixtures.pop()!.close(); while (stores.length > 0) stores.pop()!.cleanup(); });
const signal = new AbortController().signal;
const errorOf = async (work: Promise<unknown>): Promise<{ code?: string; message: string; retryable: boolean }> => {
  try { await work; } catch (e) { return { code: (e as { code?: string }).code, message: (e as Error).message, retryable: !(e instanceof AiJobFailure) }; }
  throw new Error('expected a failure');
};

function world(options: { modelReady?: boolean; meta?: typeof TEST_MODEL } = {}) {
  const f = openPipelineFixture({ tasks: ['embeddings'] });
  fixtures.push(f);
  const h = openStoreHarness();
  stores.push(h);
  const embedder = createFakeEmbedder({ windowChars: 1000 });
  const state = { ready: options.modelReady ?? true };
  const make = (meta = options.meta ?? EMBEDDING_MODEL_META) => createEmbedProcessor({ store: h.store, embedder, modelReady: async () => state.ready, ensureModel: (m) => { h.store.ensureModel(m); }, meta });
  f.pipeline.registerAiProcessor(make());
  /** Runs (and removes) every queued `ai.embed` job, as the queue runner would. Returns the outcomes. */
  const drain = async (): Promise<Array<Record<string, unknown>>> => {
    const out: Array<Record<string, unknown>> = [];
    for (const job of f.jobs('ai.embed').filter((j) => j.state === 'queued')) {
      const result = await f.pipeline.runJob('ai.embed', JSON.parse(job.payload_json), 1, signal);
      out.push(result.data as Record<string, unknown>);
      f.db.prepare('DELETE FROM jobs WHERE id = ?').run(job.id);
    }
    return out;
  };
  return { f, h, embedder, state, make, drain };
}

describe('the processor identity', () => {
  it('has a stable name and a version derived from the model id, quantization, scale and tokenizer hash (at most 32 characters)', () => {
    const version = embedProcessorVersion();
    expect(EMBED_PROCESSOR_NAME).toBe('embed.bge-small-en-v1.5');
    expect(version).toMatch(/^1-[0-9a-f]{12}$/);
    expect(version.length).toBeLessThanOrEqual(32);
    expect(embedProcessorVersion()).toBe(version);
    expect(EMBEDDING_MODEL_META).toMatchObject({ dimension: 384, quantization: 'int8', scale: VECTOR_DEFAULT_INT8_SCALE });
    expect(EMBEDDING_MODEL_META.modelId).toMatch(/^bge-small-en-v1\.5-onnx-int8-[0-9a-f]{8}$/);
    for (const change of [{ modelId: 'other-model' }, { scale: 100 }, { tokenizerHash: 'different' }, { quantization: 'float32' as const }]) {
      expect(embedProcessorVersion({ ...EMBEDDING_MODEL_META, ...change })).not.toBe(version);
    }
  });
});

describe('the embeddings task needs no provider (the local model)', () => {
  it('may be switched on without one, while every other task still needs a provider', () => {
    const f = openPipelineFixture({ tasks: [] });
    fixtures.push(f);
    expect(f.ai.settings.update({ tasks: { embeddings: { enabled: true } } }, f.OWNER).tasks.embeddings).toMatchObject({ enabled: true });
    expect(() => f.ai.settings.update({ tasks: { summaries: { enabled: true } } }, f.OWNER)).toThrow(/Choose a provider/);
    // Transcription is the Hub's own local program too (Milestone 1033): it may be on with no provider.
    expect(f.ai.settings.update({ tasks: { transcription: { enabled: true } } }, f.OWNER).tasks.transcription.enabled).toBe(true);
  });
});

describe.skipIf(!realLibraryLoads)(`the embedding processor${realLibraryLoads ? '' : ` (${REAL_LIBRARY_SKIP_NOTE})`}`, () => {
  it('embeds every passage of an item, writes the vectors with their content hashes and one pointer artifact with provenance', async () => {
    const w = world();
    const id = w.f.note(['alpha beta gamma', 'delta epsilon']);
    w.f.pipeline.enqueueItem('ai.embed', id);
    const [outcome] = await w.drain();
    expect(outcome).toMatchObject({ outcome: 'recorded', kind: 'ai.embed' });
    const passages = embeddablePassagesOf(w.f.db, id);
    expect(w.h.store.entriesOfItem(id).map((r) => [r.blockId, r.seq, r.chunk, r.contentHash])).toEqual(passages.map((p) => [p.blockId, p.seq, 0, p.hash]));
    const artifacts = await w.f.pipeline.derivedOf(id);
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]).toMatchObject({ kind: 'embedding', state: 'ok', processor: EMBED_PROCESSOR_NAME, version: embedProcessorVersion(), provider: 'local', model: EMBEDDING_MODEL_META.modelId });
    expect(JSON.stringify(artifacts)).not.toContain('alpha');
    expect(w.h.store.modelMeta()).toMatchObject({ modelId: EMBEDDING_MODEL_META.modelId, dimension: 384 });
  });

  it('is idempotent: the same content hash is never embedded twice, and a second job reports unchanged', async () => {
    const w = world();
    const id = w.f.note(['one', 'two']);
    w.f.pipeline.enqueueItem('ai.embed', id);
    await w.drain();
    expect(w.embedder.calls).toHaveLength(1);
    // The backfill finds nothing to do, and an explicit job is a no-op.
    expect(await w.f.pipeline.backfillTick()).toMatchObject({ results: expect.arrayContaining([expect.objectContaining({ kind: 'ai.embed', queued: 0 })]) });
    w.f.pipeline.enqueueItem('ai.embed', id);
    expect(await w.drain()).toEqual([expect.objectContaining({ outcome: 'unchanged' })]);
    expect(w.embedder.calls).toHaveLength(1);
  });

  it('re-embeds only the passages that changed, and deletes the vectors of blocks that no longer exist', async () => {
    const w = world();
    const id = w.f.note(['keep me', 'change me', 'remove me']);
    w.f.pipeline.enqueueItem('ai.embed', id);
    await w.drain();
    w.f.setText(id, ['keep me', 'changed text now']);
    w.f.pipeline.enqueueItem('ai.embed', id);
    const [outcome] = await w.drain();
    expect(outcome).toMatchObject({ outcome: 'recorded' });
    expect(w.embedder.calls.at(-1)).toEqual(['changed text now']);
    const held = w.h.store.entriesOfItem(id);
    expect(held.map((r) => r.blockId)).toEqual(['b0', 'b1']);
    expect(held.map((r) => r.contentHash)).toEqual([sha('keep me'), sha('changed text now')]);
    // Still exactly one pointer: the replacement superseded the old one.
    expect(await w.f.pipeline.derivedOf(id)).toHaveLength(1);
  });

  it('splits a long passage into windows (chunks) and caps a passage at 8,000 characters', async () => {
    const w = world();
    const long = `${'word '.repeat(1200)}end`; // about 6,000 characters: 7 windows of at most 1,000
    const huge = 'x'.repeat(12_000);
    const id = w.f.note([long, huge, 'short']);
    w.f.pipeline.enqueueItem('ai.embed', id);
    const [outcome] = await w.drain();
    expect(outcome).toMatchObject({ outcome: 'recorded' });
    const rows = w.h.store.entriesOfItem(id);
    expect(rows.filter((r) => r.blockId === 'b0').map((r) => r.chunk)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(rows.filter((r) => r.blockId === 'b1')).toHaveLength(8); // 8,000 characters, never 12,000
    expect(rows.filter((r) => r.blockId === 'b2')).toHaveLength(1);
    expect(w.embedder.calls[0]?.[1]).toHaveLength(12_000); // the processor hands the text over; the cap is the embedder's (capPassageText)
    // A passage that shrank to one window leaves no stale second chunk.
    w.f.setText(id, ['tiny', huge, 'short']);
    w.f.pipeline.enqueueItem('ai.embed', id);
    await w.drain();
    expect(w.h.store.entriesOfItem(id).filter((r) => r.blockId === 'b0')).toHaveLength(1);
  });

  it('a new processor version re-queues lazily by the backfill and the old pointer goes only when the new one exists', async () => {
    const w = world();
    const id = w.f.note(['stable text']);
    w.f.pipeline.enqueueItem('ai.embed', id);
    await w.drain();
    const before = embedProcessorVersion();
    // A different scale is a different model identity: a new version, queued by the backfill and not before.
    const next = { ...EMBEDDING_MODEL_META, scale: 200 };
    w.f.pipeline.registerAiProcessor(w.make(next));
    expect(w.f.jobs('ai.embed').filter((j) => j.state === 'queued')).toHaveLength(0);
    expect(w.h.store.count()).toBe(1);
    expect(await w.f.pipeline.derivedOf(id)).toMatchObject([{ version: before }]);
    const tick = await w.f.pipeline.backfillTick();
    expect(tick.results.find((r) => r.kind === 'ai.embed')).toMatchObject({ queued: 1 });
    expect(await w.drain()).toEqual([expect.objectContaining({ outcome: 'recorded' })]);
    expect(w.h.store.modelMeta()).toMatchObject({ scale: 200 }); // a different model identity resets the store, then it is refilled
    expect(w.h.store.count()).toBe(1);
    expect(await w.f.pipeline.derivedOf(id)).toMatchObject([{ version: embedProcessorVersion(next) }]);
  });

  it('skips the vault and the trash: nothing is enqueued, a stray job is skipped, and the sweep removes their vectors', async () => {
    const w = world();
    const trashed = w.f.note(['to be trashed']);
    w.f.pipeline.enqueueItem('ai.embed', trashed);
    await w.drain();
    expect(w.h.store.entriesOfItem(trashed)).toHaveLength(1);
    w.f.db.prepare("UPDATE items SET trashed_at = '2026-12-17T10:00:00.000Z' WHERE id = ?").run(trashed);
    w.f.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES('v1', 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), 't', 't')").run();
    expect(w.f.pipeline.enqueueItem('ai.embed', trashed)).toEqual([]);
    expect(w.f.pipeline.enqueueItem('ai.embed', 'v1')).toEqual([]);
    const triggers = createAiTriggers({ pipeline: w.f.pipeline, db: w.f.db, now: w.f.now });
    triggers.onContentWritten('v1');
    expect(w.f.jobs('ai.embed')).toEqual([]);
    const stray = await w.f.pipeline.runJob('ai.embed', { itemId: 'v1', contentHash: sha('x'), processor: `${EMBED_PROCESSOR_NAME}@${embedProcessorVersion()}` }, 1, signal);
    expect(stray.data).toMatchObject({ outcome: 'skipped', reason: 'item-unavailable' });
    expect(w.embedder.calls).toHaveLength(1);
    // The orphan sweep (the maintenance tick's extra step) deletes the trashed item's vectors.
    const { createEmbeddingsService } = await import('../vectors/embeddings-service.js');
    const service = createEmbeddingsService({ ctx: w.f.ctx, store: w.h.store, pipeline: w.f.pipeline });
    expect(service.sweepOrphans()).toEqual({ checked: 1, removed: 1 });
    expect(w.h.store.count()).toBe(0);
    expect(w.f.rows("SELECT COUNT(*) AS n FROM derived_artifacts WHERE kind = 'embedding'")).toEqual([{ n: 0 }]); // the "already embedded" pointer goes with them
  });

  it('the sweep removes the vector of a passage whose text changed, even when nothing re-embeds it', async () => {
    const w = world();
    const id = w.f.note(['the first block', 'the second block']);
    w.f.pipeline.enqueueItem('ai.embed', id);
    await w.drain();
    w.f.db.prepare("UPDATE doc_blocks SET text = 'edited', hash = 'edited-hash' WHERE item_id = ? AND ordinal = 0").run(id);
    const { createEmbeddingsService } = await import('../vectors/embeddings-service.js');
    const service = createEmbeddingsService({ ctx: w.f.ctx, store: w.h.store, pipeline: w.f.pipeline });
    expect(service.sweepOrphans()).toEqual({ checked: 1, removed: 1 });
    expect(w.h.store.count()).toBe(1);
  });

  it('fails closed with the non-retryable `model-not-installed` when the model is absent, and writes nothing', async () => {
    const w = world({ modelReady: false });
    const id = w.f.note(['needs the model']);
    w.f.pipeline.enqueueItem('ai.embed', id);
    const job = w.f.jobs('ai.embed')[0]!;
    const error = await errorOf(w.f.pipeline.runJob('ai.embed', JSON.parse(job.payload_json), 1, signal));
    expect(error).toMatchObject({ code: 'model-not-installed', retryable: false });
    expect(error.message.startsWith('model-not-installed:')).toBe(true);
    expect(w.embedder.calls).toEqual([]);
    expect(w.h.store.status().initialized).toBe(false);
    expect(await w.f.pipeline.derivedOf(id)).toEqual([]);
  });

  it('maps engine failures to closed codes: a timeout is retried, a missing runtime is engine-missing, an out-of-memory kill is input-too-large', async () => {
    const w = world();
    const id = w.f.note(['text']);
    const payload = (): unknown => JSON.parse(w.f.jobs('ai.embed').filter((j) => j.state === 'queued')[0]!.payload_json);
    w.f.pipeline.enqueueItem('ai.embed', id);
    for (const [code, expected] of [['timeout', { code: 'timeout', retryable: true }], ['runtime-missing', { code: 'engine-missing', retryable: false }], ['out-of-memory', { code: 'input-too-large', retryable: false }]] as const) {
      w.embedder.failNext(code, code === 'timeout');
      const error = await errorOf(w.f.pipeline.runJob('ai.embed', payload(), 1, signal));
      expect(error, code).toMatchObject(expected);
    }
  });

  it('runs the backfill end to end over a fixture corpus and answers a kNN with the neighbour', async () => {
    const w = world();
    const corpus = [
      ['quantum physics particles wave energy', 'cooking pasta tomato basil garlic'], ['football match goal striker league season'], ['basil garlic olive oil recipe dinner'],
      ['particles wave energy lab experiment'], ['season league football referee penalty'],
    ];
    const ids = corpus.map((paragraphs) => w.f.note(paragraphs));
    const trashed = w.f.note(['discarded entirely']);
    w.f.db.prepare("UPDATE items SET trashed_at = '2026-12-17T10:00:00.000Z' WHERE id = ?").run(trashed);
    // The model is installed: the backfill walks the items (in bounded steps) and queues one job per item with passages; draining them fills vectors.db.
    let queued = 0;
    for (let i = 0; i < 10; i += 1) { const tick = await w.f.pipeline.backfillTick(); queued += tick.results.find((r) => r.kind === 'ai.embed')!.queued; if (w.f.pipeline.status().kinds.find((k) => k.kind === 'ai.embed')!.backfill?.state === 'done') break; }
    expect(queued).toBe(ids.length);
    const outcomes = await w.drain();
    expect(outcomes).toHaveLength(ids.length);
    expect(outcomes.every((o) => o['outcome'] === 'recorded')).toBe(true);
    expect(w.h.store.countItems()).toBe(ids.length);
    expect(w.h.store.count()).toBe(6); // six passages in five items
    const query = Float32Array.from(fakeEmbedding('football league goal'));
    const hits = w.h.store.knn(query, 3);
    expect(hits[0]!.itemId).toBe(ids[1]);
    expect(hits.slice(0, 2).map((h) => h.itemId).sort()).toEqual([ids[1], ids[4]].sort());
    // The drift check is clean afterwards.
    const { runDriftCheck } = await import('../vectors/drift.js');
    expect(runDriftCheck({ db: w.f.db, store: w.h.store, now: w.f.now, expectedModel: EMBEDDING_MODEL_META })).toMatchObject({ comparable: true, missing: 0, stale: 0, orphaned: 0, modelMismatch: false });
    // And the status of the backfill is done; a drained corpus queues nothing more.
    await w.f.pipeline.backfillTick();
    expect(w.f.jobs('ai.embed').filter((j) => j.state === 'queued')).toEqual([]);
  });
});
