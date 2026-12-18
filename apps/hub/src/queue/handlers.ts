import type { Db } from '@dude-devtools/sqlite-store';
import { verifyBlobBatch } from '../blobs/verify.js';
import type { LocalBlobStore } from '../blobs/local-blob-store.js';
import { FETCH_METADATA_KIND, FETCH_METADATA_MAX_ATTEMPTS, FETCH_METADATA_TIMEOUT_MS } from '../savesphere/capture/link-fetch-service.js';
import type { LinkFetchService } from '../savesphere/capture/link-fetch-service.js';
import { ARCHIVE_JOB_TIMEOUT_MS, ARCHIVE_KIND, ARCHIVE_MAX_ATTEMPTS } from '../savesphere/archive/archive-service.js';
import type { ArchiveService } from '../savesphere/archive/archive-service.js';
import { READABLE_TEXT_KIND, READABLE_TEXT_MAX_ATTEMPTS, READABLE_TEXT_TIMEOUT_MS } from '../savesphere/processing/readable-text-service.js';
import type { ReadableTextService } from '../savesphere/processing/readable-text-service.js';
import { EXTRACT_TEXT_KIND, EXTRACT_TEXT_MAX_ATTEMPTS, EXTRACT_TEXT_TIMEOUT_MS } from '../savesphere/processing/extract-text-service.js';
import type { ExtractTextService } from '../savesphere/processing/extract-text-service.js';
import { GMAIL_POLL_JOB_TIMEOUT_MS, MAIL_POLL_KIND } from '../savesphere/mail/gmail/gmail-job.js';
import { EMAIL_DIGEST_JOB_TIMEOUT_MS, EMAIL_DIGEST_KIND } from '../savesphere/notify/digest/digest-job.js';
import type { DigestService } from '../savesphere/notify/digest/digest-service.js';
import type { GmailConnector } from '../savesphere/mail/gmail/gmail-connector.js';
import type { GraphConnector } from '../savesphere/mail/graph/graph-connector.js';
import type { ImapConnector } from '../savesphere/mail/imap/imap-connector.js';
import {
  IMPORT_COMMIT_JOB_TIMEOUT_MS, IMPORT_COMMIT_KIND, IMPORT_GRAPH_FETCH_KIND, IMPORT_JOB_MAX_ATTEMPTS, IMPORT_PARSE_JOB_TIMEOUT_MS, IMPORT_PARSE_KIND,
} from '../savesphere/import/import-run-service.js';
import type { ImportRunService } from '../savesphere/import/import-run-service.js';
import { IMPORT_RESOLVE_JOB_TIMEOUT_MS, IMPORT_RESOLVE_LINKS_KIND, IMPORT_RESOLVE_MAX_ATTEMPTS } from '../savesphere/import/import-short-links.js';
import { INK_RECOGNIZE_KIND, INK_RECOGNIZE_MAX_ATTEMPTS, INK_RECOGNIZE_TIMEOUT_MS } from '../savesphere/recognition/ink-recognition-service.js';
import type { InkRecognitionService } from '../savesphere/recognition/ink-recognition-service.js';
import { PDF_EXPORT_KIND, PDF_EXPORT_MAX_ATTEMPTS, PDF_EXPORT_TIMEOUT_MS } from '../savesphere/pdf-export/export-service.js';
import type { PdfExportService } from '../savesphere/pdf-export/export-service.js';
import {
  OCR_IMAGE_KIND, OCR_PAGE_KIND, RECOGNITION_BACKFILL_KIND, RECOGNITION_JOB_MAX_ATTEMPTS, RECOGNITION_JOB_TIMEOUTS_MS, SAMSUNG_RECOVER_INK_KIND,
} from '../savesphere/recognition/recognition-framework.js';
import type { RecognitionFramework, RecognitionJobKind } from '../savesphere/recognition/recognition-framework.js';
import { PROMOTE_SOURCE_META_KIND, PROMOTE_SOURCE_META_TIMEOUT_MS, runPromoteSourceMeta } from '../savesphere/structure/promotion-job.js';
import type { ItemPropertiesService } from '../savesphere/structure/item-properties-service.js';
import { RECOMPUTE_FORMULAS_KIND, RECOMPUTE_FORMULAS_TIMEOUT_MS, runRecomputeFormulas } from '../savesphere/structure/recompute-job.js';
import type { ComputedColumnsService } from '../savesphere/structure/computed-columns.js';
import { AI_JOB_KINDS, AI_JOB_MAX_ATTEMPTS, AI_KIND_TIMEOUT_MS } from '../savesphere/ai/pipeline/job-kinds.js';
import type { AiPipeline } from '../savesphere/ai/pipeline/pipeline.js';
import { PermanentJobError } from './job-error.js';
import type { JobHandlers } from './job-kinds.js';
import type { UploadService } from '../uploads/upload-service.js';

export interface DefaultJobHandlerDeps {
  /** The `savesphere.db` connection (the blob catalogue). */
  db: Db;
  blobs: LocalBlobStore;
  now?: () => number;
  /** Drains audit outbox rows a blob job wrote into `dude-devtools.db` (called after a run that wrote some). */
  drainAudit?: () => void;
  /** The resumable upload service (Milestone 845); without it `uploads.expire` is a no-op that reports nothing to expire. */
  uploads?: UploadService;
  /**
   * The bookmark link-fetch service (Milestone 896). It is built with the SaveSphere services, after the queue runtime, so the handler reads it through a getter; until it is bound
   * `capture.fetch-metadata` reports that nothing is set up (and does nothing).
   */
  linkFetch?: () => Pick<LinkFetchService, 'run'> | undefined;
  /**
   * The readable-text snapshot service (Milestone 896 part B), bound after the queue runtime like `linkFetch`. The job runs in the Hub (it needs the database, the blob store and the fetcher) and
   * hands the page to a child process of the worker pool for the DOM work, so its handler is `inline`.
   */
  readableText?: () => Pick<ReadableTextService, 'run'> | undefined;
  /**
   * The text-extraction service (Milestone 917, PD-198), bound after the queue runtime like `linkFetch`. The job runs in the Hub (it needs the database and the blob store) and hands the original to a
   * child process of the worker pool for the parsing, so its handler is `inline`.
   */
  extractText?: () => Pick<ExtractTextService, 'run'> | undefined;
  /**
   * The archive-original service (Milestone 897), bound after the queue runtime like `linkFetch`. The job runs in the Hub (it needs the database and the blob store) and starts the owner's `yt-dlp`
   * as a child process under the sandbox rules, so its handler is `inline`; its timeout is the longest an owner may set plus the time to store the file.
   */
  archive?: () => Pick<ArchiveService, 'run'> | undefined;
  /**
   * The Gmail connector (Milestone 907), bound after the queue runtime like `linkFetch`. The `mail.poll` sweep runs in the Hub (it needs the database, the blob store and the mail parser pool) and is `inline`.
   */
  gmail?: () => Pick<GmailConnector, 'pollDue'> | undefined;
  /** The Microsoft Graph connector (Milestone 908): polled in the same `mail.poll` sweep, after Gmail. */
  graph?: () => Pick<GraphConnector, 'pollDue'> | undefined;
  /** The IMAP connector (Milestone 909): polled in the same `mail.poll` sweep, after Graph. */
  imap?: () => Pick<ImapConnector, 'pollDue'> | undefined;
  /**
   * The import run service (Milestone 912, PD-197), bound after the queue runtime like `linkFetch`. `import.parse` and `import.commit` run in the Hub (they need the database and the blob store); the
   * untrusted archive is read by the memory-limited parse worker the service starts through the worker pool, so both handlers are `inline`.
   */
  importRuns?: () => (Pick<ImportRunService, 'runParse' | 'runCommit'> & Partial<Pick<ImportRunService, 'runResolveLinks' | 'runGraphFetch'>>) | undefined;
  /**
   * The handwriting recognition service (Milestone 973, PD-224), bound after the queue runtime like `linkFetch`. `ink.recognize` runs in the Hub (it needs the database and the document store) and
   * hands the strokes to the engine the registry selects; with no engine registered it completes as `no-engine`. It is `inline`.
   */
  inkRecognition?: () => Pick<InkRecognitionService, 'run'> | undefined;
  /**
   * The annotated-copy export (Milestone 980, PD-227), bound after the queue runtime like `linkFetch`. `pdf.export-annotated` runs in the Hub (it needs the database, the blob store and the document store) and hands the
   * original and the plan to a child process of the worker pool for the PDF work, so its handler is `inline`.
   */
  pdfExport?: () => Pick<PdfExportService, 'run'> | undefined;
  /**
   * The recognition framework (Milestone 983, PD-229, PD-235), bound after the queue runtime like `linkFetch`. `ocr.page`, `ocr.image`, `samsung.recover-ink` and `recognition.backfill` run in the Hub (they need the
   * database and the blob store) and are `inline`. Until the engines and the coverage exist (Milestones 984 to 987) each of them fails with a typed `RecognitionUnavailableError` instead of finishing.
   */
  recognition?: () => Pick<RecognitionFramework, 'runJob'> | undefined;
  /**
   * The item property service (32-SS5, Milestone 1007, PD-244), bound after the queue runtime like `linkFetch`. `structure.promote-source-meta` copies the `source_meta` keys that match a property of a type into
   * properties, in bounded steps in the Hub (it needs the database); it is `inline`, idempotent and never deletes `source_meta`.
   */
  structure?: () => Pick<ItemPropertiesService, 'promoteType'> | undefined;
  /**
   * The Hub's materialized computed columns (32-SS5, Milestone 1011, PD-245), bound after the queue runtime. `structure.recompute-formulas` backfills a new or rebuilt column in bounded batches and drains the
   * maintenance queue; it is `inline`, idempotent and resumable.
   */
  computed?: () => Pick<ComputedColumnsService, 'recomputeStep'> | undefined;
  /**
   * The AI processing pipeline (32-SS5, Milestone 1027, PD-254), bound after the queue runtime like `linkFetch`. The six `ai.*` kinds run in the Hub (they need the database and the broker) and are `inline`. The runner
   * never claims an `ai.*` job until the pipeline is bound (`queue-runtime.ts`), so a job queued before it exists simply waits. Each handler is the pipeline's `runJob`: the processor registry decides what runs, and an
   * engine that is not installed yet (embeddings, transcription, cloud recognition, organization) fails the job closed with `engine-missing`, non-retryable.
   */
  ai?: () => Pick<AiPipeline, 'runJob'> | undefined;
  /**
   * The email digest (32-SS5, Milestone 1041, PD-260), bound after the queue runtime like `linkFetch`. `notify.email-digest` is a cheap tick (every five minutes) that looks at the owner's schedule and, when a digest is due, sends
   * ONE fixed-template message through the owner's own mail account; it needs the database and the connectors, so it runs in the Hub (`inline`). Until it is bound the tick does nothing.
   */
  digest?: () => Pick<DigestService, 'runDue'> | undefined;
}

const HOUR_MS = 3600_000;
export const DEFAULT_STAGING_MAX_AGE_MS = 24 * HOUR_MS;
const MIN_STAGING_MAX_AGE_MS = HOUR_MS;

function payloadObject(payload: unknown): Record<string, unknown> {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) throw new PermanentJobError('The job payload must be an object.');
  return payload as Record<string, unknown>;
}

const optionalInt = (value: unknown, name: string): number | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) throw new PermanentJobError(`The job payload field "${name}" must be a positive integer.`);
  return value;
};

/**
 * The handlers the Hub registers today (32-SS1, Milestone 834): `noop.echo` (tests and the queue's own health check),
 * `blobs.verify` (re-hash a batch of blobs through `verifyBlobBatch`) and `blobs.staging-sweep` (remove abandoned `.part` files).
 * All three are `inline`: they need the Hub's database and blob store and do bounded work. Later phases add their kinds to
 * `JOB_KINDS` and extend this map (or register `worker` handlers whose code lives in `workers/worker-job-handlers.ts`).
 */
export function createDefaultJobHandlers(deps: DefaultJobHandlerDeps): JobHandlers {
  const now = deps.now ?? Date.now;
  return {
    'noop.echo': {
      isolation: 'inline',
      timeoutMs: 5_000,
      maxAttempts: 2,
      run: async ({ job }) => ({ summary: 'Echoed the payload.', data: { echo: job.payload as Record<string, unknown> } }),
    },
    'blobs.verify': {
      isolation: 'inline',
      timeoutMs: 10 * 60_000,
      hubJobId: 'blobs-verify',
      run: async ({ job }) => {
        const limit = optionalInt(payloadObject(job.payload)['limit'], 'limit');
        const result = await verifyBlobBatch({ db: deps.db, store: deps.blobs, now, ...(limit === undefined ? {} : { limit }), ...(deps.drainAudit ? { afterCommit: deps.drainAudit } : {}) });
        const problems = result.corrupt.length + result.missing.length;
        return {
          summary: problems === 0
            ? `Checked ${result.checked} attachment${result.checked === 1 ? '' : 's'}; all intact.`
            : `Checked ${result.checked}; ${result.corrupt.length} corrupt, ${result.missing.length} missing.`,
          data: { checked: result.checked, ok: result.ok, corrupt: result.corrupt.length, missing: result.missing.length },
          attention: problems > 0,
        };
      },
    },
    'blobs.staging-sweep': {
      isolation: 'inline',
      timeoutMs: 2 * 60_000,
      hubJobId: 'blobs-staging-sweep',
      run: async ({ job }) => {
        const maxAgeMs = optionalInt(payloadObject(job.payload)['maxAgeMs'], 'maxAgeMs') ?? DEFAULT_STAGING_MAX_AGE_MS;
        if (maxAgeMs < MIN_STAGING_MAX_AGE_MS) throw new PermanentJobError('The staging sweep keeps files for at least one hour.');
        const removed = await deps.blobs.sweepStaging(maxAgeMs, now());
        return { summary: removed === 0 ? 'No abandoned upload files.' : `Removed ${removed} abandoned upload file${removed === 1 ? '' : 's'}.`, data: { removed } };
      },
    },
    [FETCH_METADATA_KIND]: {
      isolation: 'inline',
      timeoutMs: FETCH_METADATA_TIMEOUT_MS,
      maxAttempts: FETCH_METADATA_MAX_ATTEMPTS,
      run: async ({ job, signal }) => {
        const service = deps.linkFetch?.();
        if (service === undefined) return { summary: 'Link fetching is not set up on this Hub.' };
        return service.run(job.payload, job.attempt, signal);
      },
    },
    [READABLE_TEXT_KIND]: {
      isolation: 'inline',
      timeoutMs: READABLE_TEXT_TIMEOUT_MS,
      maxAttempts: READABLE_TEXT_MAX_ATTEMPTS,
      run: async ({ job, signal }) => {
        const service = deps.readableText?.();
        if (service === undefined) return { summary: 'Page text snapshots are not set up on this Hub.' };
        return service.run(job.payload, job.attempt, signal);
      },
    },
    [EXTRACT_TEXT_KIND]: {
      isolation: 'inline',
      timeoutMs: EXTRACT_TEXT_TIMEOUT_MS,
      maxAttempts: EXTRACT_TEXT_MAX_ATTEMPTS,
      run: async ({ job, signal }) => {
        const service = deps.extractText?.();
        if (service === undefined) return { summary: 'Text extraction is not set up on this Hub.' };
        return service.run(job.payload, job.attempt, signal);
      },
    },
    [ARCHIVE_KIND]: {
      isolation: 'inline',
      timeoutMs: ARCHIVE_JOB_TIMEOUT_MS,
      maxAttempts: ARCHIVE_MAX_ATTEMPTS,
      run: async ({ job, signal }) => {
        const service = deps.archive?.();
        if (service === undefined) return { summary: 'Archiving originals is not set up on this Hub.' };
        return service.run(job.payload, job.attempt, signal);
      },
    },
    [EMAIL_DIGEST_KIND]: {
      isolation: 'inline',
      timeoutMs: EMAIL_DIGEST_JOB_TIMEOUT_MS,
      maxAttempts: 1,
      run: async ({ signal }) => {
        const service = deps.digest?.();
        if (service === undefined) return { summary: 'The email digest is not set up on this Hub.' };
        const result = await service.runDue(signal);
        // The summary is a closed word (never a count, an address or content); a failed send is flagged so the job view shows it.
        return { summary: `Email digest: ${result.outcome}.`, data: { outcome: result.outcome, ...(result.code === undefined ? {} : { code: result.code }) }, ...(result.outcome === 'failed' ? { attention: true } : {}) };
      },
    },
    [MAIL_POLL_KIND]: {
      isolation: 'inline',
      timeoutMs: GMAIL_POLL_JOB_TIMEOUT_MS,
      run: async ({ signal }) => {
        // One sweep, three providers (Milestones 907 to 909): Gmail, then Microsoft Graph, then IMAP; any may be absent. A throwing provider never keeps another from running.
        const gmail = deps.gmail?.();
        const graph = deps.graph?.();
        const imap = deps.imap?.();
        if (gmail === undefined && graph === undefined && imap === undefined) return { summary: 'Mail polling is not set up on this Hub.' };
        let polled = 0;
        let attention = false;
        for (const service of [gmail, graph, imap]) {
          if (service === undefined || signal.aborted) continue;
          try { const result = await service.pollDue(signal); polled += result.polled; attention = attention || result.attention; } catch { attention = true; }
        }
        return { summary: polled === 0 ? 'No mail connection was due.' : `Polled ${polled} mail connection${polled === 1 ? '' : 's'}.`, data: { polled }, ...(attention ? { attention: true } : {}) };
      },
    },
    [IMPORT_PARSE_KIND]: {
      isolation: 'inline',
      timeoutMs: IMPORT_PARSE_JOB_TIMEOUT_MS,
      maxAttempts: IMPORT_JOB_MAX_ATTEMPTS,
      run: async ({ job, signal }) => {
        const service = deps.importRuns?.();
        if (service === undefined) return { summary: 'Importing is not set up on this Hub.' };
        return service.runParse(job.payload, job.attempt, signal);
      },
    },
    [IMPORT_COMMIT_KIND]: {
      isolation: 'inline',
      timeoutMs: IMPORT_COMMIT_JOB_TIMEOUT_MS,
      maxAttempts: IMPORT_JOB_MAX_ATTEMPTS,
      run: async ({ job, signal }) => {
        const service = deps.importRuns?.();
        if (service === undefined) return { summary: 'Importing is not set up on this Hub.' };
        return service.runCommit(job.payload, job.attempt, signal);
      },
    },
    /** The throttled resolution of a TikTok import's short links, queued once per run after its commit (Milestone 916). The job paces itself (one request every 1.1 s), so its timeout is long. */
    [IMPORT_RESOLVE_LINKS_KIND]: {
      isolation: 'inline',
      timeoutMs: IMPORT_RESOLVE_JOB_TIMEOUT_MS,
      maxAttempts: IMPORT_RESOLVE_MAX_ATTEMPTS,
      run: async ({ job, signal }) => {
        const service = deps.importRuns?.();
        if (service?.runResolveLinks === undefined) return { summary: 'Resolving short links is not set up on this Hub.' };
        return service.runResolveLinks(job.payload, job.attempt, signal);
      },
    },
    /**
     * The OneNote and Teams importers' work through Microsoft Graph (Milestone 918): one BOUNDED slice of a run's listing or fetch (about four minutes of work, paced to the Graph limits), after which the
     * job queues the next slice itself (`graph/graph-import.ts`). The retries are for a slice that threw; backoff, a throttle wait and a pause are the run's own state, not job retries.
     */
    [IMPORT_GRAPH_FETCH_KIND]: {
      isolation: 'inline',
      timeoutMs: 12 * 60_000,
      maxAttempts: IMPORT_JOB_MAX_ATTEMPTS,
      run: async ({ job, signal }) => {
        const service = deps.importRuns?.();
        if (service?.runGraphFetch === undefined) return { summary: 'Importing through Microsoft Graph is not set up on this Hub.' };
        return service.runGraphFetch(job.payload, job.attempt, signal);
      },
    },
    /** The Hub fallback of handwriting recognition (Milestone 973): one container's strokes through the selected engine, written into the note as a Hub update. */
    [INK_RECOGNIZE_KIND]: {
      isolation: 'inline',
      timeoutMs: INK_RECOGNIZE_TIMEOUT_MS,
      maxAttempts: INK_RECOGNIZE_MAX_ATTEMPTS,
      run: async ({ job, signal }) => {
        const service = deps.inkRecognition?.();
        if (service === undefined) return { summary: 'Handwriting recognition is not set up on this Hub.' };
        return service.run(job.payload, job.attempt, signal);
      },
    },
    /** "Export annotated copy" (Milestone 980): one PDF's annotations written into a new file item; the PDF work is the worker pool's. */
    [PDF_EXPORT_KIND]: {
      isolation: 'inline',
      timeoutMs: PDF_EXPORT_TIMEOUT_MS,
      maxAttempts: PDF_EXPORT_MAX_ATTEMPTS,
      run: async ({ job, signal }) => {
        const service = deps.pdfExport?.();
        if (service === undefined) return { summary: 'Exporting annotated copies is not set up on this Hub.' };
        return service.run(job.payload, job.attempt, signal, job.id);
      },
    },
    ...recognitionHandlers(deps),
    ...aiHandlers(deps),
    [PROMOTE_SOURCE_META_KIND]: {
      isolation: 'inline',
      timeoutMs: PROMOTE_SOURCE_META_TIMEOUT_MS,
      maxAttempts: 3,
      run: async ({ job, signal }) => {
        const service = deps.structure?.();
        if (service === undefined) return { summary: 'Property promotion is not set up on this Hub.' };
        const typeId = payloadObject(job.payload)['typeId'];
        if (typeof typeId !== 'string' || typeId.length === 0 || typeId.length > 64) throw new PermanentJobError('The job payload field "typeId" must be a type id.');
        const result = runPromoteSourceMeta(service, typeId, signal);
        return { summary: result.promoted === 0 ? 'No source_meta key needed promotion.' : `Promoted ${result.promoted} source_meta value${result.promoted === 1 ? '' : 's'} into properties.`, data: { scanned: result.scanned, promoted: result.promoted } };
      },
    },
    [RECOMPUTE_FORMULAS_KIND]: {
      isolation: 'inline',
      timeoutMs: RECOMPUTE_FORMULAS_TIMEOUT_MS,
      maxAttempts: 3,
      run: async ({ signal }) => {
        const service = deps.computed?.();
        if (service === undefined) return { summary: 'Computed columns are not set up on this Hub.' };
        const result = await runRecomputeFormulas(service, signal, () => new Promise<void>((resolve) => { setImmediate(resolve); }));
        return { summary: `Recomputed computed columns in ${result.steps} step${result.steps === 1 ? '' : 's'}.`, data: { ...result } };
      },
    },
    'uploads.expire': {
      isolation: 'inline',
      timeoutMs: 5 * 60_000,
      hubJobId: 'uploads-expire',
      run: async () => {
        if (deps.uploads === undefined) return { summary: 'No uploads to expire.', data: { expired: 0, releasedRefs: 0, removedDirs: 0, pruned: 0 } };
        const result = await deps.uploads.expire();
        const summary = result.expired + result.releasedRefs + result.removedDirs === 0
          ? 'No expired uploads.'
          : `Expired ${result.expired} upload${result.expired === 1 ? '' : 's'}, released ${result.releasedRefs} blob reference${result.releasedRefs === 1 ? '' : 's'}, removed ${result.removedDirs} chunk folder${result.removedDirs === 1 ? '' : 's'}.`;
        return { summary, data: { ...result } };
      },
    },
  };
}

/** The four recognition kinds (Milestone 983): honest no-ops that fail with a typed error code until the engines (984, 985), the coverage (986) and the Samsung recovery (987) supply the work. */
function recognitionHandlers(deps: DefaultJobHandlerDeps): JobHandlers {
  const handler = (kind: RecognitionJobKind): JobHandlers[string] => ({
    isolation: 'inline',
    timeoutMs: RECOGNITION_JOB_TIMEOUTS_MS[kind],
    maxAttempts: RECOGNITION_JOB_MAX_ATTEMPTS,
    run: async ({ job, signal }) => {
      const framework = deps.recognition?.();
      if (framework === undefined) return { summary: 'Text recognition is not set up on this Hub.' };
      return framework.runJob(kind, job.payload, job.attempt, signal);
    },
  });
  return { [OCR_PAGE_KIND]: handler(OCR_PAGE_KIND), [OCR_IMAGE_KIND]: handler(OCR_IMAGE_KIND), [SAMSUNG_RECOVER_INK_KIND]: handler(SAMSUNG_RECOVER_INK_KIND), [RECOGNITION_BACKFILL_KIND]: handler(RECOGNITION_BACKFILL_KIND) };
}

/** The six AI kinds (Milestone 1027): one handler shape, the pipeline's `runJob` decides everything. */
function aiHandlers(deps: DefaultJobHandlerDeps): JobHandlers {
  return Object.fromEntries(AI_JOB_KINDS.map((kind) => [kind, {
    isolation: 'inline' as const,
    timeoutMs: AI_KIND_TIMEOUT_MS[kind],
    maxAttempts: AI_JOB_MAX_ATTEMPTS,
    run: async ({ job, signal }: { job: { payload: unknown; attempt: number }; signal: AbortSignal }) => {
      const pipeline = deps.ai?.();
      if (pipeline === undefined) return { summary: 'AI processing is not set up on this Hub.' };
      return pipeline.runJob(kind, job.payload, job.attempt, signal);
    },
  }]));
}
