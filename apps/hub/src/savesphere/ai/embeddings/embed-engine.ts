import { auditEvent, commit } from '../../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../../context.js';
import type { AiPipeline } from '../pipeline/pipeline.js';
import type { EmbeddingsService } from '../vectors/embeddings-service.js';
import type { VectorStore } from '../vectors/vector-store.js';
import { EMBEDDING_MODEL_META } from './embed-constants.js';
import type { PassageEmbedder } from './embed-core.js';
import { createEmbedProcessor } from './embed-processor.js';
import type { ModelAssetErrorCode, ModelAssets, ModelStatus } from './model-assets.js';

/**
 * The embedding engine's controller (32-SS5, Milestone 1028; PD-254, PD-255): the one place that decides whether `ai.embed` has a REAL processor, and the owner's model install.
 *
 * - **The engine is ready** when the model files are installed and verified, the ONNX runtime is present and the sqlite-vec library loads. Only then is the real processor registered for `ai.embed` (replacing
 *   the Milestone 1027 stub), so until then the status says `engine: missing`, the triggers and the backfill enqueue nothing and nobody sees a queue of failed jobs. Embedding still needs the owner to turn the
 *   `embeddings` task on (no provider is needed for the local model).
 * - **Install** is an owner action (the route requires step-up). It runs in the BACKGROUND: `startInstall` answers at once with the downloading state and the owner reads the status; it audits
 *   `savesphere.embedding-model-set` (`action: installed`, the model id and the byte count) once the files verified, then sets the model in the vector store and registers the processor.
 * - **No content, no path** is in a status, an audit row or an error: closed names and counts only.
 */
export const EMBEDDING_LOCAL_NOTICE = 'Runs on this Hub with a local model: no passage is sent to any provider. The model files are downloaded once, from the host you confirm, and checked against a pinned hash. Whether the Linux (Docker) build of the ONNX runtime makes a network call of its own is not yet verified.';

export interface EmbeddingModelView {
  state: ModelStatus['state'];
  modelId: string;
  totalBytes: number;
  files: ModelStatus['files'];
  lastError: ModelAssetErrorCode | null;
  runtime: 'present' | 'missing';
  vectors: 'available' | 'unavailable';
  engine: 'ready' | 'missing';
  notice: string;
}

export interface EmbedEngineDeps {
  ctx: SaveSphereContext;
  pipeline: Pick<AiPipeline, 'registerAiProcessor' | 'processors'>;
  store: VectorStore;
  service: Pick<EmbeddingsService, 'setModel'>;
  assets: ModelAssets;
  embedder: PassageEmbedder;
  /** Whether the ONNX runtime is on this Hub (`locateOrtRoot() !== undefined`). */
  runtimePresent: boolean;
}

export interface EmbedEngine {
  /** Registers the real processor when the engine is ready. Returns whether it is. Safe to call any time. */
  refresh(): Promise<boolean>;
  modelView(): Promise<EmbeddingModelView>;
  /** Starts the install in the background (or reports the one already running / the files already there). */
  startInstall(actor: SaveSphereActor): Promise<EmbeddingModelView>;
  /** Resolves when no install is running (specs). */
  whenIdle(): Promise<void>;
}

export function createEmbedEngine(deps: EmbedEngineDeps): EmbedEngine {
  const { ctx, assets, store } = deps;
  let installation: Promise<void> | undefined;
  let registered = false;

  async function refresh(): Promise<boolean> {
    if (!deps.runtimePresent || !store.available()) return false;
    if ((await assets.status()).state !== 'ready') return false;
    if (!registered) {
      deps.pipeline.registerAiProcessor(createEmbedProcessor({
        store, embedder: deps.embedder, modelReady: async () => (await assets.status()).state === 'ready',
        ensureModel: (meta) => { deps.service.setModel(meta, { kind: 'system' }); },
      }));
      registered = true;
    }
    return true;
  }

  async function modelView(): Promise<EmbeddingModelView> {
    const status = await assets.status();
    const ready = status.state === 'ready' && deps.runtimePresent && store.available();
    return {
      state: status.state, modelId: EMBEDDING_MODEL_META.modelId, totalBytes: status.totalBytes, files: status.files, lastError: status.lastError,
      runtime: deps.runtimePresent ? 'present' : 'missing', vectors: store.available() ? 'available' : 'unavailable', engine: ready && registered ? 'ready' : 'missing', notice: EMBEDDING_LOCAL_NOTICE,
    };
  }

  async function startInstall(actor: SaveSphereActor): Promise<EmbeddingModelView> {
    const current = await assets.status();
    if (current.state === 'ready') { await refresh(); return modelView(); }
    if (installation === undefined && !assets.installing()) {
      installation = (async (): Promise<void> => {
        try {
          const status = await assets.install();
          commit(ctx, () => { auditEvent(ctx, { event: 'savesphere.embedding-model-set', actor, at: ctx.now(), dedupeKey: `embeddings.model-install:${ctx.newId()}`, detail: { modelId: EMBEDDING_MODEL_META.modelId, action: 'installed', bytes: status.totalBytes } }); });
          if (deps.runtimePresent && store.available()) deps.service.setModel(EMBEDDING_MODEL_META, actor);
          await refresh();
        } catch {
          // The closed code is in the status (`lastError`); nothing else is kept.
        } finally {
          installation = undefined;
        }
      })();
    }
    return modelView();
  }

  return { refresh, modelView, startInstall, whenIdle: async () => { await installation; } };
}
