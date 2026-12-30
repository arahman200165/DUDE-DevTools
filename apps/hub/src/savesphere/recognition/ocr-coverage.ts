import { attachmentAllowsAi } from '../sharing/ai-eligibility.js';
import { setTimeout as delay } from 'node:timers/promises';
import type { BlobStore } from '../../blobs/blob-store.js';
import { removeBlobRef } from '../../blobs/registry.js';
import type { JobResult } from '../../queue/job-kinds.js';
import type { EnqueueInput } from '../../queue/job-queue.js';
import { commit, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import { deleteDerivedPassages } from '../processing/derived-passages.js';
import { extensionOf } from '../processing/detect-type.js';
import { AWAITING_RECOGNITION_KIND, TEXT_EXTRACT_ARTIFACT_KIND, extractTextJob } from '../processing/extract-text-service.js';
import type { OcrEngineRegistry } from './ocr-engine.js';
import { NEEDS_RENDERER_REASON } from './ocr-page-job.js';
import { expectedPdfPages, pendingPages, readBlobBytes } from './recognition-pages.js';
import { RECOGNIZED_TEXT_KIND } from './recognition-artifacts.js';
import { RECOVERED_INK_KIND } from './samsung/ink-layer.js';

/**
 * The OCR coverage's sweeps (32-SS4, Milestone 986; PD-230): what finds work that no extraction or recognition job is doing. Three callers, one set of questions (`recognition-pages.ts`):
 *
 * - **The backfill** (`recognition.backfill` in `backfill` mode, `savesphere-recognition-backfill`). A one-time, throttled, resumable walk of every `awaiting-text-recognition` marker after an engine is installed: per step it takes a
 *   few items past the persisted cursor (`recognition_backfill`, name `ocr-backfill`), queues the `ocr.image` / `ocr.page` jobs for the pages that are not settled, saves the cursor, and pauses; it waits while the OCR queue is
 *   deep (`BACKFILL_QUEUE_CEILING`), and a run ends at a time budget, so the next tick continues from the cursor. Everything it queues is deduplicated by the queue's idempotency key and every page job checks its own result first, so
 *   a re-run, a crash mid-walk, a restored backup or a second Hub tick changes nothing: finished is `done` and stays so until the owner's re-run (not built, see the Milestone 986 entry).
 * - **The sweep** (the `savesphere-recognition-sweep` timer, every five minutes): one bounded step of (a) lost EXTRACTION jobs, an attachment of a type the extractor reads that has no extraction artifact and was stored
 *   more than ten minutes ago, which closes the 32-SS3 gap "no sweep re-queues a lost text-extraction job"; (b) lost RECOGNITION jobs, a marker whose pages have neither a result nor an active job (the same step the backfill
 *   takes, continuing forever); and (c) text whose source is no longer one of the item's live attachments (a trashed attachment), whose artifacts and passages are removed. Each part keeps its own cursor and starts a new pass
 *   an hour after the last one ended, so a file the extractor skips (an archive named `.pdf`) costs one job an hour, not one per run.
 * - **Vault items** are never looked at: the markers are joined to `items`, which a vault item is not in, and every enqueue refuses a vault id.
 */
export const BACKFILL_NAME = 'ocr-backfill';
export const SWEEP_EXTRACT_NAME = 'ocr-sweep-x';
export const SWEEP_RECOGNIZE_NAME = 'ocr-sweep-r';
/** Items a backfill step takes. */
export const BACKFILL_STEP_ITEMS = 25;
/** The pause between backfill steps (the throttle). */
export const BACKFILL_PAUSE_MS = 1_500;
/** The backfill waits while this many OCR jobs are already queued. */
export const BACKFILL_QUEUE_CEILING = 200;
/** One backfill run stops after this long and the next tick continues from the cursor (the queue's timeout for the kind is 10 minutes). */
export const BACKFILL_RUN_BUDGET_MS = 8 * 60_000;
/** The sweep's per-run limits. */
export const SWEEP_STEP_ITEMS = 40;
export const SWEEP_PRUNE_ROWS = 50;
/** A new sweep pass starts this long after the last one finished. */
export const SWEEP_PASS_DWELL_MS = 60 * 60_000;
/** An attachment stored more recently than this still has its first extraction job in flight. */
export const SWEEP_GRACE_MS = 10 * 60_000;

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'bmp', 'gif']);

export type BackfillState = 'idle' | 'running' | 'done' | 'failed';

export interface BackfillProgress { state: BackfillState; scanned: number; queued: number; cursor: string | null; startedAt: string | null; completedAt: string | null }

export interface StepResult { items: number; queued: number; done: boolean }

export interface CoverageSweepResult {
  state: 'scanned' | 'no-engine';
  extractionQueued: number;
  recognitionQueued: number;
  pruned: number;
}

export interface OcrCoverageDeps {
  ctx: SaveSphereContext;
  blobs: Pick<BlobStore, 'open'>;
  ocr: Pick<OcrEngineRegistry, 'select'>;
  /** The framework's queue entries (idempotent per attachment, source and page; a vault or unknown item throws). */
  enqueueImage(itemId: string, attachmentId: string): { id: string; created: boolean };
  enqueuePage(itemId: string, attachmentId: string, page: number): { id: string; created: boolean };
  /** The raw queue, for the lost extraction jobs. Without it the sweep's extraction part does nothing. */
  enqueue?: ((input: EnqueueInput) => { id: string; created: boolean }) | undefined;
  /** Whether the PDF rendering component is installed (a page recorded as "needs the rendering component" is only taken again when it is). */
  rendererAvailable(): boolean;
  auditBackfill(phase: 'started' | 'completed', detail: Record<string, string | number | boolean>, actor: SaveSphereActor): void;
  pauseMs?: number;
  stepItems?: number;
  queueCeiling?: number;
  budgetMs?: number;
  graceMs?: number;
  dwellMs?: number;
}

export interface OcrCoverage {
  /** The backfill's progress row. */
  progress(): BackfillProgress;
  /** One step: up to `stepItems` items past the cursor. Persists the cursor. */
  backfillStep(limit?: number): Promise<StepResult>;
  /** The `recognition.backfill` queue job in `backfill` mode: steps with pauses until done, aborted or out of time. */
  runBackfill(signal: AbortSignal): Promise<JobResult>;
  /** The `savesphere-recognition-backfill` timer's tick: queues the job when there is an engine and work left. */
  backfillTick(): Promise<{ state: 'no-engine' | 'done' | 'queued' | 'running' | 'no-queue'; progress: BackfillProgress }>;
  /** One bounded sweep run. */
  sweep(): Promise<CoverageSweepResult>;
  /** The pending pages of an item's source (the unit the steps queue). Exposed for the specs and the item view. */
  pendingFor(itemId: string, attachmentId: string): Promise<{ kind: 'image' | 'pdf'; pages: number[] } | undefined>;
}

interface AttachmentRow { id: string; item_id: string; blob_sha256: string; name: string; media_type: string; size: number }

const isImageSignature = (b: Buffer): boolean =>
  (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) || (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)
  || (b.length >= 2 && b[0] === 0x42 && b[1] === 0x4d) || (b.length >= 4 && b.toString('latin1', 0, 4) === 'GIF8');

/** The names and media types the extractor can read something from: a hint to choose candidates, never a decision (the extractor decides from the bytes). */
export function extractableHint(name: string, mediaType: string): boolean {
  const ext = extensionOf(name);
  const media = mediaType.toLowerCase();
  if (ext === 'pdf' || media === 'application/pdf' || IMAGE_EXTENSIONS.has(ext) || /^image\/(png|jpeg|bmp|gif)$/.test(media)) return true;
  return media.startsWith('text/') || ['md', 'markdown', 'txt', 'text', 'log', 'csv', 'tsv', 'html', 'htm', 'xhtml', 'eml', 'json', 'xml', 'yaml', 'yml'].includes(ext);
}

export function createOcrCoverage(deps: OcrCoverageDeps): OcrCoverage {
  const { ctx } = deps;
  const { db } = ctx;
  const actor: SaveSphereActor = { kind: 'system' };
  const pauseMs = deps.pauseMs ?? BACKFILL_PAUSE_MS;
  const stepItems = deps.stepItems ?? BACKFILL_STEP_ITEMS;
  const queueCeiling = deps.queueCeiling ?? BACKFILL_QUEUE_CEILING;
  const budgetMs = deps.budgetMs ?? BACKFILL_RUN_BUDGET_MS;
  const graceMs = deps.graceMs ?? SWEEP_GRACE_MS;
  const dwellMs = deps.dwellMs ?? SWEEP_PASS_DWELL_MS;

  // ---- the cursor table ------------------------------------------------------------------------------------------------------------------------------------------------

  interface CursorRow { name: string; state: BackfillState; cursor_item_id: string | null; scanned: number; queued: number; started_at: string | null; completed_at: string | null; updated_at: string }
  const cursorOf = (name: string): CursorRow | undefined => db.prepare('SELECT * FROM recognition_backfill WHERE name = ?').get(name) as CursorRow | undefined;
  function saveCursor(name: string, patch: Partial<Omit<CursorRow, 'name' | 'updated_at'>>): CursorRow {
    const now = iso(ctx.now());
    const current = cursorOf(name);
    const next: CursorRow = { name, state: 'idle', cursor_item_id: null, scanned: 0, queued: 0, started_at: null, completed_at: null, ...current, ...patch, updated_at: now };
    commit(ctx, () => {
      db.prepare(
        `INSERT INTO recognition_backfill(name, state, cursor_item_id, scanned, queued, started_at, completed_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET state = excluded.state, cursor_item_id = excluded.cursor_item_id, scanned = excluded.scanned, queued = excluded.queued, started_at = excluded.started_at, completed_at = excluded.completed_at, updated_at = excluded.updated_at`,
      ).run(name, next.state, next.cursor_item_id, next.scanned, next.queued, next.started_at, next.completed_at, now);
    });
    return next;
  }

  const progressOf = (row: CursorRow | undefined): BackfillProgress => ({
    state: row?.state ?? 'idle', scanned: Number(row?.scanned ?? 0), queued: Number(row?.queued ?? 0), cursor: row?.cursor_item_id ?? null, startedAt: row?.started_at ?? null, completedAt: row?.completed_at ?? null,
  });

  // ---- what is left for one attachment ---------------------------------------------------------------------------------------------------------------------------------

  function attachmentRow(itemId: string, attachmentId: string): AttachmentRow | undefined {
    return db.prepare(
      `SELECT a.id, a.item_id, a.blob_sha256, a.name, a.media_type, a.size FROM attachments a JOIN items i ON i.id = a.item_id
        WHERE a.id = ? AND a.item_id = ? AND a.trashed_at IS NULL AND i.trashed_at IS NULL`,
    ).get(attachmentId, itemId) as AttachmentRow | undefined;
  }

  /** Pages whose own result is a skipped "needs the rendering component". */
  function skippedForRenderer(itemId: string, source: string): Set<number> {
    const rows = db.prepare(
      `SELECT p.page AS page FROM recognition_pages p JOIN derived_artifacts a ON a.id = p.artifact_id
        WHERE a.item_id = ? AND a.source_sha256 = ? AND a.kind = ? AND p.state = 'skipped' AND p.reason = ?`,
    ).all(itemId, source, RECOGNIZED_TEXT_KIND, NEEDS_RENDERER_REASON) as unknown as Array<{ page: number }>;
    return new Set(rows.map((r) => Number(r.page)));
  }

  async function pendingOf(row: AttachmentRow): Promise<{ kind: 'image' | 'pdf'; pages: number[] } | undefined> {
    const source = row.blob_sha256;
    const hasExtraction = db.prepare("SELECT 1 AS x FROM derived_artifacts WHERE item_id = ? AND source_sha256 = ? AND kind = ? AND state = 'ok'").get(row.item_id, source, TEXT_EXTRACT_ARTIFACT_KIND) !== undefined;
    if (hasExtraction) {
      const expected = await expectedPdfPages(db, deps.blobs, row.item_id, source);
      let pages = pendingPages(db, row.item_id, source, expected);
      if (!deps.rendererAvailable()) {
        const skipped = skippedForRenderer(row.item_id, source);
        pages = pages.filter((page) => !skipped.has(page));
      }
      return { kind: 'pdf', pages };
    }
    const head = await readBlobBytes(deps.blobs, source, 16);
    if (head === undefined || !isImageSignature(head)) return undefined;
    return { kind: 'image', pages: pendingPages(db, row.item_id, source, [0]) };
  }

  /** Queues what is left for one attachment. Returns how many NEW jobs it queued. */
  async function queueFor(row: AttachmentRow): Promise<number> {
    // A guest never causes recognition by itself (PD-280); the owner can still ask.
    if (!attachmentAllowsAi(db, row.id, 'derive')) return 0;
    const pending = await pendingOf(row);
    if (pending === undefined || pending.pages.length === 0) return 0;
    let created = 0;
    try {
      if (pending.kind === 'image') { if (deps.enqueueImage(row.item_id, row.id).created) created += 1; } else {
        for (const page of pending.pages) if (deps.enqueuePage(row.item_id, row.id, page).created) created += 1;
      }
    } catch { /* a vault, trashed or unknown item: nothing to queue */ }
    return created;
  }

  // ---- the backfill ----------------------------------------------------------------------------------------------------------------------------------------------------

  const queuedOcrJobs = (): number => Number((db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE kind IN ('ocr.page', 'ocr.image') AND state = 'queued'").get() as { n: number }).n);

  /** The live attachments (never a vault item's: `items` has none) whose source carries an awaiting marker, for the items after `cursor`. */
  function markedAttachments(cursor: string | null, limit: number): { itemIds: string[]; rows: AttachmentRow[] } {
    const itemIds = (db.prepare(
      `SELECT DISTINCT d.item_id AS item_id FROM derived_artifacts d JOIN items i ON i.id = d.item_id
        WHERE d.kind = ? AND d.state = 'ok' AND i.trashed_at IS NULL AND (? IS NULL OR d.item_id > ?) ORDER BY d.item_id LIMIT ?`,
    ).all(AWAITING_RECOGNITION_KIND, cursor, cursor, limit) as unknown as Array<{ item_id: string }>).map((r) => r.item_id);
    if (itemIds.length === 0) return { itemIds, rows: [] };
    const rows = db.prepare(
      `SELECT a.id, a.item_id, a.blob_sha256, a.name, a.media_type, a.size FROM attachments a
        WHERE a.item_id IN (${itemIds.map(() => '?').join(', ')}) AND a.trashed_at IS NULL
          AND EXISTS (SELECT 1 FROM derived_artifacts d WHERE d.item_id = a.item_id AND d.source_sha256 = a.blob_sha256 AND d.kind = ?)
        ORDER BY a.item_id, a.created_at, a.id`,
    ).all(...itemIds, AWAITING_RECOGNITION_KIND) as unknown as AttachmentRow[];
    return { itemIds, rows };
  }

  async function backfillStep(limit = stepItems): Promise<StepResult> {
    const row = cursorOf(BACKFILL_NAME);
    const { itemIds, rows } = markedAttachments(row?.cursor_item_id ?? null, limit);
    let queued = 0;
    for (const attachment of rows) queued += await queueFor(attachment);
    const done = itemIds.length < limit;
    saveCursor(BACKFILL_NAME, {
      state: done ? 'done' : 'running', cursor_item_id: done ? null : itemIds[itemIds.length - 1] ?? null,
      scanned: Number(row?.scanned ?? 0) + itemIds.length, queued: Number(row?.queued ?? 0) + queued,
      started_at: row?.started_at ?? iso(ctx.now()), completed_at: done ? iso(ctx.now()) : null,
    });
    return { items: itemIds.length, queued, done };
  }

  async function runBackfill(signal: AbortSignal): Promise<JobResult> {
    const before = cursorOf(BACKFILL_NAME);
    if (before?.state === 'done') return { summary: 'The recognition backfill already finished.', data: { outcome: 'already-done', scanned: Number(before.scanned), queued: Number(before.queued) } };
    if ((await deps.ocr.select()) === undefined) return { summary: 'No text recognition engine is available, so nothing was queued.', data: { outcome: 'no-engine' } };
    if (before === undefined || before.state === 'idle' || before.state === 'failed') {
      saveCursor(BACKFILL_NAME, { state: 'running', started_at: iso(ctx.now()), completed_at: null, ...(before?.state === 'failed' ? {} : { scanned: 0, queued: 0, cursor_item_id: null }) });
      deps.auditBackfill('started', { mode: 'backfill', resumed: false }, actor);
    }
    const startedAt = ctx.now();
    let steps = 0;
    let done = false;
    while (!done) {
      if (signal.aborted) throw new Error('The recognition backfill was cancelled; it continues from its cursor.');
      // Throttle: while the OCR queue is deep the walk waits (a step queues at most a few hundred pages).
      while (queuedOcrJobs() >= queueCeiling) {
        if (signal.aborted || ctx.now() - startedAt >= budgetMs) break;
        await delay(pauseMs, undefined, { signal }).catch(() => undefined);
      }
      if (ctx.now() - startedAt >= budgetMs) break;
      if (queuedOcrJobs() >= queueCeiling) continue;
      done = (await backfillStep()).done;
      steps += 1;
      if (!done) await delay(pauseMs, undefined, { signal }).catch(() => undefined);
    }
    const after = progressOf(cursorOf(BACKFILL_NAME));
    if (done) deps.auditBackfill('completed', { mode: 'backfill', scanned: after.scanned, queued: after.queued }, actor);
    return { summary: done ? 'The recognition backfill finished.' : 'The recognition backfill paused and continues from its cursor.', data: { outcome: done ? 'done' : 'paused', steps, scanned: after.scanned, queued: after.queued } };
  }

  async function backfillTick(): ReturnType<OcrCoverage['backfillTick']> {
    const progress = progressOf(cursorOf(BACKFILL_NAME));
    if (progress.state === 'done') return { state: 'done', progress };
    if ((await deps.ocr.select()) === undefined) return { state: 'no-engine', progress };
    if (deps.enqueue === undefined) return { state: 'no-queue', progress };
    const queued = deps.enqueue({ kind: 'recognition.backfill', payload: { mode: 'backfill' }, idempotencyKey: 'recognition.backfill:backfill', priority: -2, maxAttempts: 1 });
    return { state: queued.created ? 'queued' : 'running', progress };
  }

  // ---- the sweep -------------------------------------------------------------------------------------------------------------------------------------------------------

  /** A pass of one part: true when the part should run now (a pass is in progress, or the last one ended long enough ago). */
  function dueNow(name: string): boolean {
    const row = cursorOf(name);
    if (row === undefined || row.state !== 'done') return true;
    return row.completed_at === null || ctx.now() - Date.parse(row.completed_at) >= dwellMs;
  }

  function advance(name: string, taken: number, limit: number, last: string | null): void {
    const row = cursorOf(name);
    const done = taken < limit;
    saveCursor(name, {
      state: done ? 'done' : 'running', cursor_item_id: done ? null : last, scanned: done ? 0 : Number(row?.scanned ?? 0) + taken,
      started_at: row?.state === 'running' ? row.started_at : iso(ctx.now()), completed_at: done ? iso(ctx.now()) : null,
    });
  }

  /** (a) Attachments the extractor reads, stored a while ago, with no extraction artifact and no recognition result: queue the extraction again. */
  function sweepExtraction(): number {
    if (deps.enqueue === undefined || !dueNow(SWEEP_EXTRACT_NAME)) return 0;
    const row = cursorOf(SWEEP_EXTRACT_NAME);
    const cursor = row?.state === 'running' ? row.cursor_item_id : null;
    const olderThan = iso(ctx.now() - graceMs);
    const rows = db.prepare(
      `SELECT a.id, a.item_id, a.blob_sha256, a.name, a.media_type, a.size FROM attachments a JOIN items i ON i.id = a.item_id
        WHERE a.trashed_at IS NULL AND i.trashed_at IS NULL AND a.created_at <= ? AND ((i.type = 'file' AND a.role = 'original') OR (i.type = 'note' AND a.role = 'attachment')) AND (? IS NULL OR a.id > ?)
          AND NOT EXISTS (SELECT 1 FROM derived_artifacts d WHERE d.item_id = a.item_id AND d.source_sha256 = a.blob_sha256 AND d.kind IN (?, ?, ?))
        ORDER BY a.id LIMIT ?`,
    ).all(olderThan, cursor, cursor, TEXT_EXTRACT_ARTIFACT_KIND, RECOGNIZED_TEXT_KIND, AWAITING_RECOGNITION_KIND, SWEEP_STEP_ITEMS) as unknown as AttachmentRow[];
    let queued = 0;
    for (const attachment of rows) {
      if (!extractableHint(attachment.name, attachment.media_type)) continue;
      try { if (deps.enqueue(extractTextJob(attachment.id)).created) queued += 1; } catch { /* the queue refused: the next pass tries again */ }
    }
    advance(SWEEP_EXTRACT_NAME, rows.length, SWEEP_STEP_ITEMS, rows[rows.length - 1]?.id ?? null);
    return queued;
  }

  /** (b) Markers whose pages have neither a result nor a job. */
  async function sweepRecognition(): Promise<number> {
    if (!dueNow(SWEEP_RECOGNIZE_NAME)) return 0;
    const row = cursorOf(SWEEP_RECOGNIZE_NAME);
    const cursor = row?.state === 'running' ? row.cursor_item_id : null;
    const { itemIds, rows } = markedAttachments(cursor, SWEEP_STEP_ITEMS);
    let queued = 0;
    for (const attachment of rows) queued += await queueFor(attachment);
    advance(SWEEP_RECOGNIZE_NAME, itemIds.length, SWEEP_STEP_ITEMS, itemIds[itemIds.length - 1] ?? null);
    return queued;
  }

  /** (c) Text of a source that is no longer a live attachment of its (live) item: the artifacts, their passages and blob references go. */
  function pruneOrphans(): number {
    const orphans = db.prepare(
      `SELECT d.id AS id, d.item_id AS item_id, d.output_sha256 AS output_sha256 FROM derived_artifacts d JOIN items i ON i.id = d.item_id
        WHERE d.kind IN (?, ?, ?, ?) AND i.trashed_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.item_id = d.item_id AND a.blob_sha256 = d.source_sha256 AND a.trashed_at IS NULL)
        LIMIT ?`,
    ).all(TEXT_EXTRACT_ARTIFACT_KIND, RECOGNIZED_TEXT_KIND, AWAITING_RECOGNITION_KIND, RECOVERED_INK_KIND, SWEEP_PRUNE_ROWS) as unknown as Array<{ id: string; item_id: string; output_sha256: string | null }>;
    if (orphans.length === 0) return 0;
    commit(ctx, () => {
      const at = ctx.now();
      for (const orphan of orphans) {
        deleteDerivedPassages(db, orphan.item_id, orphan.id);
        if (orphan.output_sha256 !== null) removeBlobRef(db, { sha256: orphan.output_sha256, ownerKind: 'derived-artifact', ownerId: orphan.id, now: at });
        db.prepare('DELETE FROM derived_artifacts WHERE id = ?').run(orphan.id);
      }
    });
    return orphans.length;
  }

  async function sweep(): Promise<CoverageSweepResult> {
    const pruned = pruneOrphans();
    const extractionQueued = sweepExtraction();
    if ((await deps.ocr.select()) === undefined) return { state: 'no-engine', extractionQueued, recognitionQueued: 0, pruned };
    return { state: 'scanned', extractionQueued, recognitionQueued: await sweepRecognition(), pruned };
  }

  async function pendingFor(itemId: string, attachmentId: string): ReturnType<OcrCoverage['pendingFor']> {
    const row = attachmentRow(itemId, attachmentId);
    return row === undefined ? undefined : pendingOf(row);
  }

  return { progress: () => progressOf(cursorOf(BACKFILL_NAME)), backfillStep, runBackfill, backfillTick, sweep, pendingFor };
}
