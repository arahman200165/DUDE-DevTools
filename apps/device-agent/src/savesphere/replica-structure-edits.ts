import type { SaveSphereReplicaOp, SaveSphereReplicaOpEnvelope } from '@dude-devtools/contracts/hub';
import {
  planCardReview, planCardReviewUndo, planJournalOpen, planPropertyClear, planPropertySet, planReminderCreate, planReminderDelete, planReminderUpdate, planTaskComplete, planTaskCompleteUndo, planTaskSkip, planTaskSkipUndo,
  journalItemId, pruneCompletions,
} from '@dude-devtools/savesphere';
import type { ItemPropertyValue, Reminder, ReminderState, TaskCompletionRecord } from '@dude-devtools/savesphere';
import { allRows, getRow, transaction } from '@dude-devtools/sqlite-store';
import type { ReplicaContext } from './replica-context.js';
import { isoNow, itemRow, readItem } from './replica-context.js';
import { ensureBase, enqueue } from './replica-outbox.js';
import { refreshTaskReminders } from './replica-structure-reminders.js';
import {
  CARD_COLUMNS, TASK_PROPS, cardRow, cardScheduler, propertyDefOf, readLocalTask, readPending, readStoredProperty, recomputeCard, reminderRow, toCompletionRecord, toReminder, toReminderRecord, writeOptimistic, writeReminder,
} from './replica-structure-store.js';
import type { CardRow, CompletionRow, LocalTask } from './replica-structure-store.js';
import { ReplicaError } from './replica-types.js';
import type { ReplicaErrorCode } from './replica-types.js';
import type { SaveSphereReminder, SaveSphereTaskCompletion } from '@dude-devtools/contracts/hub';

/**
 * The optimistic structure edits of a device (32-SS5, Milestone 1021, PD-247 to PD-250): each one plans with the portable planner the Hub's applier agrees with, writes the local rows and appends ONE outbox operation in the
 * same transaction, and returns at once. The Hub's answer reconciles them later (`replica-structure-reconcile.ts`). A refusal of a planner (a closed code) throws a `ReplicaError` of that code and writes nothing.
 *
 * Property edits keep the revision the editor SAW (only the Hub moves it) and the Hub-confirmed value an unacknowledged edit stands on (`property_pending`), so a second offline edit names the same base and a feed row never
 * overwrites the optimistic value. A property edit is folded into the newest unsent operation of the same item and property.
 */

export interface StructureEditOptions { tz?: string }

const DEFAULT_TZ = 'UTC';

const COMPLETION_ID_PREFIX = 'cmp-';

function held(ctx: ReplicaContext, itemId: string, what = 'item'): NonNullable<ReturnType<typeof itemRow>> {
  const row = itemRow(ctx.db, itemId);
  if (row === undefined) throw new ReplicaError('unknown-item', `This ${what} is not on this device.`);
  return row;
}

const fail = (code: ReplicaErrorCode, message: string): never => { throw new ReplicaError(code, message); };

const compact = (id: string): string => id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 56);

export interface StructureEdits {
  setProperty(itemId: string, propertyId: string, value: unknown): { opId: string | null; itemId: string; propertyId: string };
  clearProperty(itemId: string, propertyId: string): { opId: string | null; itemId: string; propertyId: string };
  completeTask(taskId: string, options?: StructureEditOptions): { opId: string; completion: SaveSphereTaskCompletion; task: LocalTask; advanced: boolean };
  undoCompleteTask(taskId: string, completionId: string): { opId: string; task: LocalTask };
  skipTask(taskId: string, options?: StructureEditOptions): { opId: string; task: LocalTask };
  undoSkipTask(taskId: string): { opId: string; task: LocalTask };
  createReminder(itemId: string, at: string): { opId: string; reminder: SaveSphereReminder };
  updateReminder(id: string, patch: { state: ReminderState; snoozedUntil?: string | null }): { opId: string; reminder: SaveSphereReminder };
  deleteReminder(id: string): { opId: string };
  openJournal(period: 'day' | 'week', localDate: string): { opId: string | null; itemId: string; created: boolean; restored: boolean };
  reviewCard(itemId: string, ordinal: number, rating: 1 | 2 | 3 | 4, durationMs?: number): { opId: string; reviewId: string; card: CardRow };
  undoReviewCard(itemId: string, ordinal: number): { opId: string; card: CardRow };
}

interface LiveOp { op_id: string; ord: number; state: string; op_type: string; envelope: string }

export function createStructureEdits(ctx: ReplicaContext): StructureEdits {
  const { db } = ctx;
  const emit = (itemIds: readonly string[]): void => { ctx.emit({ kind: 'items', itemIds: [...itemIds] }); ctx.emit({ kind: 'outbox' }); };

  /** The newest live operation of an item (its folding target and its base source). */
  const newestLive = (itemId: string): LiveOp | undefined =>
    getRow<LiveOp>(db.prepare("SELECT op_id, ord, state, op_type, envelope FROM outbox_ops WHERE item_id = ? AND state IN ('pending', 'inflight') ORDER BY ord DESC LIMIT 1"), itemId);

  /** What the editor saw: the Hub-confirmed value an unacknowledged edit stands on, else the stored one; an operation still in flight moves the expected revision on by one. */
  function seenOf(itemId: string, propertyId: string): { value: ItemPropertyValue | null; revision: number } {
    const pending = readPending(db, itemId, propertyId);
    if (pending !== undefined) return { value: pending.base, revision: pending.baseRevision };
    const stored = readStoredProperty(db, itemId, propertyId);
    return { value: stored?.value ?? null, revision: stored?.revision ?? 0 };
  }

  /** Queues a property operation: folded into the newest unsent operation of the same property, else appended (based on the value that operation leaves, when one is still live for the property). */
  function queueProperty(op: Extract<SaveSphereReplicaOp, { type: 'property.set' | 'property.clear' }>, at: string): string | null {
    const last = newestLive(op.itemId);
    if (last !== undefined && (last.op_type === 'property.set' || last.op_type === 'property.clear')) {
      const envelope = JSON.parse(last.envelope) as SaveSphereReplicaOpEnvelope;
      const old = envelope.op as typeof op;
      if (old.propertyId === op.propertyId && last.state === 'pending') {
        envelope.op = { ...op, baseRevision: old.baseRevision, base: old.base } as typeof op;
        envelope.at = at;
        db.prepare('UPDATE outbox_ops SET envelope = ?, op_type = ?, updated_at = ? WHERE op_id = ?').run(JSON.stringify(envelope), op.type, at, last.op_id);
        return last.op_id;
      }
    }
    return enqueue(ctx, op, op.itemId);
  }

  function writeProperty(itemId: string, propertyId: string, value: ItemPropertyValue | null, now: string): { opId: string | null } {
    const def = propertyDefOf(db, propertyId);
    if (def === undefined) return fail('unknown-property', 'That property is not defined on this device.');
    if (def.deleted) return fail('unknown-property', 'That property was deleted.');
    const seen = seenOf(itemId, propertyId);
    const same = JSON.stringify(seen.value) === JSON.stringify(value) && readPending(db, itemId, propertyId) === undefined;
    if (same) return { opId: null };
    const planned = value === null
      ? planPropertyClear({ itemId, propertyId, seen, now })
      : planPropertySet({ itemId, propertyId, def: { kind: def.kind, config: def.config }, seen, value, now });
    if (!planned.ok) {
      if (planned.code === 'empty') return writeProperty(itemId, propertyId, null, now);
      return fail(planned.code === 'computed-kind' ? 'computed-property' : 'invalid-value', planned.message);
    }
    writeOptimistic(db, itemId, propertyId, def.kind, planned.local.value, now);
    return { opId: queueProperty(planned.op as Extract<SaveSphereReplicaOp, { type: 'property.set' | 'property.clear' }>, now) };
  }

  const taskOf = (taskId: string): LocalTask => {
    const row = held(ctx, taskId, 'task');
    if (row.type !== 'task') return fail('invalid', 'That item is not a task.');
    return readLocalTask(db, taskId);
  };

  const writeTaskFields = (taskId: string, changes: { status: LocalTask['status']; completed_at: string | null; due?: string | null }, now: string): void => {
    writeOptimistic(db, taskId, TASK_PROPS.status, 'select', changes.status, now);
    writeOptimistic(db, taskId, TASK_PROPS.completedAt, 'date', changes.completed_at, now);
    if (changes.due !== undefined) writeOptimistic(db, taskId, TASK_PROPS.due, 'date', changes.due, now);
  };

  const completionRows = (taskId: string): CompletionRow[] =>
    allRows<CompletionRow>(db.prepare('SELECT id, task_id, completed_at, satisfied_due, local, withdrawn, prior_json FROM task_completions WHERE task_id = ? AND withdrawn = 0'), taskId);

  const occurrences = (taskId: string): number => completionRows(taskId).length;

  const newCompletionId = (): string => `${COMPLETION_ID_PREFIX}${compact(ctx.newId())}`.slice(0, 64);

  function guardedTx<T>(itemIds: readonly string[], fn: () => T): T {
    const out = transaction(db, fn);
    emit(itemIds);
    return out;
  }

  return {
    setProperty(itemId, propertyId, value) {
      held(ctx, itemId);
      const now = isoNow(ctx);
      const out = guardedTx([itemId], () => {
        const written = writeProperty(itemId, propertyId, value as ItemPropertyValue, now);
        if (propertyId === TASK_PROPS.due || propertyId === TASK_PROPS.status) refreshTaskReminders(ctx, itemId);
        return written;
      });
      return { opId: out.opId, itemId, propertyId };
    },

    clearProperty(itemId, propertyId) {
      held(ctx, itemId);
      const now = isoNow(ctx);
      const out = guardedTx([itemId], () => {
        const written = writeProperty(itemId, propertyId, null, now);
        if (propertyId === TASK_PROPS.due || propertyId === TASK_PROPS.status) refreshTaskReminders(ctx, itemId);
        return written;
      });
      return { opId: out.opId, itemId, propertyId };
    },

    completeTask(taskId, options = {}) {
      const task = taskOf(taskId);
      const now = isoNow(ctx);
      const tz = options.tz ?? DEFAULT_TZ;
      const completionId = newCompletionId();
      const planned = planTaskComplete({ id: taskId, status: task.status, due: task.due, completedAt: task.completedAt, recurrence: task.recurrence }, now, { completionId, tz, occurrencesSoFar: occurrences(taskId) });
      if (!planned.ok) return fail(planned.code, planned.message);
      const record = planned.local.record as TaskCompletionRecord;
      const opId = guardedTx([taskId], () => {
        const prior = JSON.stringify({ status: task.status, due: task.due, completedAt: task.completedAt });
        writeTaskFields(taskId, planned.local.changes, now);
        db.prepare('INSERT INTO task_completions(id, task_id, completed_at, satisfied_due, local, withdrawn, prior_json) VALUES(?, ?, ?, ?, 1, 0, ?)').run(record.id, taskId, record.completedAt, record.satisfiedDue, prior);
        const kept = pruneCompletions(completionRows(taskId).map(toCompletionRecord));
        const keep = new Set(kept.map((r) => r.id));
        for (const r of completionRows(taskId)) if (!keep.has(r.id) && r.local === 0) db.prepare('DELETE FROM task_completions WHERE id = ?').run(r.id);
        refreshTaskReminders(ctx, taskId);
        return enqueue(ctx, planned.op, taskId);
      });
      return { opId, completion: { id: record.id, taskId, completedAt: record.completedAt, satisfiedDue: record.satisfiedDue }, task: readLocalTask(db, taskId), advanced: planned.local.advanced === true };
    },

    undoCompleteTask(taskId, completionId) {
      const task = taskOf(taskId);
      const row = completionRows(taskId).find((r) => r.id === completionId);
      if (row === undefined) return fail('not-found', 'That completion is not on this device.');
      const now = isoNow(ctx);
      // What the task was before the completion: this device's own record, else the state the log row implies (a completion made elsewhere moved a recurring task's due on from `satisfiedDue`).
      const prior = row.prior_json === null ? undefined : JSON.parse(row.prior_json) as { status: LocalTask['status']; due: string | null; completedAt: string | null };
      const previous = prior ?? { status: 'todo' as const, due: row.satisfied_due ?? task.due, completedAt: null };
      const planned = planTaskCompleteUndo(previous, toCompletionRecord(row));
      const opId = guardedTx([taskId], () => {
        writeTaskFields(taskId, planned.local.changes as { status: LocalTask['status']; completed_at: string | null; due?: string | null }, now);
        db.prepare('UPDATE task_completions SET withdrawn = 1, local = 1 WHERE id = ?').run(completionId);
        refreshTaskReminders(ctx, taskId);
        return enqueue(ctx, planned.op, taskId);
      });
      return { opId, task: readLocalTask(db, taskId) };
    },

    skipTask(taskId, options = {}) {
      const task = taskOf(taskId);
      const now = isoNow(ctx);
      const planned = planTaskSkip({ id: taskId, status: task.status, due: task.due, completedAt: task.completedAt, recurrence: task.recurrence }, now, { tz: options.tz ?? DEFAULT_TZ, occurrencesSoFar: occurrences(taskId) });
      if (!planned.ok) return fail(planned.code, planned.message);
      const opId = guardedTx([taskId], () => {
        writeTaskFields(taskId, planned.local.changes, now);
        refreshTaskReminders(ctx, taskId);
        return enqueue(ctx, planned.op, taskId);
      });
      return { opId, task: readLocalTask(db, taskId) };
    },

    undoSkipTask(taskId) {
      const task = taskOf(taskId);
      const now = isoNow(ctx);
      // The due the skip replaced: carried by the newest unsent skip of this task. Without one (the skip already reached the Hub) the Hub restores it and its answer is adopted.
      const skip = allRows<{ envelope: string }>(db.prepare("SELECT envelope FROM outbox_ops WHERE item_id = ? AND op_type = 'task.skip' AND state IN ('pending', 'inflight') ORDER BY ord DESC LIMIT 1"), taskId)[0];
      const skipped = skip === undefined ? undefined : (JSON.parse(skip.envelope) as SaveSphereReplicaOpEnvelope).op;
      const previousDue = skipped !== undefined && skipped.type === 'task.skip' ? skipped.skippedDue ?? null : task.due;
      const planned = planTaskSkipUndo(taskId, { id: taskId, status: task.status, due: task.due, completedAt: task.completedAt, previousDue });
      const opId = guardedTx([taskId], () => {
        if (skip !== undefined) writeTaskFields(taskId, planned.local.changes, now);
        refreshTaskReminders(ctx, taskId);
        return enqueue(ctx, planned.op, taskId);
      });
      return { opId, task: readLocalTask(db, taskId) };
    },

    createReminder(itemId, at) {
      held(ctx, itemId);
      const now = isoNow(ctx);
      const id = `rem:${compact(ctx.newId())}`.slice(0, 128);
      const planned = planReminderCreate({ id, itemId, at, now });
      if (!planned.ok) return fail(planned.code, planned.message);
      const local = planned.local as Reminder;
      const opId = guardedTx([itemId], () => {
        writeReminder(db, local, { local: 1, withdrawn: 0, prior: null });
        return enqueue(ctx, planned.op, itemId);
      });
      return { opId, reminder: toReminderRecord(reminderRow(db, id)!) };
    },

    updateReminder(id, patch) {
      const row = reminderRow(db, id);
      if (row === undefined || row.withdrawn === 1) return fail('not-found', 'That reminder is not on this device.');
      const now = isoNow(ctx);
      const stored = toReminder(row);
      const planned = planReminderUpdate(stored, patch, now);
      if (!planned.ok) return fail(planned.code, planned.message);
      const local = planned.local as Reminder;
      const opId = guardedTx([row.item_id], () => {
        // The first unacknowledged local change remembers what a refusal goes back to.
        writeReminder(db, local, { local: 1, withdrawn: 0, prior: row.local === 1 && row.prior_json !== null ? row.prior_json : JSON.stringify(stored) });
        return enqueue(ctx, planned.op, row.item_id);
      });
      return { opId, reminder: toReminderRecord(reminderRow(db, id)!) };
    },

    deleteReminder(id) {
      const row = reminderRow(db, id);
      if (row === undefined || row.withdrawn === 1) return fail('not-found', 'That reminder is not on this device.');
      const planned = planReminderDelete(toReminder(row));
      if (!planned.ok) return fail(planned.code, planned.message);
      const opId = guardedTx([row.item_id], () => {
        db.prepare('UPDATE reminders SET withdrawn = 1, local = 1 WHERE id = ?').run(id);
        // A reminder this device made and the Hub never saw simply goes: its create operation is the only thing queued for it and a delete after it is harmless (the Hub reports `unchanged`).
        return enqueue(ctx, planned.op, row.item_id);
      });
      return { opId };
    },

    openJournal(period, localDate) {
      const ownerKey = getRow<{ owner_key: string | null }>(db.prepare('SELECT owner_key FROM replica_state WHERE id = 1'))?.owner_key ?? null;
      if (ownerKey === null) return fail('not-synced', 'This device has not synced with the Hub yet, so it cannot open a journal entry offline; sync once first.');
      const planned = planJournalOpen({ ownerKey, period, localDate });
      if (!planned.ok) return fail(planned.code, planned.message);
      const entry = planned.entry;
      if (entry === null) return fail('not-synced', 'This device has not synced with the Hub yet.');
      const have = itemRow(db, entry.id);
      if (have !== undefined && have.type !== 'journal') return fail('invalid', 'An item with that id already exists.');
      if (have !== undefined && have.trashed_at === null) {
        // A live entry: nothing to queue (the Hub's `journal.open` would answer `unchanged`).
        return { opId: null, itemId: entry.id, created: false, restored: false };
      }
      const now = isoNow(ctx);
      const opId = guardedTx([entry.id], () => {
        if (have === undefined) {
          db.prepare(`INSERT INTO items(item_id, type, title, pinned, archived, revision, created_at, updated_at, sync_state) VALUES(?, 'journal', ?, 0, 0, 1, ?, ?, 'pending')`).run(entry.id, entry.title, now, now);
        } else {
          const before = readItem(db, entry.id);
          if (before !== null) ensureBase(ctx, entry.id, before);
          db.prepare("UPDATE items SET trashed_at = NULL, updated_at = ?, sync_state = CASE WHEN sync_state = 'failed' THEN 'failed' ELSE 'pending' END WHERE item_id = ?").run(now, entry.id);
        }
        for (const p of entry.properties) {
          if (readStoredProperty(db, entry.id, p.propertyId) === undefined) writeOptimistic(db, entry.id, p.propertyId, p.propertyId.endsWith(':period') ? 'select' : 'date', p.value, now);
        }
        return enqueue(ctx, planned.op, entry.id);
      });
      return { opId, itemId: entry.id, created: have === undefined, restored: have !== undefined };
    },

    reviewCard(itemId, ordinal, rating, durationMs = 0) {
      const have = cardRow(db, itemId, ordinal);
      if (have === undefined) return fail('not-found', 'That card is not on this device.');
      held(ctx, itemId);
      const now = isoNow(ctx);
      const id = `rv-${compact(ctx.newId())}`.slice(0, 64);
      const created = getRow<{ created_at: string }>(db.prepare('SELECT created_at FROM items WHERE item_id = ?'), itemId)?.created_at ?? now;
      const log = allRows<{ id: string; item_id: string; ordinal: number; kind: 'review' | 'undo'; rating: number | null; reviewed_at: string; duration_ms: number; state_before: string | null; target_id: string | null }>(
        db.prepare('SELECT id, item_id, ordinal, kind, rating, reviewed_at, duration_ms, state_before, target_id FROM card_reviews WHERE item_id = ? AND ordinal = ?'), itemId, ordinal,
      ).map((r) => ({ id: r.id, itemId: r.item_id, ordinal: r.ordinal, kind: r.kind, rating: r.rating, reviewedAt: r.reviewed_at, durationMs: r.duration_ms, stateBefore: r.state_before === null ? null : JSON.parse(r.state_before) as never, targetId: r.target_id }));
      const planned = planCardReview({ itemId, ordinal, log, rating, at: now, id, durationMs, scheduler: cardScheduler(), createdAt: created });
      const opId = guardedTx([itemId], () => {
        const r = planned.local.row;
        db.prepare('INSERT INTO card_reviews(id, item_id, ordinal, kind, rating, reviewed_at, duration_ms, state_before, target_id, local) VALUES(?, ?, ?, ?, ?, ?, ?, ?, NULL, 1)')
          .run(r.id, itemId, ordinal, 'review', rating, r.reviewedAt, r.durationMs, JSON.stringify(planned.op.stateBefore));
        recomputeCard(ctx, itemId, ordinal);
        return enqueue(ctx, planned.op, itemId);
      });
      return { opId, reviewId: id, card: cardRow(db, itemId, ordinal) as CardRow };
    },

    undoReviewCard(itemId, ordinal) {
      if (cardRow(db, itemId, ordinal) === undefined) return fail('not-found', 'That card is not on this device.');
      held(ctx, itemId);
      const now = isoNow(ctx);
      const id = `un-${compact(ctx.newId())}`.slice(0, 64);
      const created = getRow<{ created_at: string }>(db.prepare('SELECT created_at FROM items WHERE item_id = ?'), itemId)?.created_at ?? now;
      const log = allRows<{ id: string; item_id: string; ordinal: number; kind: 'review' | 'undo'; rating: number | null; reviewed_at: string; duration_ms: number; state_before: string | null; target_id: string | null }>(
        db.prepare('SELECT id, item_id, ordinal, kind, rating, reviewed_at, duration_ms, state_before, target_id FROM card_reviews WHERE item_id = ? AND ordinal = ?'), itemId, ordinal,
      ).map((r) => ({ id: r.id, itemId: r.item_id, ordinal: r.ordinal, kind: r.kind, rating: r.rating, reviewedAt: r.reviewed_at, durationMs: r.duration_ms, stateBefore: r.state_before === null ? null : JSON.parse(r.state_before) as never, targetId: r.target_id }));
      const planned = planCardReviewUndo({ itemId, ordinal, log, at: now, id, scheduler: cardScheduler(), createdAt: created });
      if (!planned.ok) return fail(planned.code, planned.message);
      const opId = guardedTx([itemId], () => {
        const r = planned.local.row;
        db.prepare('INSERT INTO card_reviews(id, item_id, ordinal, kind, rating, reviewed_at, duration_ms, state_before, target_id, local) VALUES(?, ?, ?, ?, NULL, ?, 0, NULL, ?, 1)')
          .run(r.id, itemId, ordinal, 'undo', r.reviewedAt, r.targetId);
        recomputeCard(ctx, itemId, ordinal);
        return enqueue(ctx, planned.op, itemId);
      });
      return { opId, card: cardRow(db, itemId, ordinal) as CardRow };
    },
  };
}

/** `journalItemId` re-exported so the specs compare the Agent's offline id with the Hub's. */
export { journalItemId };
export const CARD_ROW_COLUMNS = CARD_COLUMNS;
