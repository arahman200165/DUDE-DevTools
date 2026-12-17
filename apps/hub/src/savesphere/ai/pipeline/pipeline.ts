import { createHash } from 'node:crypto';
import type { NewNotification } from '../../../notifications/store.js';
import type { BlobStore } from '../../../blobs/blob-store.js';
import type { JobResult } from '../../../queue/job-kinds.js';
import type { EnqueueInput } from '../../../queue/job-queue.js';
import { commit, iso } from '../../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../../context.js';
import type { AiTask } from '@dude-devtools/savesphere-ai';
import type { AiAudit } from '../ai-audit.js';
import type { HubAi } from '../index.js';
import { createAiArtifacts } from './artifacts.js';
import type { AiArtifactView, AiArtifacts } from './artifacts.js';
import { AiJobFailure, failureOf, lastErrorCode } from './failures.js';
import { AI_ARTIFACT_KINDS, AI_JOB_KINDS, AI_JOB_MAX_ATTEMPTS, AI_KIND_ARTIFACT, AI_KIND_CONCURRENCY, AI_KIND_TASK, isAiJobKind } from './job-kinds.js';
import type { AiJobKind, AiPipelineCode } from './job-kinds.js';
import { createAiProcessorRegistry } from './processor-registry.js';
import { defaultAiProcessors } from './processors.js';
import type { AiProcessor, AiProcessorRegistry, AiTarget } from './processor-registry.js';
import { artifactSourceHash, contentHashOfItem, createAiSource, defaultRecordingTargets, defaultTextTargets, eligibleItem } from './source.js';
import type { AiSource } from './source.js';

/** The refusals a cloud recognition job can end with (the slot's and the broker's; the item-level `vault` and `never-cloud` end the job `skipped`, not `refused`). */
export type CloudJobRefusal = 'no-provider' | 'page-cap' | 'unsupported-kind' | 'spend-cap';

/**
 * The AI processing pipeline (32-SS5, Milestone 1027; PD-254, PD-263, PD-264): the one place that knows the six AI queue kinds, the processors and their versions, the triggers' enqueue rules, the lazy backfill and the
 * sweep, the queue-depth alarm and the status behind the Processing panel. It EXTENDS the SS3/SS4 machinery (the durable queue and its idempotency keys, the `derived_artifacts` table, the derived passages, the cursor table
 * of the recognition backfill) and adds no table.
 *
 * - **Enqueue** (`enqueueTarget`): the task must be ON in the owner's AI settings, the item must exist, be live and not be the vault, and a processor must be active for the kind (a fail-closed stub is not, unless the
 *   caller says `explicit`). The queue idempotency key is (item, block or attachment id; content hash; processor name and version), so the same work is never queued twice while it waits or runs.
 * - **Run** (`runJob`, the queue handler's body): re-checks everything (the task may have been switched off since, `cancelled: task-disabled`; the item may be gone or in the trash; the processor or the content may have moved
 *   on, `cancelled: superseded` or `stale-input`, because the backfill and the triggers queue the current work), then hands the processor the capped source readers, the broker and the artifact writer. A broker `AiError` becomes the
 *   closed code (a transient one is retried with the queue's backoff, the rest end the job `failed`).
 * - **Pause.** The owner's global pause is the AI settings `paused` flag: `mayClaim` (the queue runner's claim filter) holds every AI kind back while it is set, so the work stays queued and resumes by itself.
 * - **Backfill and sweep** (`backfillTick`, `sweep`): the lazy rebuild. They walk in bounded, cursor-resumable steps (the recognition cursor table, names `ai-bf:*`), yield while the Hub is busy or the AI queue is deep,
 *   and never act for a kind with a stub processor.
 */
export const BACKFILL_STEP_ITEMS = 25;
export const BACKFILL_STEPS_PER_TICK = 10;
/** The backfill waits while this many AI jobs are already queued. */
export const AI_QUEUE_CEILING = 200;
/** The queue-depth alarm: this many queued AI jobs raises one Hub notification a day. */
export const AI_QUEUE_ALARM_THRESHOLD = 1000;
/** A finished backfill walks again this long after it finished (it skips what is current, so it only finds lost work). */
export const BACKFILL_PASS_DWELL_MS = 60 * 60_000;
export const SWEEP_STEP_ROWS = 50;
/** Hub busy: this many non-AI jobs running, or queued. */
export const HUB_BUSY_RUNNING = 2;
export const HUB_BUSY_QUEUED = 50;
const ALARM_CHECK_MS = 60_000;

export interface AiJobPayload {
  itemId: string;
  contentHash: string;
  /** `name@version` of the processor that was active when the job was queued. */
  processor: string;
  blockId?: string;
  attachmentId?: string;
  /** `ai.recognize-cloud` only (Milestone 1031). */
  page?: number;
  mode?: 'vision-ocr' | 'handwriting';
}

export type EnqueueSkipReason = 'task-disabled' | 'not-eligible' | 'engine-missing' | 'unknown-kind';
export type EnqueueOutcome = { state: 'queued'; id: string; created: boolean } | { state: 'skipped'; reason: EnqueueSkipReason };

export interface BackfillKindResult {
  kind: AiJobKind;
  state: 'idle' | 'running' | 'done' | 'skipped' | 'yielded';
  reason?: string;
  scanned: number;
  queued: number;
}

export interface AiKindStatus {
  kind: AiJobKind;
  task: AiTask;
  taskState: 'enabled' | 'disabled' | 'paused';
  engine: 'ready' | 'missing';
  processor: string | null;
  concurrency: number;
  queued: number;
  running: number;
  failed: number;
  lastError: { code: AiPipelineCode; at: string } | null;
  /** `ai.recognize-cloud` only: pages whose latest job ended `refused` (a cap or no provider), with the most recent closed code. */
  refused?: { count: number; code: CloudJobRefusal; at: string } | null;
  backfill: { state: 'idle' | 'running' | 'done' | 'failed'; scanned: number; queued: number; startedAt: string | null; completedAt: string | null } | null;
}

export interface AiProcessingStatus {
  paused: boolean;
  hubBusy: boolean;
  queued: number;
  alarm: { threshold: number; active: boolean };
  kinds: AiKindStatus[];
  provenance: Array<{ kind: string; processor: string; version: string; ok: number; failed: number }>;
}

export interface AiPipelineDeps {
  ctx: SaveSphereContext;
  ai: Pick<HubAi, 'broker' | 'settings'>;
  audit: AiAudit;
  /** The durable queue's enqueue and its owner cancel (the Hub's `QueueRuntime`). */
  enqueue: (input: EnqueueInput) => { id: string; created: boolean };
  cancelQueued: (kinds: readonly string[], options?: { idempotencyKeyPrefix?: string }) => number;
  blobs?: Pick<BlobStore, 'put' | 'open'>;
  processors?: AiProcessorRegistry;
  /** Whether the Hub is busy with other work (sync, capture, imports); the default reads the queue. */
  hubBusy?: () => boolean;
  /** Spec seams. */
  limits?: { stepItems?: number; stepsPerTick?: number; queueCeiling?: number; alarmThreshold?: number; dwellMs?: number; sweepRows?: number };
}

export interface AiPipeline {
  readonly processors: AiProcessorRegistry;
  readonly artifacts: AiArtifacts;
  /** Registers the active processor of a kind (replacing the fail-closed stub). See `processor-registry.ts` for the contract a later milestone follows. */
  registerAiProcessor(processor: AiProcessor): void;
  /** The queue runner's claim filter: false for an AI kind while the global pause is set. */
  mayClaim(kind: string): boolean;
  enqueueTarget(kind: AiJobKind, target: AiTarget, options?: { runAfter?: number; priority?: number; explicit?: boolean }): EnqueueOutcome;
  /** Enqueues every unit of work the active processor of `kind` has for an item (the default: the item's text, or one per audio or video attachment). Returns the outcomes; nothing for an item with no work. */
  enqueueItem(kind: AiJobKind, itemId: string, options?: { runAfter?: number; priority?: number }): EnqueueOutcome[];
  /** Cancels the QUEUED jobs of one kind of one item (the debounce's "replace the pending one"). */
  supersedePending(kind: AiJobKind, itemId: string): number;
  runJob(kind: AiJobKind, payload: unknown, attempt: number, signal: AbortSignal): Promise<JobResult>;
  backfillTick(): Promise<{ results: BackfillKindResult[]; alarm: boolean }>;
  sweep(): { removed: number; cancelled: number };
  status(): AiProcessingStatus;
  pause(actor: SaveSphereActor): { paused: true };
  resume(actor: SaveSphereActor): { paused: false };
  /** Removes the queued jobs of a kind and, when an engine bound `bindCancelRunning`, stops its running one; returns how many. */
  cancelKind(kind: AiJobKind, actor: SaveSphereActor): { cancelled: number };
  derivedOf(itemId: string): Promise<AiArtifactView[]>;
  /** The Hub notification port, bound once the server exists (`app.hubNotifications.notify`). Until then the alarm only shows in the status. */
  bindNotifier(notify: (input: NewNotification) => void): void;
  /** Milestone 1030: a kind's RUNNING job can be cancelled by an engine that owns child processes (the transcription sidecar); `cancelKind` calls it and counts what it stopped. */
  bindCancelRunning(cancel: (kind: AiJobKind) => boolean): void;
  /** One alarm check (also run by the backfill tick and, at most once a minute, by every enqueue). */
  checkAlarm(): boolean;
}

const HEX64 = /^[0-9a-f]{64}$/u;

/** Validates a job payload; anything else is a permanent `malformed-job` (a hostile or corrupt row must never reach a processor). */
export function parseAiJobPayload(kind: AiJobKind, value: unknown): AiJobPayload {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new AiJobFailure('malformed-job');
  const p = value as Record<string, unknown>;
  const text = (name: string, max: number): string | undefined => {
    const v = p[name];
    if (v === undefined) return undefined;
    if (typeof v !== 'string' || v.length === 0 || v.length > max) throw new AiJobFailure('malformed-job');
    return v;
  };
  const itemId = text('itemId', 64);
  const contentHash = text('contentHash', 64);
  const processor = text('processor', 97);
  const blockId = text('blockId', 64);
  const attachmentId = text('attachmentId', 64);
  const page = p['page'];
  const mode = p['mode'];
  if (kind === 'ai.recognize-cloud') {
    if (attachmentId === undefined || typeof page !== 'number' || !Number.isInteger(page) || page < 0 || page > 5_000) throw new AiJobFailure('malformed-job');
    if (mode !== undefined && mode !== 'vision-ocr' && mode !== 'handwriting') throw new AiJobFailure('malformed-job');
  }
  if (itemId === undefined || contentHash === undefined || !HEX64.test(contentHash) || processor === undefined) throw new AiJobFailure('malformed-job');
  if (kind === 'ai.transcribe' && attachmentId === undefined) throw new AiJobFailure('malformed-job');
  return {
    itemId, contentHash, processor, ...(blockId === undefined ? {} : { blockId }), ...(attachmentId === undefined ? {} : { attachmentId }),
    ...(kind === 'ai.recognize-cloud' ? { page: page as number, ...(mode === 'handwriting' ? { mode } : {}) } : {}),
  };
}

/** The queue idempotency key: (item, block or attachment id; content hash; processor name and version). */
export const aiJobKey = (kind: AiJobKind, job: AiJobPayload): string =>
  `${kind}:${job.blockId ?? job.attachmentId ?? job.itemId}${job.page === undefined ? '' : `:p${job.page}${job.mode === 'handwriting' ? 'h' : ''}`}:${job.contentHash}:${job.processor}`;

/** The cursor-row name of one kind's backfill for one processor identity (at most 32 characters: the identity is hashed, so a version bump is a new walk). */
export const backfillName = (kind: AiJobKind, identity: string): string => `ai-bf:${kind.slice(3)}:${createHash('sha256').update(identity).digest('hex').slice(0, 8)}`;

/** The deterministic failures worth recording so the work is not retried until the processor version changes. */
const RECORDED_FAILURES: ReadonlySet<AiPipelineCode> = new Set<AiPipelineCode>(['input-too-large', 'provider-refused', 'invalid-response', 'needs-audio-extraction', 'too-large']);



interface CursorRow { name: string; state: 'idle' | 'running' | 'done' | 'failed'; cursor_item_id: string | null; scanned: number; queued: number; started_at: string | null; completed_at: string | null }

export function createAiPipeline(deps: AiPipelineDeps): AiPipeline {
  const { ctx, ai } = deps;
  const { db } = ctx;
  const processors = deps.processors ?? createAiProcessorRegistry(defaultAiProcessors());
  const artifacts = createAiArtifacts(ctx, { ...(deps.blobs === undefined ? {} : { blobs: deps.blobs }) });
  const source: AiSource = createAiSource(db);
  const stepItems = deps.limits?.stepItems ?? BACKFILL_STEP_ITEMS;
  const stepsPerTick = deps.limits?.stepsPerTick ?? BACKFILL_STEPS_PER_TICK;
  const queueCeiling = deps.limits?.queueCeiling ?? AI_QUEUE_CEILING;
  const alarmThreshold = deps.limits?.alarmThreshold ?? AI_QUEUE_ALARM_THRESHOLD;
  const dwellMs = deps.limits?.dwellMs ?? BACKFILL_PASS_DWELL_MS;
  const sweepRows = deps.limits?.sweepRows ?? SWEEP_STEP_ROWS;
  const kindList = AI_JOB_KINDS.map((k) => `'${k}'`).join(', ');
  const artifactKindList = AI_ARTIFACT_KINDS.map((k) => `'${k}'`).join(', ');
  let notifier: ((input: NewNotification) => void) | undefined;
  let cancelRunning: ((kind: AiJobKind) => boolean) | undefined;
  let lastAlarmCheck = -Infinity;

  const taskEnabled = (kind: AiJobKind): boolean => ai.settings.get().tasks[AI_KIND_TASK[kind]].enabled;

  // ---- the Hub-busy signal and the queue depth -----------------------------------------------------------------------------------------------------------------------

  const queuedAi = (): number => Number((db.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE state = 'queued' AND kind IN (${kindList})`).get() as { n: number | bigint }).n);
  /** The default busy signal: other work (capture, import, extraction, recognition, mail) is running or deep in the queue, so AI work yields. */
  const defaultBusy = (): boolean => {
    const row = db.prepare(`SELECT SUM(state = 'running') AS running, SUM(state = 'queued') AS queued FROM jobs WHERE kind NOT IN (${kindList}) AND kind NOT LIKE 'blobs.%' AND kind <> 'uploads.expire'`).get() as { running: number | bigint | null; queued: number | bigint | null };
    return Number(row.running ?? 0) >= HUB_BUSY_RUNNING || Number(row.queued ?? 0) >= HUB_BUSY_QUEUED;
  };
  const hubBusy = deps.hubBusy ?? defaultBusy;

  // ---- enqueue ----------------------------------------------------------------------------------------------------------------------------------------------------------

  function checkAlarm(): boolean {
    const depth = queuedAi();
    if (depth < alarmThreshold) return false;
    const day = new Date(ctx.now()).toISOString().slice(0, 10);
    try {
      notifier?.({
        sourceKey: `ai-backlog:${day}`, kind: 'ai-backlog', severity: 'warning', title: 'AI work is piling up',
        body: `${depth} AI jobs are waiting. They run in the background when the Hub is not busy; open the Processing panel to pause or cancel them.`,
      });
    } catch { /* a notification failure never changes the queue */ }
    return true;
  }

  function enqueueTarget(kind: AiJobKind, target: AiTarget, options: { runAfter?: number; priority?: number; explicit?: boolean } = {}): EnqueueOutcome {
    if (!isAiJobKind(kind)) return { state: 'skipped', reason: 'unknown-kind' };
    if (!taskEnabled(kind)) return { state: 'skipped', reason: 'task-disabled' };
    if (!eligibleItem(db, target.itemId)) return { state: 'skipped', reason: 'not-eligible' };
    const processor = processors.get(kind);
    if (processor === undefined || (processor.stub === true && options.explicit !== true)) return { state: 'skipped', reason: 'engine-missing' };
    const payload: AiJobPayload = {
      itemId: target.itemId, contentHash: target.contentHash, processor: `${processor.name}@${processor.version}`,
      ...(target.blockId === undefined ? {} : { blockId: target.blockId }), ...(target.attachmentId === undefined ? {} : { attachmentId: target.attachmentId }),
      ...(target.page === undefined ? {} : { page: target.page }), ...(target.mode === 'handwriting' ? { mode: target.mode } : {}),
    };
    const queued = deps.enqueue({
      kind, payload, idempotencyKey: aiJobKey(kind, payload), priority: options.priority ?? -3, maxAttempts: AI_JOB_MAX_ATTEMPTS,
      ...(options.runAfter === undefined ? {} : { runAfter: options.runAfter }),
    });
    if (queued.created && ctx.now() - lastAlarmCheck >= ALARM_CHECK_MS) { lastAlarmCheck = ctx.now(); checkAlarm(); }
    return { state: 'queued', id: queued.id, created: queued.created };
  }

  function enqueueItem(kind: AiJobKind, itemId: string, options: { runAfter?: number; priority?: number } = {}): EnqueueOutcome[] {
    const processor = processors.get(kind);
    if (processor === undefined || processor.stub === true || !taskEnabled(kind)) return [{ state: 'skipped', reason: processor === undefined || processor.stub === true ? 'engine-missing' : 'task-disabled' }];
    return targetsOf(processor, itemId).map((target) => enqueueTarget(kind, target, options));
  }

  const supersedePending = (kind: AiJobKind, itemId: string): number => deps.cancelQueued([kind], { idempotencyKeyPrefix: `${kind}:${itemId}:` });

  // ---- a job ---------------------------------------------------------------------------------------------------------------------------------------------------------------

  const cancelled = (reason: string, kind: AiJobKind): JobResult => ({ summary: `cancelled: ${reason}`, data: { outcome: 'cancelled', reason, kind } });
  const skippedResult = (reason: string, kind: AiJobKind): JobResult => ({ summary: `skipped: ${reason}`, data: { outcome: 'skipped', reason, kind } });

  function stillCurrent(job: AiJobPayload): boolean {
    if (job.attachmentId !== undefined) {
      const attachment = source.attachment(job.itemId, job.attachmentId);
      return attachment !== undefined && attachment.sha256 === job.contentHash;
    }
    if (job.blockId !== undefined) {
      const row = db.prepare('SELECT hash FROM doc_blocks WHERE item_id = ? AND block_id = ? ORDER BY ordinal LIMIT 1').get(job.itemId, job.blockId) as { hash: string } | undefined;
      return row !== undefined && row.hash === job.contentHash;
    }
    return contentHashOfItem(db, job.itemId) === job.contentHash;
  }

  function isCurrent(processor: AiProcessor, target: AiTarget): boolean {
    if (processor.isCurrent !== undefined) return processor.isCurrent(db, target);
    const artifactKind = AI_KIND_ARTIFACT[processor.kind];
    if (artifactKind === null) return false;
    return db.prepare('SELECT 1 AS x FROM derived_artifacts WHERE item_id = ? AND source_sha256 = ? AND processor = ? AND processor_version = ? AND kind = ?')
      .get(target.itemId, artifactSourceHash(target), processor.name, processor.version, artifactKind) !== undefined;
  }

  async function runJob(kind: AiJobKind, payload: unknown, _attempt: number, signal: AbortSignal): Promise<JobResult> {
    if (signal.aborted) throw new Error('The AI job was cancelled.');
    const job = parseAiJobPayload(kind, payload);
    if (!taskEnabled(kind)) return cancelled('task-disabled', kind);
    if (!eligibleItem(db, job.itemId)) return skippedResult('item-unavailable', kind);
    const processor = processors.get(kind);
    if (processor === undefined) throw new AiJobFailure('engine-missing');
    if (`${processor.name}@${processor.version}` !== job.processor) return cancelled('superseded', kind);
    // An item-level job (organize, summarize, the debounced embed) is about the item's CURRENT text: the hash in its payload is the one at enqueue time, which the materializer may not have caught up with yet, so the job
    // takes the current hash. A block or recording job is about specific bytes: when they moved on, it is `stale-input` and the trigger or the backfill queues the current one.
    const itemLevel = job.blockId === undefined && job.attachmentId === undefined;
    const target: AiTarget = { itemId: job.itemId, contentHash: itemLevel ? contentHashOfItem(db, job.itemId) : job.contentHash, ...(job.blockId === undefined ? {} : { blockId: job.blockId }), ...(job.attachmentId === undefined ? {} : { attachmentId: job.attachmentId }), ...(job.page === undefined ? {} : { page: job.page }), ...(job.mode === undefined ? {} : { mode: job.mode }) };
    try {
      if (processor.stub !== true) {
        if (!itemLevel && !stillCurrent(job)) return cancelled('stale-input', kind);
        if (isCurrent(processor, target)) return { summary: 'This work is already done by this processor version.', data: { outcome: 'unchanged', kind } };
      }
      const outcome = await processor.run({ kind, target, signal, now: ctx.now, ai: { broker: ai.broker }, source, artifacts, processor: { name: processor.name, version: processor.version }, db });
      if (outcome.outcome === 'recorded') return { summary: outcome.summary ?? 'Recorded the result.', data: { outcome: 'recorded', kind, artifactId: outcome.artifactId } };
      if (outcome.outcome === 'unchanged') return { summary: outcome.summary ?? 'Nothing changed.', data: { outcome: 'unchanged', kind } };
      if (outcome.outcome === 'refused') return { summary: outcome.summary ?? `cloud recognition refused: ${outcome.code}`, data: { outcome: 'refused', reason: outcome.code, kind } };
      return { summary: outcome.summary ?? `Skipped: ${outcome.reason}.`, data: { outcome: 'skipped', reason: outcome.reason, kind } };
    } catch (error) {
      if (signal.aborted) throw error;
      const failure = failureOf(error);
      const artifactKind = AI_KIND_ARTIFACT[kind];
      if (failure instanceof AiJobFailure && processor.stub !== true && artifactKind !== null && RECORDED_FAILURES.has(failure.code)) {
        try { artifacts.recordFailure({ target, kind: artifactKind, processor: { name: processor.name, version: processor.version }, code: failure.code }); } catch { /* recording never changes the failure */ }
      }
      throw failure;
    }
  }

  const targetsOf = (processor: AiProcessor, itemId: string): AiTarget[] =>
    processor.targets !== undefined ? processor.targets(db, itemId) : processor.kind === 'ai.transcribe' ? defaultRecordingTargets(db, itemId) : defaultTextTargets(db, itemId);

  // ---- the backfill ------------------------------------------------------------------------------------------------------------------------------------------------------

  const cursorOf = (name: string): CursorRow | undefined => db.prepare('SELECT name, state, cursor_item_id, scanned, queued, started_at, completed_at FROM recognition_backfill WHERE name = ?').get(name) as CursorRow | undefined;
  function saveCursor(name: string, patch: Partial<Omit<CursorRow, 'name'>>): void {
    const now = iso(ctx.now());
    const next: CursorRow = { name, state: 'idle', cursor_item_id: null, scanned: 0, queued: 0, started_at: null, completed_at: null, ...cursorOf(name), ...patch };
    commit(ctx, () => {
      db.prepare(
        `INSERT INTO recognition_backfill(name, state, cursor_item_id, scanned, queued, started_at, completed_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET state = excluded.state, cursor_item_id = excluded.cursor_item_id, scanned = excluded.scanned, queued = excluded.queued, started_at = excluded.started_at, completed_at = excluded.completed_at, updated_at = excluded.updated_at`,
      ).run(name, next.state, next.cursor_item_id, next.scanned, next.queued, next.started_at, next.completed_at, now);
    });
  }

  function backfillKind(kind: AiJobKind): BackfillKindResult {
    const base = { kind, scanned: 0, queued: 0 };
    const processor = processors.get(kind);
    if (!taskEnabled(kind)) return { ...base, state: 'skipped', reason: 'task-disabled' };
    if (processor === undefined || processor.stub === true) return { ...base, state: 'skipped', reason: 'engine-missing' };
    const name = backfillName(kind, `${processor.name}@${processor.version}`);
    let row = cursorOf(name);
    if (row?.state === 'done') {
      // A finished walk starts again after the dwell: it skips what is current, so it only finds work that was lost (a restored backup, a dropped job).
      if (row.completed_at !== null && ctx.now() - Date.parse(row.completed_at) < dwellMs) return { ...base, state: 'done', scanned: Number(row.scanned), queued: Number(row.queued) };
      saveCursor(name, { state: 'running', cursor_item_id: null, scanned: 0, queued: 0, started_at: iso(ctx.now()), completed_at: null });
      row = cursorOf(name);
    }
    if (row === undefined || row.state === 'idle' || row.state === 'failed') {
      saveCursor(name, { state: 'running', started_at: iso(ctx.now()), completed_at: null, ...(row === undefined ? { scanned: 0, queued: 0, cursor_item_id: null } : {}) });
    }
    let scanned = 0;
    let queued = 0;
    for (let step = 0; step < stepsPerTick; step += 1) {
      if (hubBusy()) return { kind, state: 'yielded', reason: 'hub-busy', scanned, queued };
      if (queuedAi() >= queueCeiling) return { kind, state: 'yielded', reason: 'queue-full', scanned, queued };
      const current = cursorOf(name)!;
      const ids = (db.prepare('SELECT id FROM items WHERE trashed_at IS NULL AND (? IS NULL OR id > ?) ORDER BY id LIMIT ?').all(current.cursor_item_id, current.cursor_item_id, stepItems) as Array<{ id: string }>).map((r) => r.id);
      let made = 0;
      for (const itemId of ids) {
        for (const target of targetsOf(processor, itemId)) {
          if (isCurrent(processor, target)) continue;
          const outcome = enqueueTarget(kind, target);
          if (outcome.state === 'queued' && outcome.created) made += 1;
        }
      }
      const done = ids.length < stepItems;
      saveCursor(name, {
        state: done ? 'done' : 'running', cursor_item_id: done ? null : ids[ids.length - 1] ?? null, scanned: Number(current.scanned) + ids.length, queued: Number(current.queued) + made,
        started_at: current.started_at ?? iso(ctx.now()), completed_at: done ? iso(ctx.now()) : null,
      });
      scanned += ids.length;
      queued += made;
      if (done) return { kind, state: 'done', scanned, queued };
    }
    return { kind, state: 'running', scanned, queued };
  }

  function backfillTick(): Promise<{ results: BackfillKindResult[]; alarm: boolean }> {
    const results = AI_JOB_KINDS.map((kind) => backfillKind(kind));
    return Promise.resolve({ results, alarm: checkAlarm() });
  }

  // ---- the sweep ---------------------------------------------------------------------------------------------------------------------------------------------------------

  function sweep(): { removed: number; cancelled: number } {
    let removed = 0;
    // 1. Artifacts of an item that is in the trash or is a vault id (a vault item has no `items` row, so the join finds only the trash; the vault id test is the structural backstop).
    const stale = db.prepare(
      `SELECT d.id AS id FROM derived_artifacts d LEFT JOIN items i ON i.id = d.item_id
        WHERE d.kind IN (${artifactKindList}) AND (i.id IS NULL OR i.trashed_at IS NOT NULL OR EXISTS (SELECT 1 FROM vault_items v WHERE v.id = d.item_id)) LIMIT ?`,
    ).all(sweepRows) as Array<{ id: string }>;
    for (const row of stale) if (artifacts.remove(row.id)) removed += 1;
    // 2. Transcripts whose recording is no longer one of the item's live attachments.
    const orphans = db.prepare(
      `SELECT d.id AS id FROM derived_artifacts d WHERE d.kind = 'transcript' AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.item_id = d.item_id AND a.blob_sha256 = d.source_sha256 AND a.trashed_at IS NULL) LIMIT ?`,
    ).all(sweepRows) as Array<{ id: string }>;
    for (const row of orphans) if (artifacts.remove(row.id)) removed += 1;
    // 3. Queued work of a task the owner has switched off is cancelled now rather than skipped one job at a time.
    const off = AI_JOB_KINDS.filter((kind) => !taskEnabled(kind));
    return { removed, cancelled: off.length === 0 ? 0 : deps.cancelQueued(off) };
  }

  // ---- status ------------------------------------------------------------------------------------------------------------------------------------------------------------

  function status(): AiProcessingStatus {
    const s = ai.settings.get();
    const counts = new Map<string, { queued: number; running: number; failed: number }>();
    for (const row of db.prepare(`SELECT kind, state, COUNT(*) AS n FROM jobs WHERE kind IN (${kindList}) GROUP BY kind, state`).all() as unknown as Array<{ kind: string; state: string; n: number | bigint }>) {
      const entry = counts.get(row.kind) ?? { queued: 0, running: 0, failed: 0 };
      if (row.state === 'queued') entry.queued += Number(row.n);
      else if (row.state === 'running') entry.running += Number(row.n);
      else if (row.state === 'failed' || row.state === 'dead') entry.failed += Number(row.n);
      counts.set(row.kind, entry);
    }
    /** Cloud recognition pages whose LATEST job ended `refused` (a later job for the same page, a retry after the owner raised a cap, supersedes it). */
    const refusedRows = db.prepare(
      `SELECT json_extract(j.result_json, '$.data.reason') AS code, j.finished_at AS at FROM jobs j
        WHERE j.kind = 'ai.recognize-cloud' AND j.state = 'succeeded' AND json_extract(j.result_json, '$.data.outcome') = 'refused'
          AND NOT EXISTS (SELECT 1 FROM jobs n WHERE n.kind = j.kind AND n.idempotency_key = j.idempotency_key AND n.rowid > j.rowid)
        ORDER BY j.finished_at DESC, j.rowid DESC`,
    ).all() as unknown as Array<{ code: string | null; at: number | bigint | null }>;
    const refusedOf = (): AiKindStatus['refused'] => {
      const latest = refusedRows[0];
      const code = latest?.code;
      if (latest === undefined || (code !== 'no-provider' && code !== 'page-cap' && code !== 'unsupported-kind' && code !== 'spend-cap')) return refusedRows.length === 0 ? null : { count: refusedRows.length, code: 'no-provider', at: iso(ctx.now()) };
      return { count: refusedRows.length, code, at: iso(Number(latest.at ?? ctx.now())) };
    };
    const kinds: AiKindStatus[] = AI_JOB_KINDS.map((kind) => {
      const task = AI_KIND_TASK[kind];
      const processor = processors.get(kind);
      const c = counts.get(kind) ?? { queued: 0, running: 0, failed: 0 };
      const errRow = db.prepare("SELECT last_error, updated_at FROM jobs WHERE kind = ? AND last_error IS NOT NULL AND state IN ('failed', 'dead', 'queued') ORDER BY updated_at DESC, rowid DESC LIMIT 1").get(kind) as { last_error: string; updated_at: number | bigint } | undefined;
      const code = lastErrorCode(errRow?.last_error);
      const cursor = processor === undefined || processor.stub === true ? undefined : cursorOf(backfillName(kind, `${processor.name}@${processor.version}`));
      return {
        kind, task, taskState: !s.tasks[task].enabled ? 'disabled' : s.paused ? 'paused' : 'enabled',
        engine: processor === undefined || processor.stub === true ? 'missing' : 'ready',
        processor: processor === undefined ? null : `${processor.name}@${processor.version}`,
        concurrency: AI_KIND_CONCURRENCY[kind], queued: c.queued, running: c.running, failed: c.failed,
        lastError: errRow === undefined || code === null ? null : { code, at: iso(Number(errRow.updated_at)) },
        ...(kind === 'ai.recognize-cloud' ? { refused: refusedOf() } : {}),
        backfill: cursor === undefined ? null : { state: cursor.state, scanned: Number(cursor.scanned), queued: Number(cursor.queued), startedAt: cursor.started_at, completedAt: cursor.completed_at },
      };
    });
    const provenance = (db.prepare(
      `SELECT kind, processor, processor_version AS version, SUM(state = 'ok') AS ok, SUM(state = 'failed') AS failed FROM derived_artifacts
        WHERE kind IN (${artifactKindList}) GROUP BY kind, processor, processor_version ORDER BY kind, processor, processor_version`,
    ).all() as unknown as Array<{ kind: string; processor: string; version: string; ok: number | bigint; failed: number | bigint }>).map((r) => ({ kind: r.kind, processor: r.processor, version: r.version, ok: Number(r.ok), failed: Number(r.failed) }));
    const queued = kinds.reduce((sum, k) => sum + k.queued, 0);
    return { paused: s.paused, hubBusy: hubBusy(), queued, alarm: { threshold: alarmThreshold, active: queued >= alarmThreshold }, kinds, provenance };
  }

  const setPaused = (paused: boolean, actor: SaveSphereActor): void => { ai.settings.update({ paused }, actor); };

  return {
    processors, artifacts,
    registerAiProcessor: (processor) => { processors.register(processor); },
    mayClaim: (kind) => !isAiJobKind(kind) || !ai.settings.get().paused,
    enqueueTarget, enqueueItem, supersedePending, runJob, backfillTick, sweep, status, checkAlarm,
    pause: (actor) => { setPaused(true, actor); return { paused: true }; },
    resume: (actor) => { setPaused(false, actor); return { paused: false }; },
    cancelKind(kind, actor) {
      const count = deps.cancelQueued([kind]) + (cancelRunning?.(kind) === true ? 1 : 0);
      deps.audit.emit('savesphere.settings-changed', { setting: 'ai', changed: 'queue-cancel', kind, cancelled: count }, actor);
      return { cancelled: count };
    },
    derivedOf: (itemId) => artifacts.list(itemId),
    bindNotifier: (notify) => { notifier = notify; },
    bindCancelRunning: (cancel) => { cancelRunning = cancel; },
  };
}
