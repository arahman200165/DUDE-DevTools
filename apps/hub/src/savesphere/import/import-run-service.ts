import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { NOTE_SOURCE_MAX_BYTES, buildDocFromBlocks, plainTextToIR } from '@dude-devtools/savesphere-doc/markdown-to-doc';
import { randomBlockId } from '@dude-devtools/savesphere-doc';
import type {
  SaveSphereImportRunPreview, SaveSphereImportReport, SaveSphereImportRun, SaveSphereImportRunFailure, SaveSphereImportSource,
} from '@dude-devtools/contracts/hub';
import type { BlobStore } from '../../blobs/blob-store.js';
import { addBlobRef, getBlobRow, removeBlobRef, removeOwnerBlobRefs } from '../../blobs/registry.js';
import { releaseCompletedUploads } from '../../uploads/release.js';
import type { EnqueueInput } from '../../queue/job-queue.js';
import { WorkerJobError } from '../../workers/worker-pool.js';
import type { WorkerRunner } from '../../workers/worker-pool.js';
import { SYSTEM_ACTOR, auditEvent, commit, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import type { AttachmentsService } from '../attachments-service.js';
import type { CollectionsService } from '../collections-service.js';
import type { DocStore } from '../docs/doc-store.js';
import type { ItemsService } from '../items-service.js';
import type { TagsService } from '../tags-service.js';
import { createImportCommit, runCollectionName } from './import-commit.js';
import { MAIL_IMPORT_KIND, heldMailThread } from './importers/mbox-eml/mail-held.js';
import type { ImportCommitDeps } from './import-commit.js';
import { IMPORT_PARSE_WORKER_KIND } from './import-parse-worker.js';
import type { ApkgParseOutcome } from '../srs/anki/apkg-worker.js';
import { createShortLinkResolver } from './import-short-links.js';
import type { ShortLinkDeps } from './import-short-links.js';
import { TIKTOK_IMPORT_KIND } from './importers/tiktok/tiktok-links.js';
import type { ImportParseOutcome, ImportParsePayload } from './import-parse-worker.js';
import { FINAL_STATES, getRun, toRunView, warningsOf } from './import-rows.js';
import type { RunRow, StagedRow } from './import-rows.js';
import { IMPORT_ARCHIVE_BLOB_OWNER, IMPORT_STAGED_BLOB_OWNER, ingestParseOutput } from './import-staging.js';
import { IMPORT_GRAPH_RAW_BLOB_OWNER, createGraphImportEngine } from './graph/graph-import.js';
import type { GraphImportEngine } from './graph/graph-import.js';
import type { GraphImportAccess } from '../mail/graph/graph-connector.js';
import type { ImporterRegistry } from './importer-registry.js';
import type { ImportLimits } from './importer-types.js';
import type { AnkiImportEngine } from '../srs/anki/anki-import.js';
import { SAVESPHERE_IMPORT_ANKI_REFUSALS } from '@dude-devtools/contracts/hub';
import type { SaveSphereImportAnkiRefusal } from '@dude-devtools/contracts/hub';
import { DEFAULT_ARCHIVE_LIMITS } from './import-archive.js';

/**
 * The import run service (32-SS3, Milestone 912, PD-197, PD-199, PD-204): the owner of the lifecycle of an import run. `stage` records a run for a finished upload and queues `import.parse`;
 * `runParse` (the queue's `import.parse` job) copies the archive into a private work directory, runs the importer in the memory-limited parse worker (`import-parse-worker.ts`), writes the staging
 * rows and leaves the run `previewed`; `preview` shows what a commit would do and returns the digest the commit must repeat; `startCommit` queues `import.commit`; `runCommit` (that job) hands over to
 * the commit engine (`import-commit.ts`) and finishes with the review collection's report and ONE inbox entry (reason `import-report`); `cancel` stops a run that is not finished; `sweep` is the
 * `savesphere-import-staging-sweep` timer job.
 *
 * Everything audited is ids and counts: a run id, a closed source kind, counts, a closed failure code. A title, a file name, a path, a URL or content never reaches an audit row, a log line or an
 * error message; an importer's warning is a closed code with identifiers the importer chose. A run's failure is a CLOSED code stored on the row.
 */
export type ImportRunErrorCode = 'not-found' | 'upload-not-complete' | 'invalid' | 'state' | 'stale-plan' | 'teams-not-supported' | 'teams-consent-needed';

export class ImportRunError extends Error {
  constructor(readonly code: ImportRunErrorCode, message: string) {
    super(message);
    this.name = 'ImportRunError';
  }
}

export interface ImportRunPrincipal { kind: 'owner'; id: string }

export const IMPORT_PARSE_KIND = 'import.parse';
export const IMPORT_COMMIT_KIND = 'import.commit';
export const IMPORT_GRAPH_FETCH_KIND = 'import.graph-fetch';
export const IMPORT_PARSE_TIMEOUT_MS = 30 * 60_000;
export const IMPORT_PARSE_JOB_TIMEOUT_MS = 35 * 60_000;
export const IMPORT_COMMIT_JOB_TIMEOUT_MS = 6 * 3600_000;
export const IMPORT_JOB_MAX_ATTEMPTS = 3;
export const IMPORT_PARSE_MEMORY_MB = 768;
export const IMPORT_COMMIT_BATCH_BYTES = 16 * 1024 * 1024;
/** A run that has not moved for this long is failed `interrupted` by the sweep (and its staging dropped). */
export const IMPORT_RUN_STALE_MS = 3 * 24 * 3600_000;
export const IMPORT_WORKDIR_MAX_AGE_MS = 24 * 3600_000;
/** A staged or committing run untouched for this long gets its job queued again by the sweep. */
const IMPORT_REQUEUE_AFTER_MS = 10 * 60_000;
const PREVIEW_SAMPLE = 20;
const REPORT_LIST_MAX = 100;

export const DEFAULT_IMPORT_LIMITS: ImportLimits = {
  archive: DEFAULT_ARCHIVE_LIMITS,
  maxItems: 100_000,
  maxItemBytes: 16 * 1024 * 1024,
  maxAttachmentBytes: 1024 * 1024 * 1024,
  maxStagedBytes: 8 * 1024 * 1024 * 1024,
};

export interface ImportRunServiceDeps {
  items: Pick<ItemsService, 'createCaptured' | 'get' | 'update' | 'touchContent'>;
  collections: Pick<CollectionsService, 'create'>;
  tags: Pick<TagsService, 'addToItem'>;
  attachments: Pick<AttachmentsService, 'addStoredBlob'>;
  docs: Pick<DocStore, 'importUpdates' | 'applyUpdate' | 'getState' | 'materializer' | 'flushEvents' | 'evict' | 'limits'>;
  blobs: Pick<BlobStore, 'put' | 'open'>;
  /** Deletes the unreferenced blobs among these now: the uploaded archive of a finished run is a plain copy of what it brought. */
  sweepBlobs?: (hashes: readonly string[]) => Promise<unknown>;
  registry: ImporterRegistry;
  /** The worker pool the parse runs in (specs: a runner that calls `runImportParse` in process). */
  workers: WorkerRunner;
  /** A directory the service may create private per-run directories in (`storage/workers/import`). */
  workDir: string;
  /** The durable queue's `enqueue`; without it a run waits for `recover` (the Hub's start-up sweep). */
  enqueue?: (input: EnqueueInput) => { id: string; created: boolean };
  limits?: Partial<ImportLimits>;
  parseTimeoutMs?: number;
  parseMemoryMb?: number;
  batchMax?: number;
  batchBytes?: number;
  makeBlockId?: () => string;
  /** The worker kind to run (specs substitute a misbehaving one). */
  workerKind?: string;
  hooks?: ImportCommitDeps['hooks'];
  /** Replaces the default adoption of items the library already holds (Milestone 915: mail threads the mail pipeline captured). */
  adopt?: ImportCommitDeps['adopt'];
  /** Short-link resolution after a TikTok import (Milestone 916, `import-short-links.ts`). Without it nothing is queued after the commit and the `import.resolve-links` job does nothing. */
  shortLinks?: ShortLinkDeps;
  /**
   * OneNote and the Teams self-chat through Microsoft Graph (Milestone 918, `graph/graph-import.ts`): the M908 connector's import access. Without it the Graph sources are not offered and `createGraph` refuses.
   * `tuning` is for specs (a fake clock, a short slice, a restart after N requests).
   */
  /**
   * The Anki package importer's engine (Milestone 1019, `srs/anki/anki-import.ts`): a run of an importer whose plugin says `engine: 'anki'` is staged, previewed and committed by it (its own worker kind, cards, decks, media
   * and review log) instead of the note pipeline. Without it the Anki source is not offered.
   */
  anki?: AnkiImportEngine;
  graph?: { access: GraphImportAccess; tuning?: Pick<NonNullable<Parameters<typeof createGraphImportEngine>[0]>, 'sleep' | 'random' | 'sliceBudgetMs' | 'maxInlineWaitMs' | 'maxRequestsPerSlice'> };
}

export interface ImportRunService {
  sources(): SaveSphereImportSource[];
  stage(request: { uploadId: string; sourceKind: string; fileName?: string }, principal: ImportRunPrincipal): SaveSphereImportRun;
  /** Starts a run from a linked Microsoft connection (OneNote, Teams self-chat; Milestone 918). It lists first, then waits for `fetchGraph`. */
  createGraph(request: { connectionId: string; sourceKind: string; includeInk?: boolean }, principal: ImportRunPrincipal): SaveSphereImportRun;
  /** Starts or resumes the fetch of a listed, paused or backing-off Graph run; `finishNow` goes on with what was fetched. */
  fetchGraph(id: string, request: { digest: string; finishNow?: boolean }, principal: ImportRunPrincipal): SaveSphereImportRun;
  list(): SaveSphereImportRun[];
  get(id: string): SaveSphereImportRun | undefined;
  preview(id: string): SaveSphereImportRunPreview;
  /** Starts the commit of a `previewed` run. `digest` must be the preview's. */
  startCommit(id: string, digest: string, principal: ImportRunPrincipal): SaveSphereImportRun;
  cancel(id: string, principal: ImportRunPrincipal): SaveSphereImportRun;
  report(id: string): SaveSphereImportReport;
  /** The `import.parse` job. */
  runParse(payload: unknown, attempt: number, signal?: AbortSignal): Promise<{ summary: string; data?: Record<string, unknown> }>;
  /** The `import.commit` job. */
  runCommit(payload: unknown, attempt: number, signal?: AbortSignal): Promise<{ summary: string; data?: Record<string, unknown> }>;
  /** The `import.graph-fetch` job (Milestone 918): one bounded slice of a Graph run's listing or fetch. */
  runGraphFetch(payload: unknown, attempt: number, signal?: AbortSignal): Promise<{ summary: string; data?: Record<string, unknown> }>;
  /** The `import.resolve-links` job (Milestone 916): the throttled resolution of a TikTok run's short links. */
  runResolveLinks(payload: unknown, attempt: number, signal?: AbortSignal): Promise<{ summary: string; data?: Record<string, unknown> }>;
  /** The staging sweep: drops what finished runs left behind, fails runs that stopped moving, removes stale work directories. */
  sweep(): Promise<{ failed: number; dropped: number; removedDirs: number }>;
  /** Re-queues the parse or commit job of every run that was in flight when the Hub stopped (a restored Hub's runs that lost their staging fail `staging-lost`). */
  recover(): number;
}

const uploadRow = (ctx: SaveSphereContext, uploadId: string): { state: string; blob_sha256: string | null; declared_size: number; name: string | null; principal_kind: string; principal_id: string } | undefined =>
  ctx.db.prepare('SELECT state, blob_sha256, declared_size, name, principal_kind, principal_id FROM uploads WHERE id = ?').get(uploadId) as
    { state: string; blob_sha256: string | null; declared_size: number; name: string | null; principal_kind: string; principal_id: string } | undefined;

/** The page counts of a PDF item (`source_meta.pdf`, written by the Samsung Notes importer) as the preview's optional `pages`; nothing for any other item. */
function pagesOf(sourceMetaJson: string | null): { pages?: { total: number; withoutText: number } } {
  if (sourceMetaJson === null) return {};
  try {
    const pdf = (JSON.parse(sourceMetaJson) as { pdf?: { pages?: unknown; pagesWithoutText?: unknown } }).pdf;
    if (typeof pdf?.pages === 'number' && Number.isInteger(pdf.pages) && pdf.pages >= 0 && typeof pdf.pagesWithoutText === 'number' && Number.isInteger(pdf.pagesWithoutText) && pdf.pagesWithoutText >= 0) {
      return { pages: { total: pdf.pages, withoutText: pdf.pagesWithoutText } };
    }
  } catch { /* not JSON: no pages */ }
  return {};
}

const cleanFileName = (raw: string | null | undefined): string | null => {
  if (raw === undefined || raw === null) return null;
  const base = (raw.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, '').split(/[\\/]/).pop() ?? '').trim().slice(0, 255).trim();
  return base === '' || base === '.' || base === '..' ? null : base;
};

export function createImportRunService(ctx: SaveSphereContext, deps: ImportRunServiceDeps): ImportRunService {
  const { db } = ctx;
  const limits: ImportLimits = { ...DEFAULT_IMPORT_LIMITS, ...deps.limits, archive: { ...DEFAULT_IMPORT_LIMITS.archive, ...deps.limits?.archive } };
  const workerKind = deps.workerKind ?? IMPORT_PARSE_WORKER_KIND;
  const committer = createImportCommit({
    ctx, items: deps.items, collections: deps.collections, tags: deps.tags, attachments: deps.attachments, docs: deps.docs, blobs: deps.blobs,
    batchMax: deps.batchMax ?? 500, batchBytes: deps.batchBytes ?? IMPORT_COMMIT_BATCH_BYTES,
    ...(deps.makeBlockId === undefined ? {} : { makeBlockId: deps.makeBlockId }), ...(deps.hooks === undefined ? {} : { hooks: deps.hooks }),
    adopt: deps.adopt ?? ((kind, sourceMeta) => (kind === MAIL_IMPORT_KIND ? heldMailThread(db, sourceMeta) : undefined)),
  });
  const shortLinks = deps.shortLinks === undefined ? undefined : createShortLinkResolver(ctx, deps.shortLinks);
  let counter = 0;
  const graphEngine: GraphImportEngine | undefined = deps.graph === undefined ? undefined : createGraphImportEngine({
    ctx, access: deps.graph.access, blobs: deps.blobs, workDir: deps.workDir, maxAttempts: IMPORT_JOB_MAX_ATTEMPTS, jobKind: IMPORT_GRAPH_FETCH_KIND, ...deps.graph.tuning,
    enqueue: (input) => { deps.enqueue?.(input); },
    fail: (runId, code) => { failRun(runId, code, 'fetch'); },
    enqueueParse: (runId) => { enqueue(IMPORT_PARSE_KIND, runId); },
  });
  /** The run as the wire shows it, with the Graph status of an OneNote or Teams run. */
  const view = (row: RunRow): SaveSphereImportRun => {
    const base = toRunView(row);
    const graph = graphEngine?.status(row.id);
    const withGraph = graph === undefined ? base : { ...base, graph };
    return row.error === 'anki-refused' ? { ...withGraph, refusal: refusalOf(row) } : withGraph;
  };
  const graphPhase = (id: string): string | undefined => graphEngine?.store.getRun(id)?.phase;
  const graphMoving = (id: string): boolean => { const phase = graphPhase(id); return phase === 'listing' || phase === 'fetching'; };

  /** The closed reason an Anki package was refused, kept as the one warning code of the failed run. */
  const refusalOf = (row: RunRow): SaveSphereImportAnkiRefusal => {
    const code = warningsOf(row)[0]?.code;
    return (SAVESPHERE_IMPORT_ANKI_REFUSALS as readonly string[]).includes(code ?? '') ? (code as SaveSphereImportAnkiRefusal) : 'malformed-zip';
  };
  const ownerActor = (principal: ImportRunPrincipal): SaveSphereActor => ({ kind: 'owner', id: principal.id });
  const requireRun = (id: string): RunRow => {
    const row = getRun(db, id);
    if (row === undefined) throw new ImportRunError('not-found', 'No import has that id.');
    return row;
  };
  const labelOf = (kind: string): string => deps.registry.get(kind)?.label ?? kind;
  const touch = (id: string, sql: string, ...params: Array<string | number | null>): void => {
    db.prepare(`UPDATE import_runs SET ${sql}, updated_at = ? WHERE id = ?`).run(...params, iso(ctx.now()), id);
  };

  function audit(event: 'savesphere.import-staged' | 'savesphere.import-committed' | 'savesphere.import-cancelled' | 'savesphere.import-refused', actor: SaveSphereActor, detail: Record<string, string | number | boolean>): void {
    auditEvent(ctx, { event, ...(event === 'savesphere.import-refused' ? { outcome: 'denied' as const } : {}), actor, at: ctx.now(), dedupeKey: `${event}:${ctx.newId()}`, detail });
  }

  /** Ends a run as failed: a closed code, the staging dropped, the archive reference released, one `import-refused` audit row. */
  function failRun(id: string, code: SaveSphereImportRunFailure, stage: 'stage' | 'parse' | 'commit' | 'fetch', refusal?: SaveSphereImportAnkiRefusal): void {
    commit(ctx, () => {
      const row = getRun(db, id);
      if (row === undefined || FINAL_STATES.has(row.state)) return;
      dropStaging(id);
      graphEngine?.drop(id);
      releaseArchive(row);
      if (refusal === undefined) touch(id, "state = 'failed', error = ?, finished_at = ?", code, iso(ctx.now()));
      else touch(id, "state = 'failed', error = ?, finished_at = ?, warnings_json = ?", code, iso(ctx.now()), JSON.stringify([{ code: refusal, count: 1, sourceIds: [] }]));
      audit('savesphere.import-refused', SYSTEM_ACTOR, { runId: id, sourceKind: row.source_kind, reason: code, stage, ...(refusal === undefined ? {} : { refusal }) });
    });
  }

  function dropStaging(id: string): void {
    db.prepare('DELETE FROM import_staged_items WHERE run_id = ?').run(id);
    removeOwnerBlobRefs(db, IMPORT_STAGED_BLOB_OWNER, id, ctx.now());
  }

  function releaseArchive(row: RunRow): void {
    if (row.archive_sha256 !== null) removeBlobRef(db, { sha256: row.archive_sha256, ownerKind: IMPORT_ARCHIVE_BLOB_OWNER, ownerId: row.id, now: ctx.now() });
  }

  /** Best effort: a sweep that cannot run now is repeated by the hourly staging sweep. */
  async function sweepArchives(hashes: readonly string[]): Promise<void> {
    try { await deps.sweepBlobs?.(hashes); } catch { /* the hourly sweep tries again */ }
  }

  function enqueue(kind: string, id: string): void {
    try { deps.enqueue?.({ kind, payload: { runId: id }, idempotencyKey: `${kind}:${id}`, maxAttempts: IMPORT_JOB_MAX_ATTEMPTS }); } catch { /* recover() queues it again */ }
  }

  const runIdOf = (payload: unknown): string => {
    const id = typeof payload === 'object' && payload !== null ? (payload as { runId?: unknown }).runId : undefined;
    if (typeof id !== 'string' || id.length === 0 || id.length > 64) throw new Error('The import job has no run id.');
    return id;
  };

  // ---- stage ----------------------------------------------------------------------------------------------------------------------------------------------
  function stage(request: { uploadId: string; sourceKind: string; fileName?: string }, principal: ImportRunPrincipal): SaveSphereImportRun {
    const plugin = deps.registry.get(request.sourceKind);
    if (plugin === undefined || plugin.uploadable === false) throw new ImportRunError('invalid', 'That import source is not available.');
    const upload = uploadRow(ctx, request.uploadId);
    // Another principal's upload is indistinguishable from none.
    if (upload === undefined || upload.principal_kind !== principal.kind || upload.principal_id !== principal.id) throw new ImportRunError('not-found', 'That upload does not exist.');
    if (upload.state !== 'complete' || upload.blob_sha256 === null) throw new ImportRunError('upload-not-complete', 'That upload has not finished.');
    const blob = getBlobRow(db, upload.blob_sha256);
    if (blob === undefined || blob.state !== 'ok') throw new ImportRunError('not-found', 'That upload is no longer on this Hub.');
    const sha = upload.blob_sha256;
    const id = commit(ctx, () => {
      const runId = ctx.newId();
      const stamp = iso(ctx.now());
      db.prepare(
        "INSERT INTO import_runs(id, source_kind, state, file_name, archive_sha256, archive_size, created_at, updated_at) VALUES(?, ?, 'staged', ?, ?, ?, ?, ?)",
      ).run(runId, request.sourceKind, cleanFileName(request.fileName) ?? cleanFileName(upload.name), sha, Number(upload.declared_size), stamp, stamp);
      addBlobRef(db, { sha256: sha, ownerKind: IMPORT_ARCHIVE_BLOB_OWNER, ownerId: runId, now: ctx.now() });
      audit('savesphere.import-staged', ownerActor(principal), { runId, sourceKind: request.sourceKind, bytes: Number(upload.declared_size) });
      return runId;
    });
    enqueue(IMPORT_PARSE_KIND, id);
    return view(requireRun(id));
  }

  // ---- Microsoft Graph sources (Milestone 918) -----------------------------------------------------------------------------------------------------------------
  function createGraph(request: { connectionId: string; sourceKind: string; includeInk?: boolean }, principal: ImportRunPrincipal): SaveSphereImportRun {
    if (graphEngine === undefined) throw new ImportRunError('invalid', 'Microsoft imports are not set up on this Hub.');
    const plugin = deps.registry.get(request.sourceKind);
    if (plugin === undefined || (request.sourceKind !== 'onenote' && request.sourceKind !== 'teams')) throw new ImportRunError('invalid', 'That import source is not available.');
    const connection = graphEngine.describe(request.connectionId);
    if (connection === undefined) throw new ImportRunError('not-found', 'That Microsoft connection does not exist.');
    if (request.sourceKind === 'teams') {
      if (connection.accountKind !== 'work') throw new ImportRunError('teams-not-supported', 'Teams chats are read only from a work or school account.');
      if (!connection.teamsAvailable) throw new ImportRunError('teams-consent-needed', 'This account was linked without the Teams permission.');
    }
    const kind = request.sourceKind;
    const id = commit(ctx, () => {
      const runId = ctx.newId();
      const stamp = iso(ctx.now());
      db.prepare("INSERT INTO import_runs(id, source_kind, state, file_name, archive_sha256, archive_size, created_at, updated_at) VALUES(?, ?, 'staged', NULL, NULL, 0, ?, ?)").run(runId, kind, stamp, stamp);
      graphEngine.insert({ runId, connectionId: request.connectionId, accountKind: connection.accountKind === 'work' ? 'work' : 'personal', kind, includeInk: kind === 'onenote' && request.includeInk === true, phase: 'listing' });
      audit('savesphere.import-staged', ownerActor(principal), { runId, sourceKind: kind, bytes: 0, stage: 'graph' });
      return runId;
    });
    graphEngine.kick(id);
    return view(requireRun(id));
  }

  function fetchGraph(id: string, request: { digest: string; finishNow?: boolean }, principal: ImportRunPrincipal): SaveSphereImportRun {
    const row = requireRun(id);
    const graph = graphEngine?.store.getRun(id);
    if (graphEngine === undefined || graph === undefined) throw new ImportRunError('invalid', 'That import is not a Microsoft import.');
    if (FINAL_STATES.has(row.state)) throw new ImportRunError('state', 'That import has already finished.');
    if (graph.phase === 'listed') {
      if (row.state !== 'previewed' || row.preview_digest === null || row.preview_digest !== request.digest) throw new ImportRunError('stale-plan', 'The listing changed since the preview.');
    } else if (graph.phase !== 'fetching') {
      throw new ImportRunError('state', 'That import is not ready to fetch.');
    }
    commit(ctx, () => {
      if (request.finishNow === true) graphEngine.finishNow(id);
      audit('savesphere.import-staged', ownerActor(principal), { runId: id, sourceKind: row.source_kind, bytes: 0, stage: 'fetch', finishNow: request.finishNow === true });
    });
    const waiting = graph.phase === 'listed' || graph.paused !== null || graph.nextAttemptAt > 0 || request.finishNow === true;
    if (waiting) graphEngine.start(id);
    return view(requireRun(id));
  }

  async function runGraphFetch(payload: unknown, attempt: number, signal?: AbortSignal): Promise<{ summary: string; data?: Record<string, unknown> }> {
    if (graphEngine === undefined) return { summary: 'Microsoft imports are not set up on this Hub.' };
    return graphEngine.runJob(payload, attempt, {
      listed: (runId, digest) => {
        commit(ctx, () => { touch(runId, "state = 'previewed', preview_digest = ?, staged_items = 0", digest); });
      },
    }, signal);
  }

  // ---- parse ----------------------------------------------------------------------------------------------------------------------------------------------
  async function copyArchive(row: RunRow, target: string, signal: AbortSignal | undefined): Promise<void> {
    if (row.archive_sha256 === null) throw new ImportRunError('state', 'The run has no archive.');
    const source = await deps.blobs.open(row.archive_sha256);
    const sink = createWriteStream(target, { flags: 'w' });
    if (signal === undefined) await pipeline(source, sink);
    else await pipeline(source, sink, { signal });
  }

  async function runParse(payload: unknown, attempt: number, signal?: AbortSignal): Promise<{ summary: string; data?: Record<string, unknown> }> {
    const id = runIdOf(payload);
    const row = getRun(db, id);
    if (row === undefined) return { summary: 'That import no longer exists.' };
    if (row.state !== 'staged' && row.state !== 'parsing') return { summary: 'That import is not waiting to be read.' };
    // A Microsoft run still listing or fetching has no archive yet: its own job hands it over.
    if (graphMoving(id)) return { summary: 'That import is still being fetched.' };
    const plugin = deps.registry.get(row.source_kind);
    if (plugin === undefined) { failRun(id, 'source-unsupported', 'parse'); return { summary: 'The import source is no longer available.' }; }
    const anki = plugin.engine === 'anki' ? deps.anki : undefined;
    if (plugin.engine === 'anki' && anki === undefined) { failRun(id, 'source-unsupported', 'parse'); return { summary: 'The import source is no longer available.' }; }
    if (row.archive_sha256 === null || getBlobRow(db, row.archive_sha256)?.state !== 'ok') { failRun(id, 'archive-missing', 'parse'); return { summary: 'The uploaded file is gone.' }; }
    touch(id, "state = 'parsing'");
    // A retry starts from nothing: a half-written staging of an earlier attempt is dropped.
    commit(ctx, () => dropStaging(id));

    await mkdir(deps.workDir, { recursive: true });
    counter += 1;
    const dir = await mkdtemp(path.join(deps.workDir, 'i-'));
    try {
      const inputPath = path.join(dir, 'archive.bin');
      const outputDir = path.join(dir, 'out');
      await mkdir(outputDir);
      try {
        await copyArchive(row, inputPath, signal);
      } catch (error) {
        if (signal?.aborted === true) throw error;
        failRun(id, 'archive-unreadable', 'parse');
        return { summary: 'The uploaded file could not be read.' };
      }
      const request: ImportParsePayload = { kind: row.source_kind, inputPath, outputDir, fileName: row.file_name, limits };
      let outcome: ImportParseOutcome | undefined;
      let ankiOutcome: ApkgParseOutcome | undefined;
      try {
        if (anki !== undefined) {
          ankiOutcome = await anki.runWorker({ jobId: `anki-${process.pid}-${counter}`, attempt, inputPath, outputDir, ...(signal === undefined ? {} : { signal }) });
        } else {
          const result = await deps.workers.run(
            { jobId: `import-${process.pid}-${counter}`, kind: workerKind, attempt, timeoutMs: deps.parseTimeoutMs ?? IMPORT_PARSE_TIMEOUT_MS, memoryLimitMb: deps.parseMemoryMb ?? IMPORT_PARSE_MEMORY_MB, payload: request },
            signal === undefined ? {} : { signal },
          );
          outcome = result.data as unknown as ImportParseOutcome | undefined;
        }
      } catch (error) {
        if (error instanceof WorkerJobError && error.code === 'timeout') { failRun(id, 'parse-timeout', 'parse'); return { summary: 'The archive took too long to read.' }; }
        if (error instanceof WorkerJobError && error.code === 'oom') { failRun(id, 'parse-out-of-memory', 'parse'); return { summary: 'The archive needed too much memory to read.' }; }
        if (signal?.aborted === true || attempt < IMPORT_JOB_MAX_ATTEMPTS) throw error;
        failRun(id, 'parse-failed', 'parse');
        return { summary: 'The archive could not be read.' };
      }
      if (anki !== undefined) {
        if (ankiOutcome?.outcome === 'refused') { failRun(id, 'anki-refused', 'parse', ankiOutcome.reason); return { summary: 'The package was refused.', data: { reason: 'anki-refused', refusal: ankiOutcome.reason } }; }
        if (ankiOutcome?.outcome !== 'ok') { failRun(id, 'parse-failed', 'parse'); return { summary: 'The package could not be read.' }; }
      } else if (outcome === undefined || (outcome.outcome !== 'ok' && outcome.outcome !== 'refused')) { failRun(id, 'parse-failed', 'parse'); return { summary: 'The archive could not be read.' }; }
      else if (outcome.outcome === 'refused') {
        const code: SaveSphereImportRunFailure = outcome.reason === 'archive-refused' || outcome.reason === 'too-many-items' || outcome.reason === 'staging-too-large' || outcome.reason === 'source-unsupported' ? outcome.reason : 'parse-failed';
        failRun(id, code, 'parse');
        return { summary: 'The archive was refused.', data: { reason: code, ...(outcome.detail === undefined ? {} : { detail: outcome.detail }) } };
      }

      const cancelled = (): void => { if (getRun(db, id)?.state !== 'parsing') throw new ImportRunError('state', 'The import was cancelled.'); };
      let staged;
      try {
        staged = anki !== undefined && ankiOutcome?.outcome === 'ok'
          ? await anki.stage({ runId: id, outputDir, outcome: ankiOutcome, checkpoint: cancelled })
          : await ingestParseOutput({ db, blobs: deps.blobs, runId: id, outputDir, now: ctx.now, checkpoint: cancelled });
      } catch (error) {
        if (error instanceof ImportRunError) { commit(ctx, () => dropStaging(id)); return { summary: 'The import was cancelled.' }; }
        if (signal?.aborted === true || attempt < IMPORT_JOB_MAX_ATTEMPTS) throw error;
        failRun(id, 'parse-failed', 'parse');
        return { summary: 'The archive could not be read.' };
      }
      const accepted = commit(ctx, () => {
        const fresh = getRun(db, id);
        if (fresh === undefined || fresh.state !== 'parsing') { dropStaging(id); return false; }
        touch(id, "state = 'previewed', staged_items = ?, staged_attachments = ?, staged_bytes = ?, warnings_json = ?, preview_digest = ?", staged.items, staged.attachments, staged.bytes, JSON.stringify(staged.warnings), staged.digest);
        return true;
      });
      return accepted ? { summary: `Read ${staged.items} item${staged.items === 1 ? '' : 's'} for review.`, data: { items: staged.items, attachments: staged.attachments } } : { summary: 'The import was cancelled.' };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  // ---- preview and commit -----------------------------------------------------------------------------------------------------------------------------------
  function preview(id: string): SaveSphereImportRunPreview {
    const row = requireRun(id);
    if (row.state !== 'previewed' || row.preview_digest === null) throw new ImportRunError('state', 'That import is not ready to preview.');
    const ankiEngine = deps.registry.get(row.source_kind)?.engine === 'anki' ? deps.anki : undefined;
    if (ankiEngine !== undefined) {
      const shown = ankiEngine.preview(row);
      return { run: view(row), sample: [], plan: shown.plan, types: { notes: row.staged_items, bookmarks: 0, files: 0 }, digest: row.preview_digest, anki: shown.anki };
    }
    const counts = db.prepare(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN src.item_id IS NULL THEN 1 ELSE 0 END), 0) AS fresh,
              COALESCE(SUM(CASE WHEN src.item_id IS NOT NULL AND src.content_hash = st.content_hash THEN 1 ELSE 0 END), 0) AS unchanged,
              COALESCE(SUM(CASE WHEN st.item_type = 'note' THEN 1 ELSE 0 END), 0) AS notes,
              COALESCE(SUM(CASE WHEN st.item_type = 'bookmark' THEN 1 ELSE 0 END), 0) AS bookmarks,
              COALESCE(SUM(CASE WHEN st.item_type = 'file' THEN 1 ELSE 0 END), 0) AS files
       FROM import_staged_items st LEFT JOIN import_sources src ON src.source_kind = ? AND src.source_id = st.source_id WHERE st.run_id = ?`,
    ).get(row.source_kind, id) as { total: number; fresh: number; unchanged: number; notes: number; bookmarks: number; files: number };
    const sample = (db.prepare('SELECT ordinal, source_id, item_type, title, tags_json, collection_path_json, body_bytes, attachments_json, source_meta_json FROM import_staged_items WHERE run_id = ? ORDER BY ordinal LIMIT ?').all(id, PREVIEW_SAMPLE) as unknown as
      Array<Pick<StagedRow, 'ordinal' | 'source_id' | 'item_type' | 'title' | 'tags_json' | 'collection_path_json' | 'body_bytes' | 'attachments_json' | 'source_meta_json'>>).map((s) => ({
      ordinal: s.ordinal, sourceId: s.source_id, type: s.item_type, title: s.title.slice(0, 300), tags: (JSON.parse(s.tags_json) as string[]).slice(0, 20), collectionPath: (JSON.parse(s.collection_path_json) as string[]).slice(0, 20),
      bodyBytes: Number(s.body_bytes), attachments: (JSON.parse(s.attachments_json) as unknown[]).length, tooLarge: s.item_type !== 'file' && Number(s.body_bytes) > NOTE_SOURCE_MAX_BYTES,
      ...pagesOf(s.source_meta_json),
    }));
    return {
      run: view(row), sample,
      plan: { create: counts.fresh, newVersion: counts.total - counts.fresh - counts.unchanged, unchanged: counts.unchanged },
      types: { notes: counts.notes, bookmarks: counts.bookmarks, files: counts.files },
      digest: row.preview_digest,
    };
  }

  function startCommit(id: string, digest: string, principal: ImportRunPrincipal): SaveSphereImportRun {
    void principal;
    const row = requireRun(id);
    if (row.state !== 'previewed') throw new ImportRunError('state', 'That import is not ready to commit.');
    // The listing preview of a Microsoft run is not a plan: only the parsed snapshot can be committed.
    const phase = graphPhase(id);
    if (phase !== undefined && phase !== 'fetched') throw new ImportRunError('state', 'That import has not been fetched yet.');
    if (row.preview_digest === null || row.preview_digest !== digest) throw new ImportRunError('stale-plan', 'The staged content changed since the preview.');
    // A restored Hub keeps the run but not its staging.
    const present = db.prepare('SELECT COUNT(*) AS n FROM import_staged_items WHERE run_id = ?').get(id) as { n: number };
    if (Number(present.n) < row.staged_items) { failRun(id, 'staging-lost', 'commit'); throw new ImportRunError('state', 'The staged items of that import are gone.'); }
    commit(ctx, () => touch(id, "state = 'committing', commit_cursor = -1"));
    enqueue(IMPORT_COMMIT_KIND, id);
    return view(requireRun(id));
  }

  /** The text of the report note. Plain paragraphs: titles and names from the archive are only ever text. */
  function reportText(row: RunRow, label: string, report: SaveSphereImportReport): string {
    const parts: string[] = [];
    parts.push(`Imported from ${label} on ${iso(ctx.now()).slice(0, 10)}. The items are in the collection "${runCollectionName(label, Date.parse(row.created_at))}".`);
    const c = report.counts;
    parts.push(`Created ${c.created}. New versions ${c.versioned}. Unchanged ${c.unchanged}. Skipped ${c.skipped}. Failed ${c.failed}. Stored as files because they are too large for a note ${c.tooLarge}.`);
    if (report.anki !== undefined) parts.push(`Decks ${report.anki.decks}. Cards created ${report.anki.cardsCreated}, already there ${report.anki.cardsExisting}. Media files attached ${report.anki.mediaAttached}. Reviews added ${report.anki.reviewsAppended}, already there ${report.anki.reviewsDuplicate}. Cards scheduled from their history ${report.anki.cardsReplayed}.`);
    if (report.warnings.length > 0) parts.push(`Warnings: ${report.warnings.map((w) => `${w.code} (${w.count})`).join(', ')}.`);
    if (report.tooLarge.length > 0) parts.push(`Too large for a note, stored as files:\n${report.tooLarge.map((t) => `${t.title.length > 0 ? t.title : t.sourceId} (${t.reason})`).join('\n')}`);
    if (report.failed.length > 0) parts.push(`Not imported:\n${report.failed.map((f) => `${f.sourceId} (${f.reason})`).join('\n')}`);
    return parts.join('\n\n');
  }

  function buildReport(row: RunRow): SaveSphereImportReport {
    const ankiBlock = deps.registry.get(row.source_kind)?.engine === 'anki' ? deps.anki?.reportBlock(row) : undefined;
    const tooLarge = (db.prepare("SELECT source_id, title, body_bytes, detail FROM import_staged_items WHERE run_id = ? AND detail IN ('source-too-large', 'state-too-large') ORDER BY ordinal LIMIT ?").all(row.id, REPORT_LIST_MAX) as unknown as
      Array<{ source_id: string; title: string; body_bytes: number; detail: 'source-too-large' | 'state-too-large' }>).map((t) => ({ sourceId: t.source_id, title: t.title.slice(0, 300), bytes: Number(t.body_bytes), reason: t.detail }));
    const failed = (db.prepare("SELECT source_id, detail FROM import_staged_items WHERE run_id = ? AND state = 'failed' ORDER BY ordinal LIMIT ?").all(row.id, REPORT_LIST_MAX) as unknown as Array<{ source_id: string; detail: string | null }>)
      .map((f) => ({ sourceId: f.source_id, reason: f.detail ?? 'item-failed' }));
    return {
      runId: row.id, sourceKind: row.source_kind, state: row.state, createdAt: row.created_at, finishedAt: row.finished_at, collectionId: row.collection_id, reportItemId: row.report_item_id,
      counts: { staged: row.staged_items, created: row.created_items, versioned: row.versioned_items, unchanged: row.unchanged_items, skipped: row.skipped_items, failed: row.failed_items, tooLarge: row.too_large_items, attachments: row.staged_attachments },
      warnings: warningsOf(row), tooLarge, failed,
      ...(ankiBlock === undefined ? {} : { anki: ankiBlock }),
    };
  }

  /** The end of a commit: the report, its inbox entry, the staging dropped, the run `committed`, one audit row. */
  function finishCommit(id: string): void {
    commit(ctx, () => {
      const row = getRun(db, id);
      if (row === undefined || row.state !== 'committing') return;
      const at = ctx.now();
      const finishedRow: RunRow = { ...row, state: 'committed', finished_at: iso(at) };
      const report = buildReport(finishedRow);
      const label = labelOf(row.source_kind);
      let reportItemId: string | null = null;
      try {
        db.exec('SAVEPOINT import_report');
        const note = deps.items.createCaptured({ type: 'note', title: `Import report: ${label} ${iso(at).slice(0, 10)}`, inboxReason: 'import-report', sourceMeta: { import: { kind: row.source_kind, runId: id, report: true } } }, SYSTEM_ACTOR);
        const blocks = plainTextToIR(reportText(row, label, report));
        const built = buildDocFromBlocks(blocks, { makeId: deps.makeBlockId ?? randomBlockId });
        built.doc.destroy();
        deps.docs.importUpdates(note.id, built.updates, at);
        deps.docs.materializer.run(note.id);
        db.exec('RELEASE import_report');
        reportItemId = note.id;
      } catch {
        db.exec('ROLLBACK TO import_report');
        db.exec('RELEASE import_report');
      }
      graphEngine?.recordVersions(id, row.source_kind);
      dropStaging(id);
      graphEngine?.drop(id);
      // The run succeeded: its archive and the upload it came from are released.
      releaseArchive(row);
      if (row.archive_sha256 !== null) releaseCompletedUploads(db, { sha256: row.archive_sha256 }, at);
      const finalReport: SaveSphereImportReport = { ...report, reportItemId };
      touch(id, "state = 'committed', finished_at = ?, report_item_id = ?, report_json = ?", iso(at), reportItemId, JSON.stringify(finalReport));
      audit('savesphere.import-committed', SYSTEM_ACTOR, {
        runId: id, sourceKind: row.source_kind, created: row.created_items, versioned: row.versioned_items, unchanged: row.unchanged_items, skipped: row.skipped_items, failed: row.failed_items, tooLarge: row.too_large_items,
      });
    });
    deps.docs.flushEvents();
  }

  async function runCommit(payload: unknown, attempt: number, signal?: AbortSignal): Promise<{ summary: string; data?: Record<string, unknown> }> {
    const id = runIdOf(payload);
    const row = getRun(db, id);
    if (row === undefined) return { summary: 'That import no longer exists.' };
    if (row.state !== 'committing') return { summary: 'That import is not committing.' };
    try {
      const ankiEngine = deps.registry.get(row.source_kind)?.engine === 'anki' ? deps.anki : undefined;
      const result = ankiEngine === undefined ? await committer.run(id, labelOf(row.source_kind), signal) : await ankiEngine.commit(id, labelOf(row.source_kind), signal);
      if (result === 'stopped') return { summary: 'The import stopped.' };
      finishCommit(id);
      if (row.archive_sha256 !== null) await sweepArchives([row.archive_sha256]);
      const done = getRun(db, id)!;
      deps.docs.flushEvents();
      // A TikTok run's short links are resolved by their own throttled job, after the commit (never at parse or preview time).
      if (done.source_kind === TIKTOK_IMPORT_KIND && done.state === 'committed') shortLinks?.enqueue(id);
      return { summary: `Imported ${done.created_items} new, ${done.versioned_items} updated, ${done.unchanged_items} unchanged.`, data: { created: done.created_items, versioned: done.versioned_items, unchanged: done.unchanged_items, skipped: done.skipped_items, failed: done.failed_items } };
    } catch (error) {
      if (signal?.aborted === true || attempt < IMPORT_JOB_MAX_ATTEMPTS) throw error;
      failRun(id, 'commit-failed', 'commit');
      return { summary: 'The import failed.' };
    }
  }

  async function runResolveLinks(payload: unknown, attempt: number, signal?: AbortSignal): Promise<{ summary: string; data?: Record<string, unknown> }> {
    if (shortLinks === undefined) return { summary: 'Resolving short links is not set up on this Hub.' };
    return shortLinks.run(payload, attempt, signal);
  }

  function cancel(id: string, principal: ImportRunPrincipal): SaveSphereImportRun {
    const row = requireRun(id);
    if (FINAL_STATES.has(row.state)) throw new ImportRunError('state', 'That import has already finished.');
    commit(ctx, () => {
      dropStaging(id);
      graphEngine?.drop(id);
      releaseArchive(row);
      touch(id, "state = 'cancelled', finished_at = ?", iso(ctx.now()));
      audit('savesphere.import-cancelled', ownerActor(principal), { runId: id, sourceKind: row.source_kind, created: row.created_items, versioned: row.versioned_items, state: row.state });
    });
    return view(requireRun(id));
  }

  function report(id: string): SaveSphereImportReport {
    const row = requireRun(id);
    if (!FINAL_STATES.has(row.state)) throw new ImportRunError('state', 'That import has not finished.');
    if (row.report_json !== null) {
      try { return JSON.parse(row.report_json) as SaveSphereImportReport; } catch { /* rebuilt below */ }
    }
    return buildReport(row);
  }

  async function sweep(): Promise<{ failed: number; dropped: number; removedDirs: number }> {
    const now = ctx.now();
    let failed = 0;
    let dropped = 0;
    const stale = db.prepare("SELECT id FROM import_runs WHERE state IN ('staged', 'parsing', 'previewed', 'committing') AND updated_at < ?").all(iso(now - IMPORT_RUN_STALE_MS)) as unknown as Array<{ id: string }>;
    for (const { id } of stale) { failRun(id, 'interrupted', 'commit'); failed += 1; }
    // A parse or commit whose job was lost (it is queued under an idempotency key, so a job that still exists is simply returned): queue it again.
    const waiting = db.prepare("SELECT id, state FROM import_runs WHERE state IN ('staged', 'committing') AND updated_at < ?").all(iso(now - IMPORT_REQUEUE_AFTER_MS)) as unknown as Array<{ id: string; state: string }>;
    for (const run of waiting) {
      if (run.state === 'staged' && graphMoving(run.id)) continue; // handled below: its own chain, not a parse
      enqueue(run.state === 'staged' ? IMPORT_PARSE_KIND : IMPORT_COMMIT_KIND, run.id);
    }
    // A Microsoft run that is neither paused nor waiting out a backoff and has not moved for a while lost its job: start its chain again.
    if (graphEngine !== undefined) {
      const quiet = new Set((db.prepare("SELECT id FROM import_runs WHERE state = 'staged' AND updated_at < ?").all(iso(now - IMPORT_REQUEUE_AFTER_MS)) as unknown as Array<{ id: string }>).map((r) => r.id));
      for (const id of graphEngine.movingRuns()) if (quiet.has(id)) graphEngine.kick(id);
    }
    // A TikTok run whose short-link job was lost.
    shortLinks?.resume();
    // Finished runs keep no staging: anything left (an interrupted cleanup) is dropped.
    const leftovers = db.prepare("SELECT DISTINCT s.run_id AS id FROM import_staged_items s JOIN import_runs r ON r.id = s.run_id WHERE r.state IN ('committed', 'cancelled', 'failed')").all() as unknown as Array<{ id: string }>;
    for (const { id } of leftovers) { commit(ctx, () => dropStaging(id)); dropped += 1; }
    const orphanRefs = db.prepare(
      `SELECT DISTINCT b.owner_id AS id FROM blob_refs b JOIN import_runs r ON r.id = b.owner_id WHERE b.owner_kind = ? AND r.state IN ('committed', 'cancelled', 'failed')`,
    ).all(IMPORT_STAGED_BLOB_OWNER) as unknown as Array<{ id: string }>;
    for (const { id } of orphanRefs) { commit(ctx, () => { removeOwnerBlobRefs(db, IMPORT_STAGED_BLOB_OWNER, id, now); }); dropped += 1; }
    // The raw Graph content of a run that ended (a slice that was still writing when it was cancelled can leave a reference), and of a run row that no longer exists.
    const rawRefs = db.prepare(
      `SELECT DISTINCT b.owner_id AS id FROM blob_refs b LEFT JOIN import_runs r ON r.id = b.owner_id WHERE b.owner_kind = ? AND (r.id IS NULL OR r.state IN ('committed', 'cancelled', 'failed'))`,
    ).all(IMPORT_GRAPH_RAW_BLOB_OWNER) as unknown as Array<{ id: string }>;
    for (const { id } of rawRefs) { commit(ctx, () => { removeOwnerBlobRefs(db, IMPORT_GRAPH_RAW_BLOB_OWNER, id, now); }); dropped += 1; }
    // The work lists of Microsoft runs that ended.
    for (const r of db.prepare("SELECT g.run_id AS id FROM import_graph_runs g JOIN import_runs r ON r.id = g.run_id WHERE r.state IN ('committed', 'cancelled', 'failed')").all() as unknown as Array<{ id: string }>) commit(ctx, () => { graphEngine?.drop(r.id); });
    const archives = db.prepare("SELECT DISTINCT archive_sha256 AS sha256 FROM import_runs WHERE state IN ('committed', 'cancelled', 'failed') AND archive_sha256 IS NOT NULL").all() as unknown as Array<{ sha256: string }>;
    await sweepArchives(archives.map((a) => a.sha256));
    let removedDirs = 0;
    try {
      for (const name of await readdir(deps.workDir)) {
        if (!name.startsWith('i-')) continue;
        const full = path.join(deps.workDir, name);
        const info = await stat(full).catch(() => undefined);
        if (info !== undefined && now - info.mtimeMs > IMPORT_WORKDIR_MAX_AGE_MS) { await rm(full, { recursive: true, force: true }).catch(() => undefined); removedDirs += 1; }
      }
    } catch { /* no work directory yet */ }
    return { failed, dropped, removedDirs };
  }

  function recover(): number {
    let queued = 0;
    const inFlight = db.prepare("SELECT id, state, staged_items FROM import_runs WHERE state IN ('staged', 'parsing', 'committing')").all() as unknown as Array<{ id: string; state: string; staged_items: number }>;
    for (const run of inFlight) {
      if (run.state === 'staged' && graphMoving(run.id)) { graphEngine?.kick(run.id); queued += 1; continue; }
      if (run.state === 'committing') {
        const present = db.prepare('SELECT COUNT(*) AS n FROM import_staged_items WHERE run_id = ?').get(run.id) as { n: number };
        if (Number(present.n) < run.staged_items) { failRun(run.id, 'staging-lost', 'commit'); continue; }
        enqueue(IMPORT_COMMIT_KIND, run.id);
      } else {
        if (run.state === 'parsing') db.prepare("UPDATE import_runs SET state = 'staged' WHERE id = ?").run(run.id);
        enqueue(IMPORT_PARSE_KIND, run.id);
      }
      queued += 1;
    }
    // A previewed run whose staging a restore dropped can never commit: fail it now rather than at the owner's click.
    const previewed = db.prepare("SELECT id, staged_items FROM import_runs WHERE state = 'previewed'").all() as unknown as Array<{ id: string; staged_items: number }>;
    for (const run of previewed) {
      const present = db.prepare('SELECT COUNT(*) AS n FROM import_staged_items WHERE run_id = ?').get(run.id) as { n: number };
      if (Number(present.n) < run.staged_items) failRun(run.id, 'staging-lost', 'commit');
    }
    shortLinks?.resume();
    return queued;
  }

  return {
    sources: () => deps.registry.list().filter((plugin) => (plugin.engine !== 'anki' || deps.anki !== undefined) && (plugin.uploadable !== false || graphEngine !== undefined)).map((plugin) => ({
      kind: plugin.kind, label: plugin.label,
      accepts: plugin.uploadable === false ? ['graph' as const] : [...plugin.accepts, ...(graphEngine !== undefined && plugin.kind === 'teams' ? ['graph' as const] : [])],
    })),
    stage, createGraph, fetchGraph,
    list: () => (db.prepare('SELECT id FROM import_runs ORDER BY created_at DESC, id DESC LIMIT 200').all() as unknown as Array<{ id: string }>).map((r) => view(getRun(db, r.id)!)),
    get: (id) => { const row = getRun(db, id); return row === undefined ? undefined : view(row); },
    preview, startCommit, cancel, report, runParse, runGraphFetch, runCommit, runResolveLinks, sweep, recover,
  };
}
