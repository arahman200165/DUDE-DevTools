import { RECURRENCE_PROPERTY_ID, TASKS_SOFT_LIMIT, TASK_COMPLETION_LOG_LIMIT, completeTask, isTaskStatus, makeAdvanceDue, parseRecurrence, uncompleteTask } from '@dude-devtools/savesphere';
import type { TaskCompletionRecord, TaskStatus } from '@dude-devtools/savesphere';
import { isValidTimeZone } from '@dude-devtools/persistence';
import { SAVESPHERE_TASK_COMPLETIONS_PAGE_DEFAULT, SAVESPHERE_TASK_COMPLETIONS_PAGE_MAX, SAVESPHERE_TASK_COMPLETION_ID_PATTERN } from '@dude-devtools/contracts/hub';
import { appendFeed } from '../change-feed.js';
import { SaveSphereError, auditEvent, clampLimit, commit, decodeCursor, deviceIdOf, encodeCursor, iso } from '../context.js';
import type { SaveSphereActor, SaveSphereContext } from '../context.js';
import type { ItemPropertiesService, PropertyChangeInput } from './item-properties-service.js';
import { readReminderSettings } from './reminder-settings.js';
import { loadStructureRevision, markStructureRevisionUndone, recordStructureRevision } from './revisions.js';
import { clearedRevision, itemRow, readStoredValue } from './store.js';

/**
 * Tasks (32-SS5, Milestone 1015, PD-247): completing a task, undoing that completion, the append-only completion log and the task count. A task is an item of base kind `task`; `status`, `due` and `completed_at`
 * are the ordinary stored built-in properties, so a completion is written through the ordinary item-property write path (`item-properties-service.ts`: the one validator, the `item-property` and `item` feed rows,
 * the item's revision) and, in the SAME transaction, appends one `task_completions` row (the `task-completion` feed kind), prunes the task's log to the newest 1,000 and writes ONE `structure_revisions` row
 * (kind `task-complete`) that the undo reads. The portable `completeTask` and `uncompleteTask` decide WHAT changes; nothing here duplicates that logic.
 *
 * A task that does not recur becomes `done`; the recurrence engine (Milestone 1016, PD-248) plugs in through `advanceDue`, which returns the next occurrence of a recurring task or null (not recurring, or the series is over;
 * a series that is over completes the task for good and keeps the completion row). The hook is handed the task's recurrence text, the owner time zone (the request's `tz`, else the stored owner zone) and the number of
 * occurrences so far (the completion log plus the skips, plus the one in hand). Without a hook every completion is final.
 *
 * `skip` (PD-248) advances a RECURRING task to its first occurrence after now WITHOUT a completion row: one `task-skip` revision, undone by `undoSkip` (the due the skip replaced comes back; refused `stale-plan` once the due
 * moved since). A task that does not recur, is finished, or has no occurrence left is `invalid`. A vault id has no `items` row, so it answers `not-found` like an unknown or trashed item; an item that is not a task is `invalid`; a task that is already done or cancelled is
 * `invalid` too (complete it again by reopening it first).
 *
 * The undo is refused (`stale-plan`) when any of the three properties a completion wrote has been written since (its revision moved), and a revision can be undone once. A completion that was pruned from the log
 * is simply not there to withdraw: the undo still restores the task. Withdrawing a completion writes a feed `delete` (with a tombstone, add-wins) so a replica drops its copy; a prune writes none (a replica prunes by
 * the same rule). `appendCompletion` is how a completion that was recorded on a replica enters the log (Milestone 1021): idempotent by id, it changes no property and writes no revision.
 *
 * Audit rows (`savesphere.task-completed`, `savesphere.task-completion-undone`) carry ids and counts only; never a title.
 */
export const TASK_STATUS_PROPERTY = 'builtin:task:status';
export const TASK_DUE_PROPERTY = 'builtin:task:due';
export const TASK_COMPLETED_AT_PROPERTY = 'builtin:task:completed_at';

/** What the recurrence hook is told about the task being completed or skipped. */
export interface TaskAdvanceInput {
  id: string;
  due: string | null;
  /** The stored `builtin:task:recurrence` text, or null when the task has none. */
  recurrence?: string | null;
  /** The owner's IANA zone for this call. */
  tz?: string;
  /** Occurrences already happened including this one (completions in the log, skips, and this one). */
  occurrencesSoFar?: number;
  /** True for a skip: advance to the first occurrence after `now`. */
  skip?: boolean;
}

export interface TasksServiceHooks {
  /** The next occurrence of a recurring task completed (or skipped) at `now` (Milestone 1016), or null when it does not recur or the series is over. Absent: no task recurs. */
  advanceDue?: (task: TaskAdvanceInput, now: string) => string | null;
}

/** The default recurrence hook: reads the rule text with the portable engine and advances `due` (a skip catches up to after now). Not recurring, an invalid rule or an exhausted series: null. */
export function recurrenceAdvanceDue(task: TaskAdvanceInput, now: string): string | null {
  if (task.recurrence === undefined || task.recurrence === null || !parseRecurrence(task.recurrence).ok) return null;
  return makeAdvanceDue(task.recurrence, { tz: task.tz ?? 'UTC', now, occurrencesSoFar: task.occurrencesSoFar ?? 1, ...(task.skip === true ? { catchUp: true } : {}) })(task.due);
}

export interface TaskState { itemId: string; status: TaskStatus; due: string | null; completedAt: string | null; itemRevision: number }

export interface CompleteTaskResult {
  task: TaskState;
  completion: TaskCompletionRecord;
  advanced: boolean;
  /** The revision to hand to `undoComplete`; null on a replay whose revision cannot be found or was already undone. */
  revisionId: string | null;
  replayed: boolean;
}

export interface SkipTaskResult { task: TaskState; revisionId: string; skippedDue: string | null }
export interface UndoSkipResult { task: TaskState }
export interface UndoCompleteInput { revisionId?: string; completionId?: string }
export interface UndoCompleteResult { task: TaskState; removedCompletionId: string }
export interface CompletionsPage { completions: TaskCompletionRecord[]; nextCursor: string | null }
export interface TasksSummary { total: number; softLimit: number; overSoftLimit: boolean }

export interface TasksService {
  /** Completes a task at `now` (default: the context clock). `id` is the writer-minted completion id (default a new UUIDv7); a replay of an id the log holds for this task changes nothing. */
  complete(taskId: string, options: { now?: number; id?: string; tz?: string }, actor: SaveSphereActor): CompleteTaskResult;
  undoComplete(taskId: string, input: UndoCompleteInput, actor: SaveSphereActor): UndoCompleteResult;
  /** Skips the current occurrence of a recurring task (no completion row); one undoable revision. */
  skip(taskId: string, options: { now?: number; tz?: string }, actor: SaveSphereActor): SkipTaskResult;
  undoSkip(taskId: string, input: { revisionId: string }, actor: SaveSphereActor): UndoSkipResult;
  /** The log of one task, newest first (`completedAt`, then id, descending). */
  listCompletions(taskId: string, options?: { limit?: number; cursor?: string }): CompletionsPage;
  /** Appends a completion recorded elsewhere (a replica): idempotent by id, no property change, no revision, no audit. Returns whether a row was added. */
  appendCompletion(record: TaskCompletionRecord, actor: SaveSphereActor): boolean;
  /**
   * Withdraws one completion of a task by id, for a replica's undo (Milestone 1021). A completion this Hub applied has its revision: the undo is `undoComplete` (properties restored, `stale-plan` once the task moved on).
   * One that only entered the log (`appendCompletion`) has none: its row is withdrawn with a feed `delete` and no property changes. A completion that is not in the log is `none` (already withdrawn: nothing to do).
   */
  withdrawCompletion(taskId: string, completionId: string, actor: SaveSphereActor): { outcome: 'undone' | 'withdrawn' | 'none'; task: TaskState };
  /** The id of the newest skip of a task that was not undone, or null. */
  latestSkipRevision(taskId: string): string | null;
  /** The stored state of a task item (trashed or not), or undefined for an unknown item, a vault id or an item that is not a task. */
  state(taskId: string): TaskState | undefined;
  /** Live tasks against the soft limit. */
  counts(): TasksSummary;
}

interface CompletionRow { id: string; task_id: string; completed_at: string; satisfied_due: string | null }
const COLUMNS = 'id, task_id, completed_at, satisfied_due';
const toRecord = (row: CompletionRow): TaskCompletionRecord => ({ id: row.id, taskId: row.task_id, completedAt: row.completed_at, satisfiedDue: row.satisfied_due });

const ID_RE = new RegExp(SAVESPHERE_TASK_COMPLETION_ID_PATTERN);

/** What `task-skip` revisions keep: the due the skip replaced and the revision the new due got, so an undo can tell that the task moved on. */
interface SkipLog { before: { due: string | null }; after: Record<string, number> }

/** What `task-complete` revisions keep: what the completion replaced (as stored) and the revisions it wrote, so an undo can tell that the task moved on. */
interface CompleteLog {
  completionId: string;
  /** The stored values before: null means the property had none. */
  before: { status: string | null; due: string | null; completedAt: string | null };
  /** The revision of each written property after the completion (the undo needs them untouched). */
  after: Record<string, number>;
}

export function createTasksService(ctx: SaveSphereContext, deps: { itemProperties: ItemPropertiesService }, hooks: TasksServiceHooks = {}): TasksService {
  const { db } = ctx;

  /** A live (not trashed, not a conflict copy) task item; a vault id, an unknown or a trashed item is `not-found`, any other kind of item `invalid`. */
  function requireTask(taskId: string): NonNullable<ReturnType<typeof itemRow>> {
    const item = itemRow(db, taskId);
    if (item === undefined || item.trashed) throw new SaveSphereError('not-found', 'That task does not exist.');
    if (item.type !== 'task') throw new SaveSphereError('invalid', 'That item is not a task.');
    return item;
  }

  const stored = (taskId: string, propertyId: string, kind: 'select' | 'date') => readStoredValue(db, taskId, propertyId, kind);
  const revisionOf = (taskId: string, propertyId: string, kind: 'select' | 'date'): number => stored(taskId, propertyId, kind)?.revision ?? clearedRevision(db, taskId, propertyId);
  const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

  function stateOf(taskId: string): TaskState {
    const item = itemRow(db, taskId)!;
    const status = text(stored(taskId, TASK_STATUS_PROPERTY, 'select')?.value);
    return {
      itemId: taskId, status: isTaskStatus(status) ? status : 'todo', due: text(stored(taskId, TASK_DUE_PROPERTY, 'date')?.value), completedAt: text(stored(taskId, TASK_COMPLETED_AT_PROPERTY, 'date')?.value),
      itemRevision: item.revision,
    };
  }

  const propertyKind = (propertyId: string): 'select' | 'date' => (propertyId === TASK_STATUS_PROPERTY ? 'select' : 'date');

  /** The ordinary property write of a set of changes; a property whose value is already the target is left alone. */
  function writeProperties(taskId: string, target: Record<string, string | null>, actor: SaveSphereActor): Record<string, number> {
    const changes: PropertyChangeInput[] = [];
    for (const [propertyId, value] of Object.entries(target)) {
      const current = stored(taskId, propertyId, propertyKind(propertyId))?.value ?? null;
      if (current === value) continue;
      changes.push({ propertyId, value, basedOnRevision: revisionOf(taskId, propertyId, propertyKind(propertyId)) });
    }
    if (changes.length > 0) deps.itemProperties.write(taskId, changes, actor);
    return Object.fromEntries(Object.keys(target).map((propertyId) => [propertyId, revisionOf(taskId, propertyId, propertyKind(propertyId))]));
  }

  /** Keeps the newest `TASK_COMPLETION_LOG_LIMIT` rows of a task (the portable prune order: completedAt, then id). Returns how many it removed. */
  function pruneLog(taskId: string): number {
    const removed = db.prepare(
      `DELETE FROM task_completions WHERE task_id = ? AND id NOT IN (SELECT id FROM task_completions WHERE task_id = ? ORDER BY completed_at DESC, id DESC LIMIT ?)`,
    ).run(taskId, taskId, TASK_COMPLETION_LOG_LIMIT);
    return Number(removed.changes);
  }

  function insertRow(record: TaskCompletionRecord, priorStatus: TaskStatus | null, at: number, actor: SaveSphereActor): void {
    db.prepare('INSERT INTO task_completions(id, task_id, completed_at, satisfied_due, prior_status, revision, created_at) VALUES(?, ?, ?, ?, ?, 1, ?)')
      .run(record.id, record.taskId, record.completedAt, record.satisfiedDue, priorStatus, iso(at));
    appendFeed(db, { kind: 'task-completion', id: record.id, op: 'upsert', revision: 1, at, deviceId: deviceIdOf(actor) });
  }

  const loadRow = (id: string): CompletionRow | undefined => db.prepare(`SELECT ${COLUMNS} FROM task_completions WHERE id = ?`).get(id) as CompletionRow | undefined;

  /** The newest not-undone `task-complete` revision of a task, optionally the one that logged `completionId`. */
  function findRevision(taskId: string, completionId: string): string | undefined {
    const row = db.prepare(
      "SELECT id FROM structure_revisions WHERE kind = 'task-complete' AND entity_id = ? AND undone_at IS NULL AND json_extract(payload, '$.completionId') = ? ORDER BY created_at DESC, id DESC LIMIT 1",
    ).get(taskId, completionId) as { id: string } | undefined;
    return row?.id;
  }

  /** The zone of this call: the request's, else the owner's stored zone. A name the platform does not know is `invalid`. */
  function zoneOf(requested: string | undefined): string {
    if (requested !== undefined) {
      if (!isValidTimeZone(requested)) throw new SaveSphereError('invalid', 'That is not a time zone this Hub knows.');
      return requested;
    }
    return readReminderSettings(db).ownerTimeZone;
  }

  const recurrenceOf = (taskId: string): string | null => {
    const value = readStoredValue(db, taskId, RECURRENCE_PROPERTY_ID, 'text')?.value;
    return typeof value === 'string' ? value : null;
  };

  /** Occurrences that already happened: the completion log, the skips not undone, and the one in hand. */
  function occurrencesSoFar(taskId: string): number {
    const done = (db.prepare('SELECT COUNT(*) AS n FROM task_completions WHERE task_id = ?').get(taskId) as { n: number }).n;
    const skipped = (db.prepare("SELECT COUNT(*) AS n FROM structure_revisions WHERE kind = 'task-skip' AND entity_id = ? AND undone_at IS NULL").get(taskId) as { n: number }).n;
    return done + skipped + 1;
  }

  const service: TasksService = {
    complete(taskId, options, actor) {
      if (options.id !== undefined && !ID_RE.test(options.id)) throw new SaveSphereError('invalid', 'The completion id is not valid.');
      const tz = hooks.advanceDue === undefined ? undefined : zoneOf(options.tz);
      return commit(ctx, () => {
        requireTask(taskId);
        const completionId = options.id ?? ctx.newId();
        const same = loadRow(completionId);
        if (same !== undefined) {
          if (same.task_id !== taskId) throw new SaveSphereError('exists', 'A completion with this id already exists for another task.');
          return { task: stateOf(taskId), completion: toRecord(same), advanced: false, revisionId: findRevision(taskId, completionId) ?? null, replayed: true };
        }
        const at = options.now ?? ctx.now();
        const now = iso(at);
        const before = stateOf(taskId);
        if (before.status === 'done' || before.status === 'cancelled') throw new SaveSphereError('invalid', `That task is already ${before.status}.`);
        const result = completeTask({ id: taskId, status: before.status, due: before.due, completedAt: before.completedAt }, now, {
          id: completionId,
          ...(hooks.advanceDue === undefined ? {} : {
            advanceDue: (due) => hooks.advanceDue!({ id: taskId, due, recurrence: recurrenceOf(taskId), ...(tz === undefined ? {} : { tz }), occurrencesSoFar: occurrencesSoFar(taskId) }, now),
          }),
        });
        const log: CompleteLog = {
          completionId,
          before: {
            status: text(stored(taskId, TASK_STATUS_PROPERTY, 'select')?.value), due: text(stored(taskId, TASK_DUE_PROPERTY, 'date')?.value),
            completedAt: text(stored(taskId, TASK_COMPLETED_AT_PROPERTY, 'date')?.value),
          },
          after: {},
        };
        const target: Record<string, string | null> = { [TASK_STATUS_PROPERTY]: result.changes.status, [TASK_COMPLETED_AT_PROPERTY]: result.changes.completed_at };
        if (result.changes.due !== undefined) target[TASK_DUE_PROPERTY] = result.changes.due;
        log.after = writeProperties(taskId, target, actor);
        insertRow(result.record, result.previous.status, at, actor);
        const pruned = pruneLog(taskId);
        const revisionId = recordStructureRevision(ctx, 'task-complete', taskId, 1, log, at);
        auditEvent(ctx, { event: 'savesphere.task-completed', actor, at, dedupeKey: `task.completed:${completionId}`, detail: { taskId, completionId, advanced: result.advanced, pruned } });
        return { task: stateOf(taskId), completion: result.record, advanced: result.advanced, revisionId, replayed: false };
      });
    },

    undoComplete(taskId, input, actor) {
      if ((input.revisionId === undefined) === (input.completionId === undefined)) throw new SaveSphereError('invalid', 'Name the revision or the completion to undo, one of them.');
      return commit(ctx, () => {
        requireTask(taskId);
        const revisionId = input.revisionId ?? findRevision(taskId, input.completionId as string);
        if (revisionId === undefined) throw new SaveSphereError('not-found', 'That completion cannot be undone.');
        const revision = loadStructureRevision<CompleteLog>(ctx, revisionId, 'task-complete');
        if (revision.entityId !== taskId) throw new SaveSphereError('not-found', 'That revision does not exist.');
        if (revision.undoneAt !== null) throw new SaveSphereError('invalid', 'That completion was already undone.');
        const log = revision.payload;
        for (const [propertyId, revisionAfter] of Object.entries(log.after)) {
          if (revisionOf(taskId, propertyId, propertyKind(propertyId)) !== revisionAfter) throw new SaveSphereError('stale-plan', 'The task changed after it was completed. The completion can no longer be undone.');
        }
        const row = loadRow(log.completionId);
        const record: TaskCompletionRecord = row === undefined ? { id: log.completionId, taskId, completedAt: '', satisfiedDue: null } : toRecord(row);
        const previousStatus = isTaskStatus(log.before.status) ? log.before.status : 'todo';
        const undo = uncompleteTask({ status: previousStatus, due: log.before.due, completedAt: log.before.completedAt }, record);
        const target: Record<string, string | null> = {
          // A task that had no stored status goes back to having none (a task without a status reads as `todo`).
          [TASK_STATUS_PROPERTY]: log.before.status === null ? null : undo.changes.status,
          [TASK_COMPLETED_AT_PROPERTY]: undo.changes.completed_at,
        };
        if (TASK_DUE_PROPERTY in log.after) target[TASK_DUE_PROPERTY] = undo.changes.due ?? null;
        const at = ctx.now();
        writeProperties(taskId, target, actor);
        let removed = 0;
        if (row !== undefined) {
          db.prepare('DELETE FROM task_completions WHERE id = ?').run(row.id);
          appendFeed(db, { kind: 'task-completion', id: row.id, op: 'delete', revision: 1, at, deviceId: deviceIdOf(actor) });
          removed = 1;
        }
        markStructureRevisionUndone(ctx, revisionId, at);
        auditEvent(ctx, { event: 'savesphere.task-completion-undone', actor, at, dedupeKey: `task.completion-undone:${revisionId}`, detail: { taskId, completionId: undo.removeCompletionId, removed } });
        return { task: stateOf(taskId), removedCompletionId: undo.removeCompletionId };
      });
    },

    skip(taskId, options, actor) {
      const tz = zoneOf(options.tz);
      return commit(ctx, () => {
        requireTask(taskId);
        const before = stateOf(taskId);
        if (before.status === 'done' || before.status === 'cancelled') throw new SaveSphereError('invalid', `That task is already ${before.status}.`);
        const recurrence = recurrenceOf(taskId);
        if (recurrence === null || hooks.advanceDue === undefined) throw new SaveSphereError('invalid', 'That task does not recur.');
        const at = options.now ?? ctx.now();
        const next = hooks.advanceDue({ id: taskId, due: before.due, recurrence, tz, occurrencesSoFar: occurrencesSoFar(taskId), skip: true }, iso(at));
        if (next === null) throw new SaveSphereError('invalid', 'That task has no occurrence left to skip to: complete or cancel it instead.');
        const log: SkipLog = { before: { due: text(stored(taskId, TASK_DUE_PROPERTY, 'date')?.value) }, after: {} };
        log.after = writeProperties(taskId, { [TASK_DUE_PROPERTY]: next }, actor);
        const revisionId = recordStructureRevision(ctx, 'task-skip', taskId, 1, log, at);
        auditEvent(ctx, { event: 'savesphere.task-skipped', actor, at, dedupeKey: `task.skipped:${revisionId}`, detail: { taskId, revisionId } });
        return { task: stateOf(taskId), revisionId, skippedDue: before.due };
      });
    },

    undoSkip(taskId, input, actor) {
      return commit(ctx, () => {
        requireTask(taskId);
        const revision = loadStructureRevision<SkipLog>(ctx, input.revisionId, 'task-skip');
        if (revision.entityId !== taskId) throw new SaveSphereError('not-found', 'That revision does not exist.');
        if (revision.undoneAt !== null) throw new SaveSphereError('invalid', 'That skip was already undone.');
        const log = revision.payload;
        for (const [propertyId, revisionAfter] of Object.entries(log.after)) {
          if (revisionOf(taskId, propertyId, propertyKind(propertyId)) !== revisionAfter) throw new SaveSphereError('stale-plan', 'The task changed after the skip. The skip can no longer be undone.');
        }
        const at = ctx.now();
        writeProperties(taskId, { [TASK_DUE_PROPERTY]: log.before.due }, actor);
        markStructureRevisionUndone(ctx, input.revisionId, at);
        auditEvent(ctx, { event: 'savesphere.task-skip-undone', actor, at, dedupeKey: `task.skip-undone:${input.revisionId}`, detail: { taskId, revisionId: input.revisionId } });
        return { task: stateOf(taskId) };
      });
    },

    listCompletions(taskId, options = {}) {
      const item = itemRow(db, taskId);
      if (item === undefined || item.type !== 'task') throw new SaveSphereError('not-found', 'That task does not exist.');
      const limit = clampLimit(options.limit, SAVESPHERE_TASK_COMPLETIONS_PAGE_DEFAULT, SAVESPHERE_TASK_COMPLETIONS_PAGE_MAX);
      const after = decodeCursor(options.cursor, (value): value is { c: string; i: string } => typeof value === 'object' && value !== null && typeof (value as { c?: unknown }).c === 'string' && typeof (value as { i?: unknown }).i === 'string');
      const rows = (after === undefined
        ? db.prepare(`SELECT ${COLUMNS} FROM task_completions WHERE task_id = ? ORDER BY completed_at DESC, id DESC LIMIT ?`).all(taskId, limit + 1)
        : db.prepare(`SELECT ${COLUMNS} FROM task_completions WHERE task_id = ? AND (completed_at < ? OR (completed_at = ? AND id < ?)) ORDER BY completed_at DESC, id DESC LIMIT ?`).all(taskId, after.c, after.c, after.i, limit + 1)
      ) as unknown as CompletionRow[];
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      return { completions: page.map(toRecord), nextCursor: rows.length > limit && last !== undefined ? encodeCursor({ c: last.completed_at, i: last.id }) : null };
    },

    appendCompletion(record, actor) {
      if (!ID_RE.test(record.id) || Number.isNaN(Date.parse(record.completedAt)) || (record.satisfiedDue !== null && Number.isNaN(Date.parse(record.satisfiedDue)))) throw new SaveSphereError('invalid', 'The completion is not valid.');
      return commit(ctx, () => {
        const item = itemRow(db, record.taskId);
        if (item === undefined || item.type !== 'task') throw new SaveSphereError('not-found', 'That task does not exist.');
        const same = loadRow(record.id);
        if (same !== undefined) {
          if (same.task_id !== record.taskId) throw new SaveSphereError('exists', 'A completion with this id already exists for another task.');
          return false;
        }
        insertRow(record, null, ctx.now(), actor);
        pruneLog(record.taskId);
        return true;
      });
    },

    withdrawCompletion(taskId, completionId, actor) {
      if (!ID_RE.test(completionId)) throw new SaveSphereError('invalid', 'The completion id is not valid.');
      return commit(ctx, () => {
        const item = itemRow(db, taskId);
        if (item === undefined) throw new SaveSphereError('not-found', 'That task does not exist.');
        if (item.type !== 'task') throw new SaveSphereError('invalid', 'That item is not a task.');
        const row = loadRow(completionId);
        if (row === undefined || row.task_id !== taskId) return { outcome: 'none' as const, task: stateOf(taskId) };
        if (findRevision(taskId, completionId) !== undefined) {
          const undone = service.undoComplete(taskId, { completionId }, actor);
          return { outcome: 'undone' as const, task: undone.task };
        }
        const at = ctx.now();
        db.prepare('DELETE FROM task_completions WHERE id = ?').run(completionId);
        appendFeed(db, { kind: 'task-completion', id: completionId, op: 'delete', revision: 1, at, deviceId: deviceIdOf(actor) });
        auditEvent(ctx, { event: 'savesphere.task-completion-undone', actor, at, dedupeKey: `task.completion-undone:${completionId}`, detail: { taskId, completionId, removed: 1 } });
        return { outcome: 'withdrawn' as const, task: stateOf(taskId) };
      });
    },

    state(taskId) {
      const item = itemRow(db, taskId);
      return item === undefined || item.type !== 'task' ? undefined : stateOf(taskId);
    },

    latestSkipRevision(taskId) {
      const row = db.prepare("SELECT id FROM structure_revisions WHERE kind = 'task-skip' AND entity_id = ? AND undone_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1").get(taskId) as { id: string } | undefined;
      return row?.id ?? null;
    },

    counts() {
      const total = (db.prepare("SELECT COUNT(*) AS n FROM items WHERE type = 'task' AND trashed_at IS NULL AND conflict_of IS NULL").get() as { n: number }).n;
      return { total, softLimit: TASKS_SOFT_LIMIT, overSoftLimit: total > TASKS_SOFT_LIMIT };
    },
  };
  return service;
}
