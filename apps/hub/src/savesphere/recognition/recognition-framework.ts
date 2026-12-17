import { createHash } from 'node:crypto';
import type {
  SaveSphereRecognitionEngine, SaveSphereRecognitionEngineState, SaveSphereRecognitionRerunSummary, SaveSphereRecognitionSettings, SaveSphereRecognitionStatus,
} from '@dude-devtools/contracts/hub';
import type { BlobStore } from '../../blobs/blob-store.js';
import { PermanentJobError } from '../../queue/job-error.js';
import type { JobResult } from '../../queue/job-kinds.js';
import type { EnqueueInput } from '../../queue/job-queue.js';
import { SaveSphereError, auditEvent, commit } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import { createCloudSlot } from './cloud-slot.js';
import type { CloudRecognitionProvider, CloudSlot } from './cloud-slot.js';
import { createInkEngineRegistry } from './engine.js';
import type { InkEngineRegistry } from './engine.js';
import { IMAGE_LIMITS } from './image-limits.js';
import { OcrEngineError, availabilityOf, createOcrEngineRegistry } from './ocr-engine.js';
import { ocrProvenance } from './ocr-provenance.js';
import type { OcrEngine, OcrEngineRegistry } from './ocr-engine.js';
import {
  ACTIVE_INK_REASON_FALLBACK, ACTIVE_INK_REASON_WINDOWS, ACTIVE_OCR_REASON, KNOWN_PROCESSORS, NO_ENGINE_REASON, RECOGNITION_PIPELINE_VERSION, clipVersion, processorId, recognitionParamsHash,
} from './processors.js';
import type { RecognitionProvenance } from './processors.js';
import { createOcrCoverage } from './ocr-coverage.js';
import type { OcrCoverage, OcrCoverageDeps } from './ocr-coverage.js';
import { createOcrPageJob } from './ocr-page-job.js';
import { createInkLayerStore } from './samsung/ink-layer.js';
import type { InkLayerStore } from './samsung/ink-layer.js';
import type { InkPageRecoverer } from './samsung/ink-recoverer.js';
import { createSamsungRecovery } from './samsung/samsung-recovery-job.js';
import type { PdfPageRenderer } from './pdf-page-renderer.js';
import { RECOGNIZED_TEXT_KIND, createRecognitionArtifacts } from './recognition-artifacts.js';
import type { RecognitionArtifacts } from './recognition-artifacts.js';
import { readRecognitionSettings, writeRecognitionSettings } from './recognition-settings.js';
import { isVaultItem } from './vault-guard.js';

/**
 * The recognition framework's service (32-SS4, Milestone 983; PD-229, PD-230, PD-235, PD-236): the one place that knows the engines (ink and OCR), the owner's settings, the cloud slot, the derived-artifact writer
 * with its provenance, the queue entries for recognition work and the owner-triggered "Re-run recognition". It GROWS the Milestone 973 ink seam (`engine.ts`, `ink-recognition-service.ts`) rather than replacing
 * it: the ink registry is the same instance the `ink.recognize` job uses.
 *
 * **Engines.** Milestone 984 registers the Windows ink recognizer, 985 Tesseract (and `ocr.image` is real: one image, one artifact), 986 adds the page coverage and the backfill, 987 the Samsung recovery. Until each exists its queue kinds
 * (`ocr.page`, `samsung.recover-ink`, `recognition.backfill`) have handlers that are honest no-ops: they validate their payload, skip a vault item and otherwise FAIL with a typed
 * `RecognitionUnavailableError` whose code is in the job's error (`engine-unavailable`, `not-wired`), so a queued job is visibly unfinished rather than silently "done".
 *
 * **Vault exclusion.** Every entry point (`enqueueOcrImage`, `enqueueOcrPage`, `runJob`, the artifact writer, the cloud slot, the re-run's counts) refuses or skips a vault item through the one test in `vault-guard.ts`.
 *
 * **Re-run.** A new engine or engine version never re-runs by itself. `planRerun` is read-only (it counts the items and pages whose text came from another engine or version, plus the items still awaiting text, and
 * digests them); `applyRerun` re-plans, refuses a plan whose digest moved (`stale-plan`), queues ONE `recognition.backfill` job in `rerun` mode and audits `savesphere.recognition-backfill-started`. The route holds the
 * single-use confirmation token and step-up (the purge pattern); this service holds the rules.
 */

export const OCR_PAGE_KIND = 'ocr.page';
export const OCR_IMAGE_KIND = 'ocr.image';
export const SAMSUNG_RECOVER_INK_KIND = 'samsung.recover-ink';
export const RECOGNITION_BACKFILL_KIND = 'recognition.backfill';
export const RECOGNITION_JOB_KINDS = [OCR_PAGE_KIND, OCR_IMAGE_KIND, SAMSUNG_RECOVER_INK_KIND, RECOGNITION_BACKFILL_KIND] as const;
export type RecognitionJobKind = (typeof RECOGNITION_JOB_KINDS)[number];

/** One attempt's wall-clock limit as the queue sees it. The OCR engine has its own 120 s limit (PD-229); a rerun or backfill job paces itself and checkpoints. */
export const RECOGNITION_JOB_TIMEOUTS_MS: Readonly<Record<RecognitionJobKind, number>> = {
  'ocr.page': 3 * 60_000, 'ocr.image': 3 * 60_000, 'samsung.recover-ink': 5 * 60_000, 'recognition.backfill': 10 * 60_000,
};
/** An unavailable engine is not retried by the queue: the backfill and the sweep queue the work again when the engine set changes. */
export const RECOGNITION_JOB_MAX_ATTEMPTS = 1;

/** The closed codes of a recognition job that did not run. They are the start of the job's error message. */
export const RECOGNITION_UNAVAILABLE_CODES = ['engine-unavailable', 'not-wired'] as const;
export type RecognitionUnavailableCode = (typeof RECOGNITION_UNAVAILABLE_CODES)[number];

/** A permanent job failure with a typed code: no engine for the work, or the engine exists but its coverage is not built yet. */
export class RecognitionUnavailableError extends PermanentJobError {
  constructor(readonly code: RecognitionUnavailableCode, detail: string) {
    super(`${code}: ${detail}`);
  }
}

export interface OcrImagePayload { itemId: string; attachmentId: string }
export interface OcrPagePayload extends OcrImagePayload { page: number }
export interface SamsungRecoverPayload { itemId: string; attachmentId: string }
export interface BackfillPayload { mode: 'rerun' | 'backfill'; engine?: string }

const MAX_PAGE_NUMBER = 5_000;

function objectOf(payload: unknown): Record<string, unknown> {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) throw new PermanentJobError('The job payload must be an object.');
  return payload as Record<string, unknown>;
}

function textField(p: Record<string, unknown>, name: string, max: number): string {
  const value = p[name];
  if (typeof value !== 'string' || value.length === 0 || value.length > max) throw new PermanentJobError(`The job payload field "${name}" is missing or invalid.`);
  return value;
}

export function parseOcrImagePayload(payload: unknown): OcrImagePayload {
  const p = objectOf(payload);
  return { itemId: textField(p, 'itemId', 64), attachmentId: textField(p, 'attachmentId', 64) };
}

export function parseOcrPagePayload(payload: unknown): OcrPagePayload {
  const p = objectOf(payload);
  const page = p['page'];
  if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > MAX_PAGE_NUMBER) throw new PermanentJobError('The job payload field "page" must be a page number from 1.');
  return { ...parseOcrImagePayload(payload), page };
}

export function parseBackfillPayload(payload: unknown): BackfillPayload {
  const p = objectOf(payload);
  const mode = p['mode'];
  if (mode !== 'rerun' && mode !== 'backfill') throw new PermanentJobError('The job payload field "mode" must be "rerun" or "backfill".');
  const engine = p['engine'];
  if (engine !== undefined && (typeof engine !== 'string' || engine.length === 0 || engine.length > 130)) throw new PermanentJobError('The job payload field "engine" is invalid.');
  return { mode, ...(engine === undefined ? {} : { engine: engine as string }) };
}

export interface RerunPlan {
  /** `id@version` of the OCR engine the run would use. */
  engine: string;
  summary: Omit<SaveSphereRecognitionRerunSummary, 'action'>;
  /** SHA-256 over the engine and the counts; the route binds its confirmation token to it. */
  digest: string;
}

export const RERUN_DIGEST_VERSION = 'savesphere.recognition-rerun/v1';

export interface RecognitionFrameworkDeps {
  ctx: SaveSphereContext;
  /** Where a result's text blob is stored; without it `artifacts.record` refuses and the rest works. */
  blobs?: Pick<BlobStore, 'put' | 'open'>;
  /** The ink registry the `ink.recognize` job also uses; a fresh empty one when absent. */
  ink?: InkEngineRegistry;
  ocr?: OcrEngineRegistry;
  /** Cloud adapters at construction (a spec passes a fake to prove the hooks). The Hub registers the AI broker's later, through `cloud.register` (Milestone 1031). */
  cloudProviders?: readonly CloudRecognitionProvider[];
  /** Adds a job to the durable queue; without it the enqueue methods report `unavailable`. */
  enqueue?: (input: EnqueueInput) => { id: string; created: boolean };
  /** The PDF page renderer (Milestone 986). Without it every page that is not a scan is recorded as "needs the rendering component". */
  renderer?: PdfPageRenderer;
  /** The Samsung ink recovery (Milestone 987): the worker-backed page recoverer. Without it a Samsung PDF's pages take the ordinary `ocr.page` path (rendered image, Tesseract). */
  inkRecoverer?: InkPageRecoverer;
  /** Specs: the Samsung job's run budget and engine timeout. */
  samsung?: { budgetMs?: number; engineTimeoutMs?: number };
  /** Specs: pacing and limits of the coverage's backfill and sweep. */
  coverage?: Partial<Pick<OcrCoverageDeps, 'pauseMs' | 'stepItems' | 'queueCeiling' | 'budgetMs' | 'graceMs' | 'dwellMs'>>;
}

export interface RecognitionFramework {
  readonly ink: InkEngineRegistry;
  readonly ocr: OcrEngineRegistry;
  readonly cloud: CloudSlot;
  readonly artifacts: RecognitionArtifacts;
  /** The OCR coverage's backfill and sweep (Milestone 986). */
  readonly coverage: OcrCoverage;
  /** The hidden ink layer of recovered Samsung pages (Milestone 987). */
  readonly inkLayer: InkLayerStore;
  status(): Promise<SaveSphereRecognitionStatus>;
  settings(): SaveSphereRecognitionSettings;
  updateSettings(input: unknown, actor: SaveSphereActor): SaveSphereRecognitionSettings;
  /** Queues OCR of one image attachment. A vault item is refused (`vault-type`), an unknown or trashed one is `not-found`. Idempotent per attachment and source. */
  enqueueOcrImage(itemId: string, attachmentId: string): { id: string; created: boolean };
  /** Queues OCR of one page of a PDF attachment. */
  enqueueOcrPage(itemId: string, attachmentId: string, page: number): { id: string; created: boolean };
  /** Queues the Samsung ink recovery of one PDF attachment (all its pending pages). Idempotent per attachment and source. A vault item is refused. */
  enqueueSamsungRecovery(itemId: string, attachmentId: string): { id: string; created: boolean };
  /**
   * The one entry the extraction job, the backfill and the sweep use for a page without a text layer (Milestone 987): a PDF imported by the Samsung Notes importer, when a recoverer is wired, goes to `samsung.recover-ink` (one
   * job per attachment, which itself falls back to the rendered image per page); every other PDF goes to `ocr.page`. Decision: the route is by ORIGIN (the import's source kind), not by sniffing every PDF's vector content,
   * because recovery is proven only on handwriting exports and costs a worker run per page; any other PDF's pages are read as images exactly as before.
   */
  enqueuePageRecognition(itemId: string, attachmentId: string, page: number): { id: string; created: boolean };
  /** The queue handler's logic for the four recognition kinds (see the class comment): it never reports success while no engine exists. */
  runJob(kind: RecognitionJobKind, payload: unknown, attempt: number, signal: AbortSignal): Promise<JobResult>;
  /** Records the engine set once per change (audit `savesphere.recognition-engine-changed`). Returns whether it changed. */
  observeEngines(actor?: SaveSphereActor): Promise<{ changed: boolean; fingerprint: string }>;
  planRerun(): Promise<RerunPlan>;
  applyRerun(plan: RerunPlan, actor: SaveSphereActor): Promise<{ jobId: string; created: boolean; engine: string }>;
  /** Writes `savesphere.recognition-backfill-started` or `-completed` (ids and counts; the backfill of Milestone 986 reports through it). */
  auditBackfill(phase: 'started' | 'completed', detail: Record<string, string | number | boolean>, actor: SaveSphereActor): void;
}

const ENGINES_ROW = 'recognition-engines';

export function createRecognitionFramework(deps: RecognitionFrameworkDeps): RecognitionFramework {
  const { ctx } = deps;
  const { db } = ctx;
  const ink = deps.ink ?? createInkEngineRegistry();
  const ocr = deps.ocr ?? createOcrEngineRegistry();
  const artifacts = createRecognitionArtifacts(ctx, { ...(deps.blobs === undefined ? {} : { blobs: deps.blobs }) });
  const cloud = createCloudSlot({ db, pageCap: () => readRecognitionSettings(db).cloudMonthlyPageCap, now: ctx.now, ...(deps.cloudProviders === undefined ? {} : { providers: deps.cloudProviders }) });
  const audit = (spec: Parameters<typeof auditEvent>[1]): void => commit(ctx, () => auditEvent(ctx, spec));
  const pageJob = createOcrPageJob({ db, blobs: { open: (sha, range) => (deps.blobs === undefined ? Promise.reject(new Error('no blob store')) : deps.blobs.open(sha, range)) }, artifacts, renderer: deps.renderer, settings: () => readRecognitionSettings(db), now: ctx.now });

  // ---- status --------------------------------------------------------------------------------------------------------------------------------------------------------

  const stateOf = (availability: string): SaveSphereRecognitionEngineState =>
    availability === 'ready' || availability === 'needs-consent' || availability === 'downloading' ? availability : 'unavailable';

  const REASONS: Readonly<Record<SaveSphereRecognitionEngineState, string>> = {
    ready: 'Ready.',
    'not-installed': 'Not installed yet.',
    'needs-consent': 'Installed, waiting for your consent.',
    downloading: 'Installed, still downloading.',
    unavailable: 'Installed, but not usable on this Hub right now.',
  };

  /** One sentence for the engine row: its state and whether it is in use, then the engine's own fixed note (what it reads, its limits, or why it is not usable). At most 200 characters (the contract). */
  function reasonOf(engine: { statusNote?(): string | undefined }, state: SaveSphereRecognitionEngineState, active: boolean): string {
    let note: string | undefined;
    try { note = engine.statusNote?.(); } catch { note = undefined; }
    const lead = active ? 'In use.' : state === 'ready' ? 'Ready, not in use: a preferred engine is active.' : REASONS[state];
    return (note === undefined || note.length === 0 ? lead : `${lead} ${note}`).slice(0, 200);
  }

  async function status(): Promise<SaveSphereRecognitionStatus> {
    const selectedOcr = await ocr.select();
    const selectedInk = await ink.select();
    const engines: SaveSphereRecognitionEngine[] = [];
    const known = new Set<string>();
    for (const processor of KNOWN_PROCESSORS) {
      known.add(processor.id);
      const registered = processor.family === 'ocr' ? ocr.list().find((e) => e.kind === processor.engine) : ink.list().find((e) => e.kind === processor.engine);
      const selected = processor.family === 'ocr' ? selectedOcr?.engine : selectedInk?.engine;
      if (registered === undefined) {
        engines.push({ id: processor.id, family: processor.family, label: processor.label, state: 'not-installed', version: null, active: false, reason: REASONS['not-installed'] });
        continue;
      }
      const state = stateOf(await availabilityOf(registered));
      const active = selected !== undefined && selected.id === registered.id;
      engines.push({ id: processor.id, family: processor.family, label: processor.label, state, version: registered.version, active, reason: reasonOf(registered, state, active) });
    }
    // An engine registered under a kind this list does not name is still reported, so nothing usable is hidden.
    for (const registered of ocr.list()) {
      const id = processorId('ocr', registered.kind);
      if (known.has(id)) continue;
      const state = stateOf(await availabilityOf(registered));
      engines.push({ id, family: 'ocr', label: registered.id, state, version: registered.version, active: selectedOcr?.engine.id === registered.id, reason: reasonOf(registered, state, selectedOcr?.engine.id === registered.id) });
    }
    const awaiting = db.prepare(
      `SELECT COUNT(DISTINCT item_id) AS n FROM derived_artifacts WHERE kind = 'awaiting-text-recognition' AND NOT EXISTS (SELECT 1 FROM vault_items v WHERE v.id = derived_artifacts.item_id)`,
    ).get() as { n: number };
    const inkKind = selectedInk?.engine.kind;
    const settings = readRecognitionSettings(db);
    return {
      engines,
      active: { ocr: selectedOcr === undefined ? null : processorId('ocr', selectedOcr.engine.kind), ink: selectedInk === undefined ? null : processorId('ink', selectedInk.engine.kind) },
      activeReason: {
        ocr: selectedOcr === undefined ? NO_ENGINE_REASON : selectedOcr.engine.kind === 'tesseract' ? ACTIVE_OCR_REASON : 'Windows OCR is the only text recognition engine available on this Hub.',
        ink: inkKind === undefined ? NO_ENGINE_REASON : inkKind === 'windows-ink' ? ACTIVE_INK_REASON_WINDOWS : ACTIVE_INK_REASON_FALLBACK,
      },
      settings,
      cloud: { provider: settings.cloudProvider, available: cloud.available(), disclosure: cloud.disclosure(), providerLabel: cloud.providerLabel(settings.cloudProvider), pagesThisMonth: cloud.pagesThisMonth() },
      awaitingItems: Number(awaiting.n),
    };
  }

  // ---- queue entries and jobs ----------------------------------------------------------------------------------------------------------------------------------------

  function attachmentFor(itemId: string, attachmentId: string): { blob_sha256: string } {
    if (isVaultItem(db, itemId)) throw new SaveSphereError('vault-type', 'A vault item is never recognized on the Hub.');
    const row = db.prepare(
      `SELECT a.blob_sha256 AS blob_sha256 FROM attachments a JOIN items i ON i.id = a.item_id WHERE a.id = ? AND a.item_id = ? AND a.trashed_at IS NULL AND i.trashed_at IS NULL`,
    ).get(attachmentId, itemId) as { blob_sha256: string } | undefined;
    if (row === undefined) throw new SaveSphereError('not-found', 'The file does not exist.');
    return row;
  }

  function enqueueJob(input: EnqueueInput): { id: string; created: boolean } {
    if (deps.enqueue === undefined) throw new SaveSphereError('invalid', 'Recognition work cannot be queued on this Hub.');
    return deps.enqueue(input);
  }

  function enqueueOcrImage(itemId: string, attachmentId: string): { id: string; created: boolean } {
    const { blob_sha256: sha } = attachmentFor(itemId, attachmentId);
    return enqueueJob({ kind: OCR_IMAGE_KIND, payload: { itemId, attachmentId }, idempotencyKey: `${OCR_IMAGE_KIND}:${attachmentId}:${sha}`, priority: -1, maxAttempts: RECOGNITION_JOB_MAX_ATTEMPTS });
  }

  function enqueueOcrPage(itemId: string, attachmentId: string, page: number): { id: string; created: boolean } {
    if (!Number.isInteger(page) || page < 1 || page > MAX_PAGE_NUMBER) throw new SaveSphereError('invalid', 'A page number starts at 1.');
    const { blob_sha256: sha } = attachmentFor(itemId, attachmentId);
    return enqueueJob({ kind: OCR_PAGE_KIND, payload: { itemId, attachmentId, page }, idempotencyKey: `${OCR_PAGE_KIND}:${attachmentId}:${sha}:${page}`, priority: -1, maxAttempts: RECOGNITION_JOB_MAX_ATTEMPTS });
  }

  const inkLayer = createInkLayerStore(ctx, { ...(deps.blobs === undefined ? {} : { blobs: deps.blobs }) });
  const samsungJob = createSamsungRecovery({
    db, blobs: { open: (sha, range) => (deps.blobs === undefined ? Promise.reject(new Error('no blob store')) : deps.blobs.open(sha, range)) }, artifacts, layer: inkLayer, recoverer: deps.inkRecoverer, ink,
    recognizePage: (payload, engine, signal) => pageJob.recognizePage(payload, engine, signal), selectOcr: () => ocr.select(), settings: () => readRecognitionSettings(db), now: ctx.now,
    ...(deps.samsung?.budgetMs === undefined ? {} : { budgetMs: deps.samsung.budgetMs }), ...(deps.samsung?.engineTimeoutMs === undefined ? {} : { engineTimeoutMs: deps.samsung.engineTimeoutMs }),
  });

  function enqueueSamsungRecovery(itemId: string, attachmentId: string): { id: string; created: boolean } {
    const { blob_sha256: sha } = attachmentFor(itemId, attachmentId);
    return enqueueJob({ kind: SAMSUNG_RECOVER_INK_KIND, payload: { itemId, attachmentId }, idempotencyKey: `${SAMSUNG_RECOVER_INK_KIND}:${attachmentId}:${sha}`, priority: -1, maxAttempts: RECOGNITION_JOB_MAX_ATTEMPTS });
  }

  const isSamsungImport = (itemId: string): boolean => db.prepare("SELECT 1 AS x FROM import_sources WHERE item_id = ? AND source_kind = 'samsung-notes-pdf'").get(itemId) !== undefined;

  function enqueuePageRecognition(itemId: string, attachmentId: string, page: number): { id: string; created: boolean } {
    if (deps.inkRecoverer !== undefined && !isVaultItem(db, itemId) && isSamsungImport(itemId)) return enqueueSamsungRecovery(itemId, attachmentId);
    return enqueueOcrPage(itemId, attachmentId, page);
  }

  const skipped = (summary: string, data: Record<string, unknown>): JobResult => ({ summary, data });

  function auditOcrFailure(itemId: string, kind: RecognitionJobKind, code: RecognitionUnavailableCode): void {
    try {
      audit({ event: 'savesphere.ocr-failed', outcome: 'failure', actor: { kind: 'system' }, at: ctx.now(), dedupeKey: `ocr.failed:${ctx.newId()}`, detail: { itemId, kind, reason: code } });
    } catch { /* auditing never changes what the job did */ }
  }

  /**
   * `ocr.image` (Milestone 985): reads ONE image attachment with the selected OCR engine and records the result as a derived artifact with provenance (`recognition-artifacts.ts`). The identity
   * is (item, SHA-256 of the image, processor, version), so the job is idempotent: a source that already has a result from this engine build, or a recorded failure from it, does nothing (a failure is not
   * retried until the version changes). The size is checked from the attachment row before any byte is read, the PD-236 header check (and the Tesseract 25 MP cap) runs in the engine adapter before the image
   * reaches a worker, and a vault item never gets this far (refused above and again by the artifact writer). Passages, PDF pages, note-attachment coverage and the backfill are Milestone 986.
   */
  async function recognizeImage(payload: OcrImagePayload, engine: OcrEngine, signal: AbortSignal): Promise<JobResult> {
    const row = db.prepare(
      `SELECT a.blob_sha256 AS sha, a.size AS size FROM attachments a JOIN items i ON i.id = a.item_id WHERE a.id = ? AND a.item_id = ? AND a.trashed_at IS NULL AND i.trashed_at IS NULL`,
    ).get(payload.attachmentId, payload.itemId) as { sha: string; size: number } | undefined;
    if (row === undefined) return skipped('The image is gone.', { outcome: 'gone' });
    const settings = readRecognitionSettings(db);
    const processor = processorId('ocr', engine.kind);
    const provenance = (at: number): RecognitionProvenance => ocrProvenance(engine, settings, row.sha, at);
    const existing = db.prepare('SELECT state, processor, processor_version FROM derived_artifacts WHERE item_id = ? AND source_sha256 = ? AND kind = ?')
      .all(payload.itemId, row.sha, RECOGNIZED_TEXT_KIND) as unknown as Array<{ state: string; processor: string; processor_version: string }>;
    const same = existing.find((a) => a.processor === processor && a.processor_version === clipVersion(engine.version));
    if (same !== undefined) return skipped('This image was already recognized by this engine.', { outcome: same.state === 'ok' ? 'unchanged' : 'already-failed' });
    // Text from ANOTHER engine or version stays until the owner's "Re-run recognition" replaces it (PD-229): a new engine never re-reads what is already read.
    if (existing.some((a) => a.state === 'ok')) return skipped('This image already has text from another engine or version.', { outcome: 'other-engine' });
    const actor: SaveSphereActor = { kind: 'system' };
    const fail = (code: string): JobResult => {
      artifacts.recordFailure({ itemId: payload.itemId, provenance: provenance(ctx.now()), code, family: 'ocr', actor });
      return skipped('The image could not be read.', { outcome: 'failed', reason: code });
    };
    if (row.size > IMAGE_LIMITS.maxBytes) return fail('too-many-bytes');
    if (deps.blobs === undefined) throw new RecognitionUnavailableError('not-wired', 'Recognition results cannot be stored on this Hub.');
    const chunks: Buffer[] = [];
    let length = 0;
    const stream = await deps.blobs.open(row.sha);
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      length += chunk.length;
      if (length > IMAGE_LIMITS.maxBytes) { stream.destroy(); return fail('too-many-bytes'); }
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks, length);
    let page;
    try {
      page = await engine.recognize({ bytes, mediaType: 'application/octet-stream', page: 0, language: settings.language }, signal);
    } catch (error) {
      if (error instanceof OcrEngineError && !error.retryable) return fail(error.code);
      auditOcrFailure(payload.itemId, OCR_IMAGE_KIND, 'engine-unavailable');
      throw new RecognitionUnavailableError('engine-unavailable', 'The recognition worker stopped unexpectedly; the image was not read.');
    }
    const recorded = await artifacts.record({ itemId: payload.itemId, provenance: provenance(ctx.now()), pages: [page], threshold: settings.confidenceThreshold, family: 'ocr', actor });
    if (recorded.state === 'recorded') return { summary: 'The image was recognized.', data: { outcome: 'recorded', artifactId: recorded.artifactId, pages: recorded.pages, lowConfidence: recorded.lowConfidence, empty: recorded.empty, replaced: recorded.replaced } };
    return skipped(recorded.state === 'gone' ? 'The image is gone.' : 'This image was already recognized by this engine.', { outcome: recorded.state === 'gone' ? 'gone' : 'unchanged' });
  }

  async function runJob(kind: RecognitionJobKind, payloadValue: unknown, _attempt: number, signal: AbortSignal): Promise<JobResult> {
    if (signal.aborted) throw new Error('The recognition run was cancelled.');
    if (kind === OCR_IMAGE_KIND || kind === OCR_PAGE_KIND) {
      const payload = kind === OCR_PAGE_KIND ? parseOcrPagePayload(payloadValue) : parseOcrImagePayload(payloadValue);
      if (isVaultItem(db, payload.itemId)) return skipped('A vault item is never recognized on the Hub.', { outcome: 'vault-skipped' });
      const selected = await ocr.select();
      if (selected === undefined) {
        auditOcrFailure(payload.itemId, kind, 'engine-unavailable');
        throw new RecognitionUnavailableError('engine-unavailable', 'No text recognition engine is installed on this Hub yet.');
      }
      if (kind === OCR_IMAGE_KIND) return recognizeImage(payload, selected.engine, signal);
      if (deps.blobs === undefined) throw new RecognitionUnavailableError('not-wired', 'Recognition results cannot be stored on this Hub.');
      const outcome = await pageJob.recognizePage(payload as OcrPagePayload, selected.engine, signal);
      if ('result' in outcome) return outcome.result;
      // A crashed render child or OCR worker is not a property of the page: nothing was recorded, the job fails and the sweep queues the page again.
      auditOcrFailure(payload.itemId, kind, 'engine-unavailable');
      throw new RecognitionUnavailableError('engine-unavailable', outcome.crash === 'renderer' ? 'The page renderer stopped unexpectedly; the page was not read.' : 'The recognition worker stopped unexpectedly; the page was not read.');
    }
    if (kind === SAMSUNG_RECOVER_INK_KIND) {
      const payload = parseOcrImagePayload(payloadValue);
      if (isVaultItem(db, payload.itemId)) return skipped('A vault item is never recognized on the Hub.', { outcome: 'vault-skipped' });
      if (deps.blobs === undefined) throw new RecognitionUnavailableError('not-wired', 'Recognition results cannot be stored on this Hub.');
      if ((await ink.select()) === undefined && (await ocr.select()) === undefined) {
        auditOcrFailure(payload.itemId, kind, 'engine-unavailable');
        throw new RecognitionUnavailableError('engine-unavailable', 'No handwriting or text recognition engine is installed on this Hub yet.');
      }
      const outcome = await samsungJob.recoverAttachment(payload, signal);
      if ('result' in outcome) return outcome.result;
      auditOcrFailure(payload.itemId, kind, 'engine-unavailable');
      if ('noEngine' in outcome) throw new RecognitionUnavailableError('engine-unavailable', 'No text recognition engine is installed on this Hub yet.');
      throw new RecognitionUnavailableError('engine-unavailable', 'The ink recovery, the recognition worker or the page renderer stopped unexpectedly; the pages were not read.');
    }
    const backfill = parseBackfillPayload(payloadValue);
    if ((await ocr.select()) === undefined) throw new RecognitionUnavailableError('engine-unavailable', 'No text recognition engine is installed on this Hub yet.');
    if (backfill.mode === 'backfill') return coverage.runBackfill(signal);
    throw new RecognitionUnavailableError('not-wired', 'Re-running recognition (replacing text from another engine) is not built yet; the owner\'s re-run is a later milestone.');
  }

  // ---- the engine set ------------------------------------------------------------------------------------------------------------------------------------------------

  async function observeEngines(actor: SaveSphereActor = { kind: 'system' }): Promise<{ changed: boolean; fingerprint: string }> {
    const engines = { ocr: await ocr.fingerprint(), ink: await ink.fingerprint() };
    const fingerprint = JSON.stringify(engines);
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(ENGINES_ROW) as { value: string } | undefined;
    if (row?.value === fingerprint) return { changed: false, fingerprint };
    const first = row === undefined;
    commit(ctx, () => {
      const at = ctx.now();
      db.prepare('INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(ENGINES_ROW, fingerprint, new Date(at).toISOString());
      // The very first look at an empty set records the baseline and says nothing: there is no change to report. Engine ids and versions are not content.
      if (!(first && engines.ocr === '' && engines.ink === '')) {
        auditEvent(ctx, { event: 'savesphere.recognition-engine-changed', actor, at, dedupeKey: `recognition.engines:${ctx.newId()}`, detail: engines });
      }
    });
    return { changed: true, fingerprint };
  }

  // ---- re-run recognition --------------------------------------------------------------------------------------------------------------------------------------------

  async function planRerun(): Promise<RerunPlan> {
    const selected = await ocr.select();
    if (selected === undefined) throw new RecognitionUnavailableError('engine-unavailable', 'No text recognition engine is installed on this Hub yet.');
    const processor = processorId('ocr', selected.engine.kind);
    const version = selected.engine.version.slice(0, 32);
    const stale = db.prepare(
      `SELECT COUNT(DISTINCT p.item_id) AS items, COUNT(*) AS pages FROM recognition_pages p JOIN derived_artifacts a ON a.id = p.artifact_id
        WHERE a.kind = 'recognized-text' AND a.state = 'ok' AND NOT (a.processor = ? AND a.processor_version = ?) AND a.processor NOT LIKE 'cloud.%'
          AND NOT EXISTS (SELECT 1 FROM vault_items v WHERE v.id = p.item_id)`,
    ).get(processor, version) as { items: number; pages: number };
    const awaiting = db.prepare(
      `SELECT COUNT(DISTINCT item_id) AS n FROM derived_artifacts WHERE kind = 'awaiting-text-recognition' AND NOT EXISTS (SELECT 1 FROM vault_items v WHERE v.id = derived_artifacts.item_id)`,
    ).get() as { n: number };
    const summary = { engine: `${processor}@${version}`, items: Number(stale.items), pages: Number(stale.pages), awaitingItems: Number(awaiting.n) };
    const digest = createHash('sha256').update(`${RERUN_DIGEST_VERSION}\n${summary.engine}\n${summary.items}:${summary.pages}:${summary.awaitingItems}\n`).digest('hex');
    return { engine: summary.engine, summary, digest };
  }

  async function applyRerun(plan: RerunPlan, actor: SaveSphereActor): Promise<{ jobId: string; created: boolean; engine: string }> {
    // Re-plan: the caller's digest was already checked against THIS state by the route, and a service call made without it still cannot act on a state that moved.
    const current = await planRerun();
    if (current.digest !== plan.digest) throw new SaveSphereError('stale-revision', 'Recognition changed since the preview. Preview the re-run again.');
    const queued = enqueueJob({
      kind: RECOGNITION_BACKFILL_KIND, payload: { mode: 'rerun', engine: current.engine }, idempotencyKey: `${RECOGNITION_BACKFILL_KIND}:rerun:${current.engine}`,
      priority: -2, maxAttempts: RECOGNITION_JOB_MAX_ATTEMPTS,
    });
    if (queued.created) auditBackfill('started', { mode: 'rerun', engine: current.engine, items: current.summary.items, pages: current.summary.pages, awaitingItems: current.summary.awaitingItems, jobId: queued.id }, actor);
    return { jobId: queued.id, created: queued.created, engine: current.engine };
  }

  function auditBackfill(phase: 'started' | 'completed', detail: Record<string, string | number | boolean>, actor: SaveSphereActor): void {
    audit({ event: phase === 'started' ? 'savesphere.recognition-backfill-started' : 'savesphere.recognition-backfill-completed', actor, at: ctx.now(), dedupeKey: `recognition.backfill.${phase}:${ctx.newId()}`, detail });
  }

  const coverage = createOcrCoverage({
    ctx, blobs: { open: (sha) => (deps.blobs === undefined ? Promise.reject(new Error('no blob store')) : deps.blobs.open(sha)) }, ocr, enqueueImage: enqueueOcrImage, enqueuePage: enqueuePageRecognition,
    ...(deps.enqueue === undefined ? {} : { enqueue: deps.enqueue }), rendererAvailable: () => deps.renderer !== undefined, auditBackfill, ...deps.coverage,
  });

  return {
    ink, ocr, cloud, artifacts, coverage, inkLayer,
    status,
    settings: () => readRecognitionSettings(db),
    updateSettings: (input, actor) => writeRecognitionSettings(ctx, input, actor),
    enqueueOcrImage, enqueueOcrPage, enqueueSamsungRecovery, enqueuePageRecognition, runJob, observeEngines, planRerun, applyRerun, auditBackfill,
  };
}
