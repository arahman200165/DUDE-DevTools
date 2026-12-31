import { createHash } from 'node:crypto';
import { SaveSphereError, auditEvent, commit } from '../../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../../context.js';
import type { AiPipeline } from '../pipeline/pipeline.js';
import { runDriftCheck } from './drift.js';
import type { DriftReport } from './drift.js';
import { readEmbeddingsSettings } from './embeddings-settings.js';
import { countEmbeddablePassages, embeddablePassagesOf } from './passages.js';
import { vectorProcessorIdentity, vectorsUnavailableError } from './vector-store.js';
import type { VectorModelMeta, VectorStore } from './vector-store.js';
import type { VectorQuantization } from './vector-constants.js';

/**
 * The embeddings service (32-SS5, Milestone 1028; PD-255, PD-263): what the owner routes and the embedding processor reach. It owns four things on top of the vector store and nothing else:
 *
 * - `status()`: availability (a CLOSED code, never a path), the model, the counts, the last drift summary and the `ai.embed` backfill progress. Counts only.
 * - `driftCheck({ repair })`: the application-level comparison of `vectors.db` with the passage table (`drift.ts`), with an optional repair that enqueues `ai.embed` through the pipeline and deletes orphans.
 * - `planRebuild()` and `applyRebuild(digest)`: discard every vector and re-enqueue everything (the owner's "rebuild", two steps under the Destructive-Action Contract: it throws away derived data that costs hours of CPU to
 *   make again). The rebuild also forgets the embedding pointers in `derived_artifacts` and the backfill cursors, so the pipeline's lazy backfill walks every item again.
 * - `setModel(meta, actor)`: the processor's call at start; a different model resets the store and is audited as `savesphere.embedding-model-set` (the model id, the dimension and the quantization, nothing else).
 *
 * The audit events carry counts and closed names only (the detail key for passages is `blocks`: the Hub's audit writer refuses any key that looks like a credential, and `passages` contains `pass`). A Hub with no vector library answers `vectors-unavailable` where it needs one and reports `available: false`; it never creates `vectors.db`.
 */
export type VectorUnavailableCode = 'unsupported-platform' | 'library-missing' | 'hash-mismatch' | 'load-failed';

/** Maps the library probe's sentence (which may name a path) to a closed code. */
export function unavailableCodeOf(reason: string | null): VectorUnavailableCode | null {
  if (reason === null) return null;
  if (/^no pinned sqlite-vec library/.test(reason)) return 'unsupported-platform';
  if (/ not found at /.test(reason)) return 'library-missing';
  if (/hash mismatch/.test(reason)) return 'hash-mismatch';
  return 'load-failed';
}

export interface EmbeddingsStatus {
  available: boolean;
  unavailableCode: VectorUnavailableCode | null;
  /** True when `vectors.db` exists with a model. */
  initialized: boolean;
  model: { modelId: string; dimension: number; quantization: VectorQuantization } | null;
  /** The quantization actually stored (always `int8` in this build). */
  quantization: VectorQuantization;
  /** The owner's setting; `float32` is not built yet, so it differs from `quantization` only when the owner chose it. */
  quantizationSetting: VectorQuantization;
  vectors: number;
  /** Items that hold vectors. */
  vectorItems: number;
  /** Embeddable passages the Hub has now. */
  passages: number;
  /** The summary of the last drift check this process ran, or null. */
  drift: { checkedAt: string; missing: number; stale: number; orphaned: number; itemsToEmbed: number; modelMismatch: boolean } | null;
  /** `ready` once an embedding processor (not the fail-closed stub) is registered for `ai.embed`. */
  engine: 'ready' | 'missing';
  backfill: { state: 'idle' | 'running' | 'done' | 'failed'; scanned: number; queued: number; startedAt: string | null; completedAt: string | null } | null;
  queuedJobs: number;
  rebuiltAt: string | null;
}

export interface RebuildPlan {
  digest: string;
  vectors: number;
  vectorItems: number;
  passages: number;
  modelId: string | null;
  engine: 'ready' | 'missing';
}

export interface RebuildResult {
  discardedVectors: number;
  passages: number;
  engine: 'ready' | 'missing';
  /** Embedding jobs the first backfill step queued (the backfill continues on its own timer). */
  queued: number;
}

export type EmbeddingsPipeline = Pick<AiPipeline, 'enqueueItem' | 'backfillTick' | 'status' | 'processors' | 'artifacts'>;

export interface EmbeddingsServiceDeps {
  ctx: SaveSphereContext;
  store: VectorStore;
  pipeline: EmbeddingsPipeline;
  /** The model the Hub's embedding processor produces, when it has one (drives the drift check's model-mismatch finding). */
  expectedModel?: () => VectorModelMeta | undefined;
}

export interface EmbeddingsService {
  status(): EmbeddingsStatus;
  driftCheck(options?: { repair?: boolean }, actor?: SaveSphereActor): DriftReport;
  planRebuild(): RebuildPlan;
  applyRebuild(digest: string, actor: SaveSphereActor): Promise<RebuildResult>;
  setModel(meta: VectorModelMeta, actor: SaveSphereActor): { action: 'created' | 'reset' | 'unchanged' };
  /**
   * One bounded step of the sweep (Milestone 1028; run by the pipeline's maintenance tick): looks at the next page of items that hold vectors and deletes the stale ones, whose passage is gone (trashed, purged, moved to the
   * vault, deleted), excluded by a guest's policy or changed since (Milestone 1091). It also drops a page of `embedding` pointers whose item holds no vector. Resumable by in-memory cursors; a Hub without the library does
   * nothing. Counts only.
   */
  sweepOrphans(options?: { limit?: number }): { checked: number; removed: number };
  /** Drops the vectors of passages these items no longer offer (PD-280: a guest policy change). Returns how many. */
  purgeIneligible(itemIds: readonly string[]): number;
}

const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex');
const EMBED_BACKFILL_PREFIX = 'ai-bf:embed:';

export function createEmbeddingsService(deps: EmbeddingsServiceDeps): EmbeddingsService {
  const { ctx, store, pipeline } = deps;
  const { db } = ctx;
  let lastDrift: DriftReport | null = null;

  const engineReady = (): boolean => { const p = pipeline.processors.get('ai.embed'); return p !== undefined && p.stub !== true; };

  /** Forgets every `ai.embed` backfill cursor (any processor identity) so the lazy backfill starts a new walk. */
  function resetCursors(): void {
    db.prepare("DELETE FROM recognition_backfill WHERE substr(name, 1, ?) = ?").run(EMBED_BACKFILL_PREFIX.length, EMBED_BACKFILL_PREFIX);
  }

  /** Removes the `embedding` pointer artifacts (their blob references and rows) so no item looks "already embedded" to a default processor; bounded per call. */
  function dropEmbeddingPointers(): void {
    for (let round = 0; round < 1000; round += 1) {
      const rows = db.prepare("SELECT id FROM derived_artifacts WHERE kind = 'embedding' LIMIT 200").all() as unknown as Array<{ id: string }>;
      if (rows.length === 0) return;
      for (const row of rows) pipeline.artifacts.remove(row.id);
    }
  }

  function status(): EmbeddingsStatus {
    const s = store.status();
    const embed = pipeline.status().kinds.find((k) => k.kind === 'ai.embed');
    const setting = readEmbeddingsSettings(db).quantization;
    return {
      available: s.available, unavailableCode: unavailableCodeOf(s.unavailableReason), initialized: s.initialized,
      model: s.model === null ? null : { modelId: s.model.modelId, dimension: s.model.dimension, quantization: s.model.quantization },
      quantization: 'int8', quantizationSetting: setting,
      vectors: s.vectors, vectorItems: s.items, passages: countEmbeddablePassages(db),
      drift: lastDrift === null || !lastDrift.comparable ? null : { checkedAt: lastDrift.checkedAt, missing: lastDrift.missing, stale: lastDrift.stale, orphaned: lastDrift.orphaned, itemsToEmbed: lastDrift.itemsToEmbed, modelMismatch: lastDrift.modelMismatch },
      engine: engineReady() ? 'ready' : 'missing',
      backfill: embed?.backfill ?? null, queuedJobs: embed?.queued ?? 0, rebuiltAt: s.rebuiltAt,
    };
  }

  function driftCheck(options: { repair?: boolean } = {}, actor?: SaveSphereActor): DriftReport {
    const expected = deps.expectedModel?.();
    const report = runDriftCheck({
      db, store, now: ctx.now, repair: options.repair === true, ...(expected === undefined ? {} : { expectedModel: expected }),
      enqueueItem: (itemId) => pipeline.enqueueItem('ai.embed', itemId).some((o) => o.state === 'queued'),
    });
    lastDrift = report;
    if (options.repair === true && report.repair !== undefined && actor !== undefined) {
      commit(ctx, () => auditEvent(ctx, { event: 'savesphere.embeddings-rebuilt', actor, at: ctx.now(), dedupeKey: `embeddings.repair:${ctx.newId()}`, detail: { scope: 'repair', items: report.repair!.enqueuedItems, vectors: report.repair!.orphansDeleted, blocks: report.passages } }));
    }
    return report;
  }

  function planRebuild(): RebuildPlan {
    if (!store.available()) throw vectorsUnavailableError();
    const s = store.status();
    const passages = countEmbeddablePassages(db);
    const engine = engineReady() ? 'ready' : 'missing';
    return {
      digest: sha256Hex(`rebuild\n${s.vectors}\n${s.items}\n${passages}\n${s.model === null ? '' : vectorProcessorIdentity(s.model)}\n${engine}`),
      vectors: s.vectors, vectorItems: s.items, passages, modelId: s.model?.modelId ?? null, engine,
    };
  }

  async function applyRebuild(digest: string, actor: SaveSphereActor): Promise<RebuildResult> {
    const plan = planRebuild();
    if (plan.digest !== digest) throw new SaveSphereError('stale-plan', 'The vectors changed since the preview. Preview the rebuild again.');
    const stored = store.status();
    if (stored.available && stored.initialized && stored.model !== null) store.reset(stored.model);
    commit(ctx, () => {
      dropEmbeddingPointers();
      resetCursors();
      auditEvent(ctx, { event: 'savesphere.embeddings-rebuilt', actor, at: ctx.now(), dedupeKey: `embeddings.rebuilt:${ctx.newId()}`, detail: { scope: 'rebuild', vectors: plan.vectors, items: plan.vectorItems, blocks: plan.passages } });
    });
    // One backfill step now (the engine, the task switch and the Hub-busy yield all still apply); the rest follows on the maintenance timer.
    const tick = await pipeline.backfillTick();
    return { discardedVectors: plan.vectors, passages: plan.passages, engine: plan.engine, queued: tick.results.find((r) => r.kind === 'ai.embed')?.queued ?? 0 };
  }

  function setModel(meta: VectorModelMeta, actor: SaveSphereActor): { action: 'created' | 'reset' | 'unchanged' } {
    const result = store.ensureModel(meta);
    if (result.action !== 'unchanged') {
      commit(ctx, () => {
        if (result.action === 'reset') { dropEmbeddingPointers(); resetCursors(); }
        auditEvent(ctx, { event: 'savesphere.embedding-model-set', actor, at: ctx.now(), dedupeKey: `embeddings.model:${ctx.newId()}`, detail: { modelId: meta.modelId, dimension: meta.dimension, quantization: meta.quantization, action: result.action } });
      });
    }
    return result;
  }

  let sweepCursor: string | null = null;
  let pointerCursor = '';
  /** An `embedding` pointer says "already embedded": one whose item holds no vector is stale. */
  function sweepPointers(limit: number): void {
    const rows = db.prepare("SELECT id, item_id FROM derived_artifacts WHERE kind = 'embedding' AND state = 'ok' AND id > ? ORDER BY id LIMIT ?").all(pointerCursor, limit) as unknown as Array<{ id: string; item_id: string }>;
    for (const row of rows) if (store.entriesOfItem(row.item_id).length === 0) pipeline.artifacts.remove(row.id);
    pointerCursor = rows.length < limit ? '' : rows[rows.length - 1]!.id;
  }

  function sweepOrphans(options: { limit?: number } = {}): { checked: number; removed: number } {
    if (!store.available() || !store.open()) return { checked: 0, removed: 0 };
    const limit = Math.max(1, Math.trunc(options.limit ?? 200));
    const ids = store.itemIdsAfter(sweepCursor, limit);
    const removed = purgeIneligible(ids);
    sweepCursor = ids.length < limit ? null : (ids[ids.length - 1] as string);
    sweepPointers(limit);
    return { checked: ids.length, removed };
  }

  function purgeIneligible(itemIds: readonly string[]): number {
    if (!store.available() || !store.open()) return 0;
    let removed = 0;
    for (const itemId of itemIds) removed += store.deleteStale(itemId, embeddablePassagesOf(db, itemId).map((p) => ({ blockId: p.blockId, seq: p.seq, contentHash: p.hash })));
    return removed;
  }

  return { status, driftCheck, planRebuild, applyRebuild, setModel, sweepOrphans, purgeIneligible };
}

