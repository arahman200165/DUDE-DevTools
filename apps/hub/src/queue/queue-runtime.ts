import { existsSync } from 'node:fs';
import type { HubQueueStatusResponse } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import type { BlobStore } from '../blobs/blob-store.js';
import { createLocalBlobStore } from '../blobs/local-blob-store.js';
import type { HubPaths } from '../config/data-dir.js';
import { drainAuditOutbox } from '../savesphere-db/audit-outbox.js';
import { openSaveSphereDb } from '../savesphere-db/open.js';
import type { SaveSphereDb } from '../savesphere-db/open.js';
import type { AuditInput } from '../security/audit.js';
import { createWorkerPool } from '../workers/worker-pool.js';
import type { WorkerRunner } from '../workers/worker-pool.js';
import { createDiskGuard, createVolumeProbe } from '../uploads/disk-guard.js';
import { createUploadService } from '../uploads/upload-service.js';
import type { UploadService } from '../uploads/upload-service.js';
import type { LinkFetchService } from '../savesphere/capture/link-fetch-service.js';
import type { ArchiveService } from '../savesphere/archive/archive-service.js';
import type { ReadableTextService } from '../savesphere/processing/readable-text-service.js';
import type { ExtractTextService } from '../savesphere/processing/extract-text-service.js';
import type { GmailConnector } from '../savesphere/mail/gmail/gmail-connector.js';
import type { GraphConnector } from '../savesphere/mail/graph/graph-connector.js';
import type { ImapConnector } from '../savesphere/mail/imap/imap-connector.js';
import type { ImportRunService } from '../savesphere/import/import-run-service.js';
import type { InkRecognitionService } from '../savesphere/recognition/ink-recognition-service.js';
import type { PdfExportService } from '../savesphere/pdf-export/export-service.js';
import type { RecognitionFramework } from '../savesphere/recognition/recognition-framework.js';
import type { ItemPropertiesService } from '../savesphere/structure/item-properties-service.js';
import type { ComputedColumnsService } from '../savesphere/structure/computed-columns.js';
import { AI_KIND_CONCURRENCY, isAiJobKind } from '../savesphere/ai/pipeline/job-kinds.js';
import type { AiPipeline } from '../savesphere/ai/pipeline/pipeline.js';
import { MAIL_POLL_INTERVAL_MS, MAIL_POLL_KIND } from '../savesphere/mail/gmail/gmail-job.js';
import { EMAIL_DIGEST_KIND, EMAIL_DIGEST_TICK_MS } from '../savesphere/notify/digest/digest-job.js';
import type { DigestService } from '../savesphere/notify/digest/digest-service.js';
import { createDefaultJobHandlers } from './handlers.js';
import { createJobQueue } from './job-queue.js';
import type { JobQueue } from './job-queue.js';
import { createQueueRunner } from './queue-runner.js';
import type { QueueRunner, QueueSchedule, RunnerJobRegistry } from './queue-runner.js';

/** How often the scheduled blob maintenance is queued. */
export const BLOB_VERIFY_INTERVAL_MS = 6 * 3600_000;
export const BLOB_STAGING_SWEEP_INTERVAL_MS = 24 * 3600_000;
export const UPLOADS_EXPIRE_INTERVAL_MS = 15 * 60_000;
/** The recovery sweep of bookmarks still waiting for their link fetch (Milestone 896). */
export const LINK_FETCH_SWEEP_INTERVAL_MS = 15 * 60_000;

export const DEFAULT_QUEUE_SCHEDULES: readonly QueueSchedule[] = [
  { kind: 'blobs.verify', intervalMs: BLOB_VERIFY_INTERVAL_MS, payload: { limit: 25 } },
  { kind: 'blobs.staging-sweep', intervalMs: BLOB_STAGING_SWEEP_INTERVAL_MS, payload: {} },
  { kind: 'uploads.expire', intervalMs: UPLOADS_EXPIRE_INTERVAL_MS, payload: {} },
  { kind: 'capture.fetch-metadata', intervalMs: LINK_FETCH_SWEEP_INTERVAL_MS, payload: {} },
  /** The Gmail connector's five-minute poll (Milestone 907); it does nothing until a connection exists. */
  { kind: MAIL_POLL_KIND, intervalMs: MAIL_POLL_INTERVAL_MS, payload: {} },
  /** The email digest's tick (Milestone 1041): looks at the owner's schedule and returns at once unless a digest is due. */
  { kind: EMAIL_DIGEST_KIND, intervalMs: EMAIL_DIGEST_TICK_MS, payload: {} },
];

/** Why an existing `savesphere.db` would not open. */
export type SaveSphereUnavailable = 'upgrade-failed' | 'newer-database' | 'unreadable';

export interface QueueRuntimeOptions {
  /** Told when `savesphere.db` exists but will not open, so the Hub can say so (`status`, `service update`, `doctor`). */
  onUnavailable?: (reason: SaveSphereUnavailable) => void;
  paths: HubPaths;
  /** Writes a drained outbox event into `dude-devtools.db`'s audit log. */
  hubDb: Db;
  auditWriter: (input: AuditInput) => void;
  /** Worker processes at once (default 2). */
  workerPoolSize?: number;
  log?: (event: string, detail: Record<string, unknown>) => void;
}

export interface QueueRuntime {
  /** The read model behind `GET /api/v1/queue`. */
  status(): HubQueueStatusResponse;
  /** The one open `savesphere.db` connection (the ingest token scaffold, Milestone 843, shares it); closed by `stop`. */
  readonly db: Db;
  /** The resumable upload service (Milestone 845) over the same `savesphere.db`, blob store and uploads directory; the upload routes and the `uploads.expire` job share it. */
  readonly uploads: UploadService;
  /** The content-addressed blob store the uploads write into; the SaveSphere blob download (Milestone 868) streams from the same instance. */
  readonly blobs: BlobStore;
  /** Adds a job to the durable queue (the capture service queues a new bookmark's link fetch through this). Throws for an unknown kind. */
  enqueue: JobQueue['enqueue'];
  /** Binds the bookmark link-fetch service, which is built after the runtime (it needs the notes services); until then `capture.fetch-metadata` does nothing. */
  bindLinkFetch(service: Pick<LinkFetchService, 'run'>): void;
  /** Binds the readable-text snapshot service (Milestone 896 part B), built after the runtime like the link-fetch service; until then `capture.readable-text` does nothing. */
  bindReadableText(service: Pick<ReadableTextService, 'run'>): void;
  /** Binds the text-extraction service (Milestone 917), built after the runtime like the link-fetch service; until then `capture.extract-text` does nothing. */
  bindExtractText(service: Pick<ExtractTextService, 'run'>): void;
  /** Binds the archive-original service (Milestone 897), built after the runtime like the link-fetch service; until then `capture.archive-original` does nothing. */
  bindArchive(service: Pick<ArchiveService, 'run'>): void;
  /** Binds the Gmail connector (Milestone 907), built after the runtime like the link-fetch service; until then `mail.poll` does nothing. */
  bindGmail(service: Pick<GmailConnector, 'pollDue'>): void;
  /** Binds the Microsoft Graph connector (Milestone 908); the same `mail.poll` sweep polls it after Gmail. */
  bindGraph(service: Pick<GraphConnector, 'pollDue'>): void;
  /** Binds the IMAP connector (Milestone 909); the same `mail.poll` sweep polls it after Graph. */
  bindImap(service: Pick<ImapConnector, 'pollDue'>): void;
  /** Binds the email digest (Milestone 1041), built after the runtime; until then `notify.email-digest` does nothing. */
  bindDigest(service: Pick<DigestService, 'runDue'>): void;
  /** Binds the import run service (Milestone 912), built after the runtime like the link-fetch service; until then `import.parse` and `import.commit` do nothing. */
  bindImportRuns(service: Pick<ImportRunService, 'runParse' | 'runCommit'> & Partial<Pick<ImportRunService, 'runResolveLinks' | 'runGraphFetch'>>): void;
  /** Binds the handwriting recognition service (Milestone 973), built after the runtime like the link-fetch service; until then `ink.recognize` does nothing. */
  bindInkRecognition(service: Pick<InkRecognitionService, 'run'>): void;
  /** Binds the annotated-copy export (Milestone 980), built after the runtime like the link-fetch service; until then `pdf.export-annotated` does nothing. */
  bindPdfExport(service: Pick<PdfExportService, 'run'>): void;
  /** Binds the recognition framework (Milestone 983), built after the runtime like the link-fetch service; until then `ocr.page`, `ocr.image`, `samsung.recover-ink` and `recognition.backfill` do nothing. */
  bindRecognition(service: Pick<RecognitionFramework, 'runJob'>): void;
  /** Binds the item property service (Milestone 1007), built after the runtime like the link-fetch service; until then `structure.promote-source-meta` does nothing. */
  bindStructure(service: Pick<ItemPropertiesService, 'promoteType'>): void;
  /** Binds the materialized computed columns (Milestone 1011); until then `structure.recompute-formulas` does nothing. */
  bindComputed(service: Pick<ComputedColumnsService, 'recomputeStep'>): void;
  /**
   * Binds the AI processing pipeline (32-SS5, Milestone 1027), built after the runtime like the recognition framework. Until it is bound no `ai.*` job is claimed (the work waits in the queue); afterwards the global pause
   * (`pipeline.mayClaim`) holds every AI kind back and each kind runs at most `AI_KIND_CONCURRENCY` jobs at once.
   */
  bindAi(service: Pick<AiPipeline, 'runJob' | 'mayClaim'>): void;
  /** Removes the QUEUED jobs of the given kinds (the owner's "cancel queued AI work" and the debounce's replacement); returns how many. */
  cancelQueued: JobQueue['cancelQueued'];
  /** The worker pool the queue runs its `worker` jobs in; the readable-text extractor runs its child processes in it (`savesphere/processing/extraction-runner.ts`). */
  readonly workers: WorkerRunner;
  /** Starts the runner (recovers interrupted jobs first) and reports into the job registry. */
  start(registry: RunnerJobRegistry): Promise<void>;
  /** Stops the runner and its workers, then closes `savesphere.db`. */
  stop(): Promise<void>;
}

/**
 * The Hub's queue, assembled for `run` (32-SS1, Milestone 834). It exists only when `savesphere.db` already does: a Hub that never
 * provisioned SaveSphere gets no file, no runner and no worker process (provisioning is Milestone 835). A refused or unreadable
 * store yields undefined and never blocks start. The pool spawns a process only when a `worker` job runs, and none of today's
 * handlers is one.
 */
export function createQueueRuntime(options: QueueRuntimeOptions): QueueRuntime | undefined {
  if (!existsSync(options.paths.saveSphereDbPath)) return undefined;
  const opened = openSaveSphereDb(options.paths);
  if (opened.status !== 'ready') {
    const reason: SaveSphereUnavailable = opened.status === 'incompatible' ? 'newer-database' : opened.upgradeFailed ? 'upgrade-failed' : 'unreadable';
    options.log?.('queue.unavailable', { reason });
    options.onUnavailable?.(reason);
    return undefined;
  }
  const store: SaveSphereDb = opened.store;
  const queue = createJobQueue({ db: store.db });
  const workers = createWorkerPool({ scratchRoot: options.paths.workersDir, ...(options.workerPoolSize === undefined ? {} : { size: options.workerPoolSize }) });
  const blobs = createLocalBlobStore(options.paths);
  const drainAudit = (): void => { try { drainAuditOutbox(store.db, options.hubDb, options.auditWriter); } catch { /* retried by the next drain */ } };
  const uploads = createUploadService({ db: store.db, paths: options.paths, blobs, guard: createDiskGuard({ probe: createVolumeProbe(options.paths.uploadsDir) }), drainAudit });
  let linkFetch: Pick<LinkFetchService, 'run'> | undefined;
  let readableText: Pick<ReadableTextService, 'run'> | undefined;
  let extractText: Pick<ExtractTextService, 'run'> | undefined;
  let archive: Pick<ArchiveService, 'run'> | undefined;
  let gmail: Pick<GmailConnector, 'pollDue'> | undefined;
  let graph: Pick<GraphConnector, 'pollDue'> | undefined;
  let imap: Pick<ImapConnector, 'pollDue'> | undefined;
  let digest: Pick<DigestService, 'runDue'> | undefined;
  let importRuns: (Pick<ImportRunService, 'runParse' | 'runCommit'> & Partial<Pick<ImportRunService, 'runResolveLinks' | 'runGraphFetch'>>) | undefined;
  let inkRecognition: Pick<InkRecognitionService, 'run'> | undefined;
  let pdfExport: Pick<PdfExportService, 'run'> | undefined;
  let recognition: Pick<RecognitionFramework, 'runJob'> | undefined;
  let structure: Pick<ItemPropertiesService, 'promoteType'> | undefined;
  let computed: Pick<ComputedColumnsService, 'recomputeStep'> | undefined;
  let ai: Pick<AiPipeline, 'runJob' | 'mayClaim'> | undefined;
  const handlers = createDefaultJobHandlers({ db: store.db, blobs, drainAudit, uploads, inkRecognition: () => inkRecognition, pdfExport: () => pdfExport, recognition: () => recognition, structure: () => structure, computed: () => computed, ai: () => ai, digest: () => digest, linkFetch: () => linkFetch, readableText: () => readableText, extractText: () => extractText, archive: () => archive, gmail: () => gmail, graph: () => graph, imap: () => imap, importRuns: () => importRuns });
  let runner: QueueRunner | undefined;
  return {
    status: () => queue.status(),
    enqueue: (input) => queue.enqueue(input),
    bindLinkFetch: (service) => { linkFetch = service; },
    bindReadableText: (service) => { readableText = service; },
    bindExtractText: (service) => { extractText = service; },
    bindArchive: (service) => { archive = service; },
    bindGmail: (service) => { gmail = service; },
    bindGraph: (service) => { graph = service; },
    bindImap: (service) => { imap = service; },
    bindDigest: (service) => { digest = service; },
    bindImportRuns: (service) => { importRuns = service; },
    bindInkRecognition: (service) => { inkRecognition = service; },
    bindPdfExport: (service) => { pdfExport = service; },
    bindRecognition: (service) => { recognition = service; },
    bindStructure: (service) => { structure = service; },
    bindComputed: (service) => { computed = service; },
    bindAi: (service) => { ai = service; },
    cancelQueued: (kinds, options) => queue.cancelQueued(kinds, options),
    workers,
    db: store.db,
    uploads,
    blobs,
    async start(registry) {
      await workers.start();
      runner = createQueueRunner({ queue, handlers, workers, registry, db: store.db, schedules: DEFAULT_QUEUE_SCHEDULES, kindLimits: AI_KIND_CONCURRENCY, claimFilter: (kind) => !isAiJobKind(kind) || (ai !== undefined && ai.mayClaim(kind)), ...(options.log ? { log: options.log } : {}) });
      runner.start();
    },
    async stop() {
      await runner?.stop();
      await workers.shutdown();
      store.close();
    },
  };
}
