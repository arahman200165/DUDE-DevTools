import { createHash } from 'node:crypto';
import type { Db } from '@dude-devtools/sqlite-store';
import { AiJobFailure, AiJobRetry } from '../pipeline/failures.js';
import { buildProvenance } from '../pipeline/processor-registry.js';
import type { AiProcessor, AiTarget } from '../pipeline/processor-registry.js';
import { artifactSourceHash } from '../pipeline/source.js';
import { embeddablePassagesOf } from '../vectors/passages.js';
import type { EmbeddablePassage } from '../vectors/passages.js';
import { VectorStoreError, vectorProcessorIdentity } from '../vectors/vector-store.js';
import type { VectorEntry, VectorModelMeta, VectorStore } from '../vectors/vector-store.js';
import { EMBEDDING_MODEL_META, EMBED_PASSAGE_MAX_CHARS, EMBED_PROCESSOR_NAME } from './embed-constants.js';
import { EmbedError } from './embed-core.js';
import type { PassageEmbedder } from './embed-core.js';

/**
 * The real `ai.embed` processor (32-SS5, Milestone 1028; PD-254, PD-255). It replaces the Milestone 1027 fail-closed stub once the model, the runtime and the vector library are all there (`embed-engine.ts` registers it).
 *
 * - **Identity.** Name `embed.bge-small-en-v1.5`; the version is derived from the processor identity of PD-254 (model id, quantization, scale, tokenizer hash), so a different model or scale is a new version and the pipeline's
 *   backfill re-embeds lazily (a new cursor, a new walk, the old vectors replaced only when the new ones exist).
 * - **One job per item.** The target is the item and the digest of ALL its embeddable passages (body blocks, `property`, `ink` snapshot, `ocr`, `transcript` and `annotation` passages; `vectors/passages.ts`, the one
 *   definition the drift check shares), so a change to any passage is a new job. The job embeds only the passages whose vectors are missing or were made from other text (the content hash differs): the same hash is never
 *   embedded twice. A passage over 8,000 characters is embedded up to the cap (`input-too-large` is never raised for it: one huge block must not stop the rest of the item). Vectors of blocks that no longer exist, or whose text
 *   changed, are deleted after the new ones are written.
 * - **Never an ineligible item.** A vault, trashed or missing item never reaches `run` (the pipeline's `eligibleItem` gate) and has no embeddable passages; the vectors of an item that lost its passages are deleted.
 * - **Pointer.** One `embedding` derived artifact per item (provenance: name, version, provider `local`, the model id; body: counts only) is the "already embedded by this version" record the backfill's `isCurrent` reads;
 *   it is a pointer, never a vector.
 * - **Closed failures.** No model file: `model-not-installed` (non-retryable). No runtime: `engine-missing`. A timeout is retried; an out-of-memory kill is `input-too-large`; a crash is retried.
 */
export const EMBED_BATCH_PASSAGES = 24;

export const embedProcessorVersion = (meta: VectorModelMeta = EMBEDDING_MODEL_META): string => `1-${createHash('sha256').update(vectorProcessorIdentity(meta)).digest('hex').slice(0, 12)}`;

const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex');
/** The digest of an item's embeddable passages: moves exactly when a passage is added, removed or changed. */
export const passageDigest = (passages: readonly EmbeddablePassage[]): string => sha256Hex(passages.map((p) => `${p.blockId}\u0000${p.seq}\u0000${p.hash}${p.aiClass > 0 ? `\u0000g${p.aiClass}` : ''}`).join('\n'));

export interface EmbedProcessorDeps {
  store: VectorStore;
  embedder: PassageEmbedder;
  /** True while the model files are installed and verified. */
  modelReady: () => Promise<boolean>;
  /** Makes the vector store ready for the model (the embeddings service's `setModel`, which audits a model change). */
  ensureModel: (meta: VectorModelMeta) => void;
  meta?: VectorModelMeta;
  name?: string;
}

export function createEmbedProcessor(deps: EmbedProcessorDeps): AiProcessor {
  const meta = deps.meta ?? EMBEDDING_MODEL_META;
  const name = deps.name ?? EMBED_PROCESSOR_NAME;
  const version = embedProcessorVersion(meta);
  const identity = vectorProcessorIdentity(meta);

  const targets = (db: Db, itemId: string): AiTarget[] => {
    const passages = embeddablePassagesOf(db, itemId);
    return passages.length === 0 ? [] : [{ itemId, contentHash: passageDigest(passages) }];
  };

  /** Whether the vector store holds a current vector (every window) for every passage, made by this model. */
  function storeHolds(itemId: string, passages: readonly EmbeddablePassage[]): boolean {
    if (!deps.store.available() || !deps.store.open()) return false;
    const stored = deps.store.modelMeta();
    if (stored === null || vectorProcessorIdentity(stored) !== identity || stored.dimension !== meta.dimension) return false;
    const held = new Map<string, string[]>();
    for (const row of deps.store.entriesOfItem(itemId)) {
      const key = `${row.blockId}\u0000${row.seq}`;
      held.set(key, [...(held.get(key) ?? []), row.contentHash]);
    }
    return passages.every((p) => { const hashes = held.get(`${p.blockId}\u0000${p.seq}`); return hashes !== undefined && hashes.length > 0 && hashes.every((h) => h === p.hash); });
  }

  return {
    kind: 'ai.embed', name, version,
    targets,
    isCurrent(db, target) {
      const passages = embeddablePassagesOf(db, target.itemId);
      if (passages.length === 0) return false;
      const source = artifactSourceHash({ itemId: target.itemId, contentHash: passageDigest(passages) });
      const pointer = db.prepare("SELECT 1 AS x FROM derived_artifacts WHERE item_id = ? AND source_sha256 = ? AND processor = ? AND processor_version = ? AND kind = 'embedding' AND state = 'ok'").get(target.itemId, source, name, version);
      return pointer !== undefined && storeHolds(target.itemId, passages);
    },
    async run(job) {
      if (!(await deps.modelReady())) throw new AiJobFailure('model-not-installed');
      const { itemId } = job.target;
      const passages = embeddablePassagesOf(job.db, itemId);
      try {
        if (passages.length === 0) {
          if (deps.store.available() && deps.store.open()) deps.store.deleteByItem(itemId);
          return { outcome: 'skipped', reason: 'no-passages' };
        }
        deps.ensureModel(meta);
        const held = new Map<string, string[]>();
        for (const row of deps.store.entriesOfItem(itemId)) {
          const key = `${row.blockId}\u0000${row.seq}`;
          held.set(key, [...(held.get(key) ?? []), row.contentHash]);
        }
        const todo = passages.filter((p) => { const hashes = held.get(`${p.blockId}\u0000${p.seq}`); return !(hashes !== undefined && hashes.length > 0 && hashes.every((h) => h === p.hash)); });
        let windows = 0;
        let capped = 0;
        for (let start = 0; start < todo.length; start += EMBED_BATCH_PASSAGES) {
          if (job.signal.aborted) throw new Error('The AI job was cancelled.');
          const batch = todo.slice(start, start + EMBED_BATCH_PASSAGES);
          const vectors = await deps.embedder.embed(batch.map((p) => p.text), { signal: job.signal });
          const entries: VectorEntry[] = [];
          batch.forEach((p, i) => {
            if (p.text.length > EMBED_PASSAGE_MAX_CHARS) capped += 1;
            (vectors[i] ?? []).forEach((vector, chunk) => { entries.push({ itemId, blockId: p.blockId, seq: p.seq, chunk, kind: p.kind, contentHash: p.hash, vector }); });
          });
          deps.store.upsert(entries);
          windows += entries.length;
        }
        // The new vectors exist: only now do the vectors of removed blocks, and of passages whose text changed, go.
        const removed = deps.store.deleteStale(itemId, passages.map((p) => ({ blockId: p.blockId, seq: p.seq, contentHash: p.hash })));
        const target: AiTarget = { itemId, contentHash: passageDigest(passages) };
        const provenance = buildProvenance(job.processor, { provider: 'local', model: meta.modelId }, job.now());
        const body = JSON.stringify({ modelId: meta.modelId, dimension: meta.dimension, quantization: meta.quantization, passages: passages.length, windows: deps.store.entriesOfItem(itemId).length });
        const recorded = await job.artifacts.record({ target, kind: 'embedding', provenance, body });
        const summary = `Embedded ${todo.length} of ${passages.length} passages (${windows} windows${capped > 0 ? `, ${capped} capped` : ''}${removed > 0 ? `, ${removed} stale removed` : ''}).`;
        if (recorded.state === 'recorded') return { outcome: 'recorded', artifactId: recorded.artifactId, summary };
        if (recorded.state === 'unchanged') return { outcome: 'unchanged', summary };
        return { outcome: 'skipped', reason: 'item-unavailable' };
      } catch (error) {
        if (error instanceof VectorStoreError) throw new AiJobFailure('engine-missing');
        if (error instanceof EmbedError) {
          if (error.code === 'model-not-installed') throw new AiJobFailure('model-not-installed');
          if (error.code === 'runtime-missing') throw new AiJobFailure('engine-missing');
          if (error.code === 'timeout') throw new AiJobRetry('timeout');
          if (error.code === 'out-of-memory' || error.code === 'too-large') throw new AiJobFailure('input-too-large');
          throw new Error('The embedding engine failed.');
        }
        throw error;
      }
    },
  };
}
