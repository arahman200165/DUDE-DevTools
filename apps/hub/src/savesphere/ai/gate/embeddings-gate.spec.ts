import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeEmbedding } from '@dude-devtools/savesphere-ai';
import { HUB_DERIVED_DATA_FILES, SAVESPHERE_SNAPSHOT_SPEC, createScrubbedSnapshotFile } from '../../../backup/snapshot.js';
import { readFeed } from '../../change-feed.js';
import { openPipelineFixture, sha } from '../pipeline/pipeline-fixture.js';
import type { PipelineFixture } from '../pipeline/pipeline-fixture.js';
import { EMBEDDING_MODEL_META } from '../embeddings/embed-constants.js';
import { createEmbedProcessor, embedProcessorVersion } from '../embeddings/embed-processor.js';
import { createFakeEmbedder } from '../embeddings/embedder-fixture.js';
import type { FakeEmbedder } from '../embeddings/embedder-fixture.js';
import { openHybridFixture } from '../hybrid/hybrid-fixture.js';
import { runDriftCheck } from '../vectors/drift.js';
import { createEmbeddingsService } from '../vectors/embeddings-service.js';
import type { EmbeddingsService } from '../vectors/embeddings-service.js';
import { dropEmbeddingArtifacts, removeVectorsFiles } from '../vectors/restore-support.js';
import { quantizeInt8 } from '../vectors/vector-constants.js';
import { REAL_LIBRARY_SKIP_NOTE, TEST_MODEL, openStoreHarness, realLibraryLoads, seeded } from '../vectors/vectors-fixture.js';
import type { StoreHarness } from '../vectors/vectors-fixture.js';

/**
 * Milestone 1034, Track C gate (PD-255, PD-264, PD-265): the vector component end to end over a seeded fixture corpus, a real `savesphere.db`, the real sqlite-vec library and an in-process fake embedder (no model, no
 * native runtime). It complements `embed-processor.spec`, `drift.spec` and `vectors-backup.spec` by driving the whole life cycle through the pipeline: a full backfill, drift after delete / trash / vault flips and its
 * repair, a model change that never mixes models, the two-step rebuild, a restore (no `vectors.db`, no pointers) that rebuilds, the proof that no backup, support copy, replica feed or export path can reach
 * `vectors.db`, and a Hub whose vector library cannot load, where nothing throws and every search answers the keyword search.
 */
const fixtures: PipelineFixture[] = [];
const stores: StoreHarness[] = [];
const dirs: string[] = [];
afterEach(() => {
  while (fixtures.length > 0) fixtures.pop()!.close();
  while (stores.length > 0) stores.pop()!.cleanup();
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const signal = new AbortController().signal;
const OWNER = { kind: 'owner' as const, id: 'owner-1' };
const VAULT_SENTINEL = 'VAULT-SENTINEL-EMBED-8675309';
const insertVault = (f: PipelineFixture, id: string): void => {
  f.db.prepare("INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES(?, 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), zeroblob(16), 't', 't')").run(id);
};

const VOCAB = ['quantum', 'particle', 'harvest', 'tomato', 'league', 'striker', 'glacier', 'orbit', 'basil', 'ledger', 'compiler', 'kernel', 'violin', 'sonata', 'tundra', 'lantern', 'cobalt', 'meadow', 'turbine', 'sextant'];
/** A deterministic corpus: `n` notes of 1 to 3 paragraphs of seeded vocabulary words, one of them long enough to span several windows. */
function corpus(n: number, seed = 11): string[][] {
  const { u } = seeded(seed);
  const words = (count: number): string => Array.from({ length: count }, () => VOCAB[Math.floor(u() * VOCAB.length)]).join(' ');
  return Array.from({ length: n }, (_v, i) => Array.from({ length: 1 + (i % 3) }, (_w, p) => words(i === 3 && p === 0 ? 450 : 6 + Math.floor(u() * 10))));
}

function world(options: { itemCount?: number; meta?: typeof EMBEDDING_MODEL_META; harness?: StoreHarness } = {}) {
  const f = openPipelineFixture({ tasks: ['embeddings'] });
  fixtures.push(f);
  const h = options.harness ?? openStoreHarness();
  if (options.harness === undefined) stores.push(h);
  const embedder: FakeEmbedder = createFakeEmbedder({ windowChars: 1000 });
  const state = { store: h.store };
  const make = (meta = options.meta ?? EMBEDDING_MODEL_META, store = state.store) => createEmbedProcessor({ store, embedder, modelReady: async () => true, ensureModel: (m) => { store.ensureModel(m); }, meta });
  f.pipeline.registerAiProcessor(make());
  const service: EmbeddingsService = createEmbeddingsService({ ctx: f.ctx, store: h.store, pipeline: f.pipeline, expectedModel: () => options.meta ?? EMBEDDING_MODEL_META });
  const ids = corpus(options.itemCount ?? 30).map((paragraphs, i) => f.note(paragraphs, `Note ${i}`));
  const drain = async (): Promise<number> => {
    let ran = 0;
    for (const job of f.jobs('ai.embed').filter((j) => j.state === 'queued')) {
      await f.pipeline.runJob('ai.embed', JSON.parse(job.payload_json), 1, signal);
      f.db.prepare('DELETE FROM jobs WHERE id = ?').run(job.id);
      ran += 1;
    }
    return ran;
  };
  /** Walks the lazy backfill and runs what it queues until the corpus is fully embedded. */
  const fill = async (): Promise<void> => {
    for (let i = 0; i < 80; i += 1) {
      await f.pipeline.backfillTick();
      const ran = await drain();
      const backfill = f.pipeline.status().kinds.find((k) => k.kind === 'ai.embed')?.backfill;
      if (ran === 0 && backfill?.state === 'done') return;
    }
    throw new Error('the backfill did not finish');
  };
  const drift = () => runDriftCheck({ db: f.db, store: h.store, now: f.now, expectedModel: options.meta ?? EMBEDDING_MODEL_META });
  return { f, h, embedder, make, service, ids, drain, fill, drift, state };
}

describe.skipIf(!realLibraryLoads)(`vectors.db rebuild and drift end to end${realLibraryLoads ? '' : ` (${REAL_LIBRARY_SKIP_NOTE})`}`, () => {
  it('a full backfill embeds every embeddable passage of every readable item and the drift check is clean; the vault and the trash are never embedded', async () => {
    const w = world();
    // An item whose text holds the sentinel and which is a vault item from the start (it has passages AND a vault row).
    const vaulted = w.f.note([`vault text ${VAULT_SENTINEL}`]);
    insertVault(w.f, vaulted);
    const trashed = w.f.note([`trashed text TRASHED-SENTINEL-1`]);
    w.f.db.prepare("UPDATE items SET trashed_at = '2026-12-17T10:00:00.000Z' WHERE id = ?").run(trashed);
    await w.fill();
    expect(w.h.store.countItems()).toBe(w.ids.length);
    expect(w.drift()).toMatchObject({ comparable: true, items: w.ids.length, missing: 0, stale: 0, orphaned: 0, itemsToEmbed: 0, modelMismatch: false });
    // The long passage of item 3 spans several windows (chunks) of the one passage.
    expect(w.h.store.entriesOfItem(w.ids[3]!).filter((r) => r.chunk > 0).length).toBeGreaterThan(0);
    expect(w.h.store.entriesOfItem(vaulted)).toEqual([]);
    expect(w.h.store.entriesOfItem(trashed)).toEqual([]);
    expect(JSON.stringify(w.embedder.calls)).not.toMatch(/SENTINEL/);
    expect(w.service.status()).toMatchObject({ available: true, initialized: true, vectorItems: w.ids.length, engine: 'ready', model: { modelId: EMBEDDING_MODEL_META.modelId } });
    // One pointer artifact per embedded item, never one for the vault or the trash.
    expect(w.f.rows("SELECT COUNT(*) AS n FROM derived_artifacts WHERE kind = 'embedding'")[0]).toEqual({ n: w.ids.length });
    // Idempotent: a second walk embeds nothing.
    const before = w.embedder.calls.length;
    await w.fill();
    expect(w.embedder.calls.length).toBe(before);
  });

  it('delete, trash and vault flips are reported as orphaned or missing and a repair fixes them; the sweep removes what the repair does not see', async () => {
    const w = world({ itemCount: 12 });
    await w.fill();
    const [deleted, trashed, flipped, edited, emptied] = [w.ids[0]!, w.ids[1]!, w.ids[2]!, w.ids[4]!, w.ids[5]!];
    w.f.db.prepare("DELETE FROM doc_blocks WHERE item_id = ?").run(deleted);
    w.f.db.prepare("UPDATE items SET trashed_at = '2026-12-17T10:00:00.000Z' WHERE id = ?").run(trashed);
    insertVault(w.f, flipped); // an existing item id turns up in the vault: its passages are no longer embeddable
    w.f.setText(edited, ['a wholly new passage about sonata and violin']);
    const emptyCount = w.h.store.entriesOfItem(emptied).length;
    w.f.db.prepare("DELETE FROM doc_blocks WHERE item_id = ? AND ordinal = 0").run(emptied);
    const found = w.drift();
    expect(found.orphaned).toBeGreaterThanOrEqual(3 + 1); // three whole items plus at least the vanished block of `emptied`
    expect(found).toMatchObject({ itemsToEmbed: 1 }); // only the edited item has new text to embed
    expect(found.missing + found.stale).toBeGreaterThan(0);
    expect(emptyCount).toBeGreaterThan(0);
    const repaired = w.service.driftCheck({ repair: true }, OWNER);
    expect(repaired.repair).toMatchObject({ enqueuedItems: 1, skippedItems: 0 });
    expect(repaired.repair!.orphansDeleted).toBe(found.orphaned);
    for (const id of [deleted, trashed, flipped]) expect(w.h.store.entriesOfItem(id)).toEqual([]);
    await w.fill();
    expect(w.drift()).toMatchObject({ missing: 0, stale: 0, orphaned: 0, itemsToEmbed: 0 });
    expect(w.f.outbox().filter((r) => r.event === 'savesphere.embeddings-rebuilt').map((r) => JSON.parse(r.payload_json))).toEqual([expect.objectContaining({ scope: 'repair' })]);
    // The incremental sweep reaches the same end on its own: trash another item and sweep.
    const later = w.ids[7]!;
    w.f.db.prepare("UPDATE items SET trashed_at = '2026-12-17T10:00:00.000Z' WHERE id = ?").run(later);
    const swept = w.service.sweepOrphans({ limit: 500 });
    expect(swept.removed).toBeGreaterThan(0);
    expect(w.h.store.entriesOfItem(later)).toEqual([]);
  });

  it('a model change resets the store and re-embeds lazily; the store never holds two models and the old processor writes nothing once replaced', async () => {
    const w = world({ itemCount: 10 });
    await w.fill();
    const before = w.h.store.count();
    const next = { ...EMBEDDING_MODEL_META, modelId: 'bge-small-en-v1.5-next-model', tokenizerHash: 'tok-next' };
    expect(w.service.setModel(next, OWNER)).toEqual({ action: 'reset' });
    expect(w.h.store.count()).toBe(0); // no vector of the old model survives the reset
    expect(w.h.store.modelMeta()).toMatchObject({ modelId: next.modelId });
    expect(w.f.rows("SELECT COUNT(*) AS n FROM derived_artifacts WHERE kind = 'embedding'")[0]).toEqual({ n: 0 }); // the pointers went with them
    expect(w.f.outbox().filter((r) => r.event === 'savesphere.embedding-model-set').map((r) => JSON.parse(r.payload_json))).toEqual([expect.objectContaining({ modelId: next.modelId, action: 'reset' })]);
    // A drift check against the OLD model is a mismatch; against the new one, only missing vectors.
    expect(runDriftCheck({ db: w.f.db, store: w.h.store, now: w.f.now, expectedModel: EMBEDDING_MODEL_META }).modelMismatch).toBe(true);
    expect(runDriftCheck({ db: w.f.db, store: w.h.store, now: w.f.now, expectedModel: next })).toMatchObject({ modelMismatch: false, missing: w.service.status().passages });
    w.f.pipeline.registerAiProcessor(w.make(next));
    expect(embedProcessorVersion(next)).not.toBe(embedProcessorVersion());
    await w.fill();
    expect(w.h.store.count()).toBe(before);
    expect(w.h.store.modelMeta()).toMatchObject({ modelId: next.modelId, tokenizerHash: 'tok-next' });
    expect(runDriftCheck({ db: w.f.db, store: w.h.store, now: w.f.now, expectedModel: next })).toMatchObject({ missing: 0, stale: 0, orphaned: 0, modelMismatch: false });
    expect((await w.f.pipeline.derivedOf(w.ids[0]!)).filter((a) => a.kind === 'embedding').map((a) => a.version)).toEqual([embedProcessorVersion(next)]);
    expect(w.service.setModel(next, OWNER)).toEqual({ action: 'unchanged' });
  });

  it('the rebuild is two-step: a stale digest is refused and changes nothing; the confirmed one discards every vector and re-embeds the corpus', async () => {
    const w = world({ itemCount: 8 });
    await w.fill();
    const count = w.h.store.count();
    const plan = w.service.planRebuild();
    expect(plan).toMatchObject({ vectors: count, vectorItems: 8, engine: 'ready' });
    w.f.setText(w.ids[0]!, ['one more passage before the rebuild', 'and a second one']);
    await expect(w.service.applyRebuild(plan.digest, OWNER)).rejects.toMatchObject({ code: 'stale-plan' });
    expect(w.h.store.count()).toBe(count); // refused before anything was discarded
    const fresh = w.service.planRebuild();
    const result = await w.service.applyRebuild(fresh.digest, OWNER);
    expect(result).toMatchObject({ discardedVectors: count });
    await w.fill();
    expect(w.drift()).toMatchObject({ missing: 0, stale: 0, orphaned: 0 });
    const detail = w.f.outbox().filter((r) => r.event === 'savesphere.embeddings-rebuilt').map((r) => r.payload_json).join('');
    expect(detail).toMatch(/rebuild/);
    expect(detail).not.toMatch(/quantum|particle|harvest|Note \d/);
  });

  it('a restore leaves a Hub with no vectors.db and no embedding pointers, and the backfill rebuilds the same coverage', async () => {
    const w = world({ itemCount: 10 });
    await w.fill();
    const before = w.h.store.count();
    // What the restore does (restore.ts): the old vectors.db goes, the restored savesphere.db forgets its pointers; the processes restart.
    w.h.store.close();
    expect(removeVectorsFiles(w.h.file)).toBe(true);
    expect(dropEmbeddingArtifacts(w.f.db, w.f.now())).toBe(10);
    w.f.db.prepare("DELETE FROM recognition_backfill WHERE name LIKE 'ai-bf:embed:%'").run();
    const reopened = w.h.reopen();
    expect(reopened.open()).toBe(false); // no file, no model: nothing is served, nothing throws
    expect(reopened.status()).toMatchObject({ initialized: false, vectors: 0 });
    w.state.store = reopened;
    w.f.pipeline.registerAiProcessor(w.make(EMBEDDING_MODEL_META, reopened));
    await w.fill();
    expect(reopened.count()).toBe(before);
    expect(runDriftCheck({ db: w.f.db, store: reopened, now: w.f.now, expectedModel: EMBEDDING_MODEL_META })).toMatchObject({ comparable: true, missing: 0, stale: 0, orphaned: 0 });
  });
});

describe.skipIf(!realLibraryLoads)(`vectors never travel${realLibraryLoads ? '' : ` (${REAL_LIBRARY_SKIP_NOTE})`}`, () => {
  it('a scrubbed snapshot (the backup and the support copy path), the change feed and the derived-file list carry no vector, no vector table and no embedding pointer content', async () => {
    const w = world({ itemCount: 6 });
    await w.fill();
    // A probe that can only be a vector: the first 48 int8 components of an embedded passage (the file is a real sqlite-vec database).
    const text = w.f.rows<{ text: string }>("SELECT text FROM doc_blocks WHERE item_id = ? ORDER BY ordinal LIMIT 1", w.ids[0]!)[0]!.text;
    const probe = Buffer.from(quantizeInt8(Float32Array.from(fakeEmbedding(text.slice(0, 1000))), TEST_MODEL.scale).subarray(0, 48));
    w.h.store.close(); // checkpoints the WAL so the file holds the vectors
    expect(readFileSync(w.h.file).includes(probe)).toBe(true); // proves the probe finds a vector where there is one
    await w.f.ai.ledger.record({ task: 'embeddings', slot: 'embeddings', providerId: 'p', model: 'm', egress: 'local', bytes: 1, inputTokens: 1, outputTokens: 0, itemCount: 1, at: w.f.now(), outcome: 'ok' }, { task: 'embeddings', providerId: 'p', model: 'm', inputTokens: 1, outputTokens: 0, costMicroUsd: 0, at: w.f.now() });
    expect(w.f.rows('SELECT COUNT(*) AS n FROM ai_ledger')[0]).toEqual({ n: 1 });
    const work = mkdtempSync(path.join(os.tmpdir(), 'ss-gate-snap-'));
    dirs.push(work);
    const snapshot = await createScrubbedSnapshotFile(w.f.db, work, SAVESPHERE_SNAPSHOT_SPEC);
    const bytes = readFileSync(snapshot.file);
    expect(bytes.includes(probe)).toBe(false);
    expect(bytes.includes(Buffer.from('vector_meta'))).toBe(false);
    const copy = new DatabaseSync(snapshot.file, { readOnly: true });
    const names = (copy.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((r) => r.name);
    const copyCounts = Object.fromEntries(['ai_disclosures', 'ai_ledger'].map((t) => [t, Number((copy.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n)]));
    copy.close();
    expect(names.filter((n) => /vec|embedding_vec|vector/i.test(n))).toEqual([]);
    // The usage records are classified local-only and emptied in the copy (the source Hub below holds one of each).
    expect(copyCounts).toEqual({ ai_disclosures: 0, ai_ledger: 0 });
    snapshot.dispose();
    // The work directory held only the snapshot's own files: nothing of the data directory was copied beside it.
    expect(readdirSync(work).filter((n) => /vectors/i.test(n))).toEqual([]);
    // The change feed (what replicas read) names no embedding entity and no vector bytes.
    const feed = JSON.stringify(readFeed(w.f.db, 0, 100_000).entries);
    expect(feed.includes(probe.toString('latin1'))).toBe(false);
    expect(feed).not.toMatch(/"entityKind":"(embedding|vector|embeddings)"/);
    expect([...HUB_DERIVED_DATA_FILES]).toEqual(['vectors.db']);
    expect(statSync(w.h.file).size).toBeGreaterThan(0);
  });

  it('no module outside the vector component, the backup engine, the CLI wiring and the data-directory map names vectors.db (so no export or replica path can read it)', () => {
    const root = path.resolve(import.meta.dirname, '..', '..', '..');
    const hits: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(full); continue; }
        if (!entry.name.endsWith('.ts') || entry.name.endsWith('.spec.ts')) continue;
        if (/vectorsDbPath|VECTORS_DB_FILE|vectors\.db/.test(readFileSync(full, 'utf8'))) hits.push(path.relative(root, full).replace(/\\/g, '/'));
      }
    };
    walk(root);
    const allowed = (p: string): boolean => p.startsWith('savesphere/ai/') || p.startsWith('backup/') || p === 'cli/run.ts' || p === 'config/data-dir.ts' || p.startsWith('provisioning/') || p.startsWith('server/') || p.startsWith('db/');
    expect(hits.filter((p) => !allowed(p)), hits.join(', ')).toEqual([]);
    // The SaveSphere export and import engines in particular never name it.
    expect(hits.filter((p) => /^savesphere\/(export|import|replica|change-feed)/.test(p))).toEqual([]);
  });
});

describe('a Hub whose vector library cannot load', () => {
  const failing = (): StoreHarness => openStoreHarness({ loadLibrary: () => ({ available: false, reason: 'vec0.so not found at /nowhere/secret/path' }) });

  it('reports a closed unavailable code, never throws, never writes a vector and never names the path', async () => {
    const h = failing();
    stores.push(h);
    const w = world({ itemCount: 5, harness: h });
    expect(w.service.status()).toMatchObject({ available: false, unavailableCode: 'library-missing', initialized: false, vectors: 0, model: null });
    expect(JSON.stringify(w.service.status())).not.toContain('/nowhere');
    expect(w.drift()).toMatchObject({ comparable: false, missing: 0, orphaned: 0 });
    expect(w.service.driftCheck({ repair: true }, OWNER).repair).toBeUndefined();
    expect(w.service.sweepOrphans()).toEqual({ checked: 0, removed: 0 });
    expect(() => w.service.planRebuild()).toThrow();
    // The embedding job fails closed (non-retryable `engine-missing`), and an item with no vector component still works as a note.
    w.f.pipeline.enqueueItem('ai.embed', w.ids[0]!);
    const job = w.f.jobs('ai.embed')[0];
    if (job !== undefined) await expect(w.f.pipeline.runJob('ai.embed', JSON.parse(job.payload_json), 1, signal)).rejects.toMatchObject({ code: 'engine-missing' });
    expect(w.h.store.status().vectors).toBe(0);
  });

  it.each(['hybrid', 'semantic', 'fts'] as const)('%s search answers the keyword search with a degraded reason and does not throw', async (mode) => {
    const h = failing();
    const f = openHybridFixture({ harness: h, initStore: false });
    try {
      f.addItem('n1', { title: 'Glacier notes', blocks: [{ blockId: 'b0', text: 'the glacier retreated every summer' }] });
      f.addItem('n2', { title: 'Cooking', blocks: [{ blockId: 'b0', text: 'tomato basil dinner' }] });
      const page = await f.hybrid.search({ q: 'glacier', mode });
      expect(page.results.map((r) => r.item.id)).toEqual(['n1']);
      if (mode === 'fts') expect(page.header.degraded).toBeNull();
      else expect(page.header.degraded).toBe('vectors-unavailable');
      expect(page.header.vectorHits).toBe(0);
    } finally { f.close(); }
  });
});
