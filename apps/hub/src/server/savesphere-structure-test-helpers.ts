import path from 'node:path';
import type { BlobStore } from '../blobs/blob-store.js';
import { memoryMachineKeys } from '../savesphere/vault/vault-fixture.js';
import { createLocalBlobStore } from '../blobs/local-blob-store.js';
import { ensureLayout } from '../config/data-dir.js';
import { openSaveSphereDb } from '../savesphere-db/open.js';
import type { SaveSphereDb } from '../savesphere-db/open.js';
import { createContextAudit, createHubAi } from '../savesphere/ai/index.js';
import type { HubAi, HubAiOptions } from '../savesphere/ai/index.js';
import { createAiPipeline } from '../savesphere/ai/pipeline/pipeline.js';
import { createEmbeddingsService } from '../savesphere/ai/vectors/embeddings-service.js';
import type { EmbeddingsService } from '../savesphere/ai/vectors/embeddings-service.js';
import type { VectorStore } from '../savesphere/ai/vectors/vector-store.js';
import type { TranscriptionService } from '../savesphere/ai/transcription/transcription-service.js';
import type { CloudRecognitionService } from '../savesphere/ai/recognition/cloud-recognition-service.js';
import { createHubOrganize } from '../savesphere/ai/organize/index.js';
import type { HubOrganize } from '../savesphere/ai/organize/index.js';
import type { NearDuplicateStore } from '../savesphere/ai/organize/near-duplicates.js';
import { createEmbedEngine } from '../savesphere/ai/embeddings/embed-engine.js';
import type { EmbedEngine } from '../savesphere/ai/embeddings/embed-engine.js';
import type { PassageEmbedder } from '../savesphere/ai/embeddings/embed-core.js';
import type { ModelAssets } from '../savesphere/ai/embeddings/model-assets.js';
import { createHybridSearch } from '../savesphere/ai/hybrid/hybrid-search.js';
import type { HybridSearchService } from '../savesphere/ai/hybrid/hybrid-search.js';
import { createHubCopilot } from '../savesphere/copilot/index.js';
import type { HubCopilot } from '../savesphere/copilot/index.js';
import { createHubSummaries } from '../savesphere/summaries/index.js';
import type { HubSummaries } from '../savesphere/summaries/index.js';
import { createResurfaceService } from '../savesphere/resurface/index.js';
import type { ResurfaceService } from '../savesphere/resurface/index.js';
import { createNotifyService } from '../savesphere/notify/index.js';
import type { NotifyService } from '../savesphere/notify/index.js';
import type { DigestService } from '../savesphere/notify/digest/digest-service.js';
import type { SaveSphereContext } from '../savesphere/context.js';
import type { AiPipeline } from '../savesphere/ai/pipeline/pipeline.js';
import { JOB_KINDS } from '../queue/job-kinds.js';
import { createJobQueue } from '../queue/job-queue.js';
import { createHubSaveSphere } from '../savesphere/docs/wire.js';
import type { HubSaveSphere } from '../savesphere/docs/wire.js';
import { audit } from '../security/audit.js';
import { hubLoggerOptions } from './logger.js';
import { startAuthHub } from './auth-test-helpers.js';
import type { ApiResult, AuthHub, Signed } from './auth-test-helpers.js';
import { enrolled } from './device-test-helpers.js';
import { tempDir } from './test-helpers.js';

/** A real Hub over a real `savesphere.db` with the notes services (which carry the structure services): the harness of the structure route specs (32-SS5, Milestone 1007). */
export interface StructureHub {
  h: AuthHub;
  owner: Signed;
  sdb: SaveSphereDb;
  ss: HubSaveSphere;
  /** The AI foundation over an in-memory key store (`startStructureHub({ ai: true })`, Milestone 1025); undefined otherwise. */
  ai: HubAi | undefined;
  /** The AI pipeline over a real job queue on the same database (`startStructureHub({ ai: true, aiPipeline: true })`, Milestone 1027); undefined otherwise. */
  pipeline: AiPipeline | undefined;
  /** Real organization (`startStructureHub({ ai: true, aiPipeline: true, organize: true })`, Milestone 1032); undefined otherwise. */
  organize: HubOrganize | undefined;
  /** The Copilot (`startStructureHub({ ai: true, copilot: true })`, Milestone 1035); undefined otherwise. */
  copilot: HubCopilot | undefined;
  /** Summaries and related items (`startStructureHub({ ai: true, summaries: true })`, Milestone 1037); undefined otherwise. */
  summaries: HubSummaries | undefined;
  /** Resurfacing (Milestone 1038): always built; the re-rank sees the AI settings when `ai` is on and the vectors of `vectorStore` when given. */
  resurface: ResurfaceService;
  /** Notification preferences and the test preview (Milestone 1039): always built. */
  notify: NotifyService;
  /** The email digest (Milestone 1041), built by `startStructureHub({ digest })`; undefined otherwise (its routes then answer 409). */
  digest: DigestService | undefined;
  /** The embeddings service over the given vector store (`startStructureHub({ ai: true, aiPipeline: true, vectorStore })`, Milestone 1028); undefined otherwise. */
  embeddings: EmbeddingsService | undefined;
  /** The local embedding engine over the given model assets (`startStructureHub({ ..., vectorStore, embedModel })`, Milestone 1028); undefined otherwise. */
  embedEngine: EmbedEngine | undefined;
  /** The in-memory provider-key store behind `ai` (provider id to key): what a spec inspects to prove a key was stored and never echoed. */
  keyStore: Map<string, string>;
  bearer: string;
  device: string;
  call(method: string, path: string, body?: unknown, who?: Signed): Promise<ApiResult>;
  ok(method: string, path: string, body?: unknown, status?: number, who?: Signed): Promise<any>;
  rows(sql: string): any[];
  close(): Promise<void>;
}

export const B = '/savesphere';
export const reasonOf = (res: ApiResult): unknown => (res.json as { error?: { reason?: string } }).error?.reason;

export async function startStructureHub(options: { /** Wires history, purge, the vault (in-memory machine key store), the complete export and the capture service too, and takes a Fastify `configure` hook (Milestone 1046: the vault-leak route sweep). */ full?: boolean; configure?: NonNullable<Parameters<typeof startAuthHub>[0]>['configure']; /** Builds the email digest over the Hub's own services (Milestone 1041). */ digest?: (deps: { ctx: SaveSphereContext; resurface: ResurfaceService; notify: NotifyService }) => DigestService; rateLimit?: NonNullable<Parameters<typeof startAuthHub>[0]>['rateLimit']; blobs?: BlobStore; decksExportDir?: string; ai?: boolean; aiPipeline?: boolean; /** A vector store for the embeddings routes (Milestone 1028); needs `aiPipeline`. */ vectorStore?: VectorStore; /** The model assets, embedder and runtime flag behind the embedding model routes (Milestone 1028); needs `vectorStore`. */ /** A transcription controller (or a fake) for the transcription routes (Milestone 1030). */ transcription?: TranscriptionService; /** The per-item cloud recognition service (Milestone 1031). */ cloudRecognition?: CloudRecognitionService; /** Real organization (Milestone 1032): the processor and the routes; needs `aiPipeline`. `vectors` is the near-duplicate store (default none). */ organize?: boolean | { vectors?: NearDuplicateStore }; embedModel?: { assets: ModelAssets; embedder: PassageEmbedder; runtimePresent?: boolean }; /** The `fetch` and resolver seams of the AI adapters (Milestone 1026). */ aiOptions?: Pick<HubAiOptions, 'fetch' | 'resolveAll'>; logLines?: string[]; /** The hybrid search (Milestone 1029) over `vectorStore` and a crafted query embedder; the engine is `ready` unless given. */ hybrid?: { embedder: PassageEmbedder; store: VectorStore; engine?: () => 'ready' | 'missing' }; /** The Copilot (Milestone 1035) over the `hybrid` search (or, without one, the keyword search alone); needs `ai`. */ summaries?: boolean | { delimiter?: () => string; vectors?: VectorStore }; copilot?: boolean | { delimiter?: () => string; embedder?: PassageEmbedder } } = {}): Promise<StructureHub> {
  const root = tempDir('hub-savesphere-structure-');
  const layout = ensureLayout(root);
  const opened = openSaveSphereDb(layout);
  if (opened.status !== 'ready') throw new Error('savesphere.db not ready');
  const sdb = opened.store;
  let h: AuthHub;
  const fullBlobs = options.full === true ? createLocalBlobStore(layout) : undefined;
  // The `full` Hub shares one fixed clock between the Hub's sessions (the step-up window) and SaveSphere, as the upload Hub does.
  const fullClock = options.full === true ? { t: Date.parse('2026-12-17T09:00:00.000Z') } : undefined;
  const ss = createHubSaveSphere({ db: sdb.db, hubDb: () => h.hub.hub.db, auditWriter: (input) => audit(h.hub.hub.db, input), ...(fullClock === undefined ? {} : { now: () => fullClock.t }), ...(options.full === true && fullBlobs !== undefined ? { blobs: fullBlobs, machineKeys: memoryMachineKeys(), exports: { dir: path.join(layout.storageDir, 'exports'), blobs: fullBlobs, kdf: { m: 8, t: 1, p: 1 } } } : {}) });
  const keyStore = new Map<string, string>();
  const queue = createJobQueue({ db: sdb.db, now: ss.notes.ctx.now, kinds: [...JOB_KINDS] });
  const ai = options.ai === true ? createHubAi({ db: sdb.db, audit: createContextAudit(ss.notes.ctx), now: ss.notes.ctx.now, ...(options.aiOptions ?? {}), secrets: { has: (id) => keyStore.has(id), get: (id) => keyStore.get(id) ?? null, put: (id, key) => { keyStore.set(id, key); }, delete: (id) => keyStore.delete(id) } }) : undefined;
  // The pipeline's derived artifacts (a proposal, a summary) are stored as blobs: a real local blob store when the spec asked for organization and gave none.
  const pipelineBlobs = options.blobs ?? (options.organize === undefined || options.organize === false ? undefined : createLocalBlobStore(layout));
  const pipeline = ai !== undefined && options.aiPipeline === true
    ? createAiPipeline({ ctx: ss.notes.ctx, ai, audit: createContextAudit(ss.notes.ctx), enqueue: (input) => queue.enqueue(input), cancelQueued: (kinds, o) => queue.cancelQueued(kinds, o), blobs: pipelineBlobs, hubBusy: () => false })
    : undefined;
  const embeddings = pipeline !== undefined && options.vectorStore !== undefined ? createEmbeddingsService({ ctx: ss.notes.ctx, store: options.vectorStore, pipeline }) : undefined;
  const embedEngine = pipeline !== undefined && embeddings !== undefined && options.vectorStore !== undefined && options.embedModel !== undefined
    ? createEmbedEngine({ ctx: ss.notes.ctx, pipeline, store: options.vectorStore, service: embeddings, assets: options.embedModel.assets, embedder: options.embedModel.embedder, runtimePresent: options.embedModel.runtimePresent ?? true })
    : undefined;
  const organizeOption = options.organize === undefined || options.organize === false ? undefined : options.organize === true ? {} : options.organize;
  const organize = ai !== undefined && pipeline !== undefined && organizeOption !== undefined
    ? createHubOrganize({ ctx: ss.notes.ctx, notes: ss.notes, ai, pipeline, ...(pipelineBlobs === undefined ? {} : { blobs: pipelineBlobs }), ...(organizeOption.vectors === undefined ? {} : { vectors: organizeOption.vectors }) })
    : undefined;
  const hybridService = options.hybrid === undefined ? undefined : createHybridSearch({
    db: sdb.db, search: ss.notes.search, items: ss.notes.items, store: options.hybrid.store, embedder: options.hybrid.embedder, engine: options.hybrid.engine ?? (() => 'ready'), queryPrefix: '',
    status: () => ({ vectors: options.hybrid!.store.available() && options.hybrid!.store.open() ? options.hybrid!.store.count() : 0, passages: Number((sdb.db.prepare('SELECT COUNT(*) AS n FROM doc_blocks').get() as { n: number }).n), backfillRunning: false }),
  });
  const copilotOption = options.copilot === undefined || options.copilot === false ? undefined : options.copilot === true ? {} : options.copilot;
  const keywordOnly: HybridSearchService = {
    search: (query) => {
      const page = ss.notes.search.search(query);
      return Promise.resolve({ ...page, header: { mode: 'fts', degraded: 'no-model', ftsHits: page.results.length, vectorHits: 0, vectorCoverage: null, timingMs: { fts: 0, embed: 0, vector: 0, total: 0 } } });
    },
  };
  const copilot = ai !== undefined && copilotOption !== undefined
    ? createHubCopilot({ ctx: ss.notes.ctx, ai, hybrid: hybridService ?? keywordOnly, search: ss.notes.search, ...(copilotOption.delimiter === undefined ? {} : { delimiter: copilotOption.delimiter }), ...(copilotOption.embedder === undefined ? {} : { embedder: copilotOption.embedder, embeddingsReady: () => true }) })
    : undefined;
  const summariesOption = options.summaries === undefined || options.summaries === false ? undefined : options.summaries === true ? {} : options.summaries;
  const summaries = ai !== undefined && summariesOption !== undefined
    ? createHubSummaries({ ctx: ss.notes.ctx, ai, vectors: summariesOption.vectors ?? options.vectorStore, ...(summariesOption.delimiter === undefined ? {} : { delimiter: summariesOption.delimiter }) })
    : undefined;
  const resurface = createResurfaceService({ ctx: ss.notes.ctx, items: ss.notes.items, ...(ai === undefined ? {} : { ai }), ...(options.vectorStore === undefined ? {} : { vectors: options.vectorStore }) });
  const notify = createNotifyService({ ctx: ss.notes.ctx });
  const digest = options.digest === undefined ? undefined : options.digest({ ctx: ss.notes.ctx, resurface, notify });
  h = await startAuthHub({ dataRoot: root, ...(fullClock === undefined ? {} : { clock: fullClock }), saveSphereResurface: { service: resurface }, saveSphereNotify: { service: notify }, ...(digest === undefined ? {} : { saveSphereNotifyDigest: { service: digest } }), ...(summaries === undefined ? {} : { saveSphereSummaries: summaries }), ...(copilot === undefined ? {} : { saveSphereCopilot: { service: copilot.service } }), ...(organize === undefined ? {} : { saveSphereOrganize: { service: organize.service } }), ...(options.transcription === undefined ? {} : { saveSphereTranscription: { service: options.transcription } }), ...(options.cloudRecognition === undefined ? {} : { saveSphereCloudRecognition: { service: options.cloudRecognition } }), ...(hybridService === undefined ? {} : { saveSphereHybrid: { service: hybridService } }), ...(pipeline === undefined ? {} : { saveSphereAiPipeline: { pipeline, maintenance: false as const } }), ...(embeddings === undefined ? {} : { saveSphereEmbeddings: { service: embeddings, ...(embedEngine === undefined ? {} : { engine: embedEngine }) } }), ...(options.logLines === undefined ? {} : { logger: hubLoggerOptions({ write: (chunk: string) => { options.logLines!.push(chunk); } }, { DUDE_HUB_LOG_LEVEL: 'trace' }) }), ...(ai === undefined ? {} : { saveSphereAi: { ai } }), saveSphereDocs: { store: ss.docs }, saveSphereNotes: { services: ss.notes, ...(options.blobs === undefined ? (fullBlobs === undefined ? {} : { blobs: fullBlobs }) : { blobs: options.blobs }) }, ...(options.full === true ? { saveSphereHistory: { service: ss.history }, saveSpherePurge: { service: ss.purge }, ...(ss.vault ? { saveSphereVault: { service: ss.vault, idleWatchMs: 0 } } : {}), ...(ss.exports ? { saveSphereExport: { service: ss.exports } } : {}), saveSphereCapture: { service: ss.capture } } : {}), ...(options.configure === undefined ? {} : { configure: options.configure }), ...(options.decksExportDir === undefined ? {} : { saveSphereDecksExport: { dir: options.decksExportDir } }), ...(options.rateLimit === undefined ? {} : { rateLimit: options.rateLimit }) });
  const owner = await h.signIn();
  const device = (await enrolled(h, owner)).token;
  const bearer = (await h.call('POST', '/auth/owner/bearer', { bearer: device, body: { password: 'a very long password' } })).json.accessToken as string;
  const call = (method: string, path: string, body?: unknown, who: Signed = owner): Promise<ApiResult> =>
    h.call(method, path, { cookie: who.cookie, csrf: who.csrf, ...(body === undefined ? {} : { body }) });
  return {
    h, owner, sdb, ss, ai, pipeline, organize, copilot, summaries, resurface, notify, digest, embeddings, embedEngine, keyStore, bearer, device, call,
    ok: async (method, path, body, status = 200, who) => {
      const res = await call(method, path, body, who);
      if (res.status !== status) throw new Error(`${method} ${path} -> ${res.status} (wanted ${status}): ${res.raw.body.slice(0, 400)}`);
      return res.json;
    },
    rows: (sql) => sdb.db.prepare(sql).all() as any[],
    close: async () => { await h.close(); ss.docs.dispose(); sdb.close(); },
  };
}
