import type { SaveSphereReminder, SaveSphereReplicaOp, SaveSphereReplicaOpEnvelope, SaveSphereTaskCompletion } from '@dude-devtools/contracts/hub';
import { journalItemId } from '@dude-devtools/savesphere/journal';
import {
  planCardReview, planCardReviewUndo, planJournalOpen, planPropertyClear, planPropertySet, planReminderCreate, planReminderDelete, planReminderUpdate, planTaskComplete, planTaskCompleteUndo, planTaskSkip, planTaskSkipUndo,
} from '@dude-devtools/savesphere/replica-structure-ops';
import type { Reminder, ReminderState } from '@dude-devtools/savesphere/reminder';
import type { ItemPropertyValue } from '@dude-devtools/savesphere/structure';
import { pruneCompletions } from '@dude-devtools/savesphere/task';
import type { TaskCompletionRecord } from '@dude-devtools/savesphere/task';
import type { SqlConnection } from '../storage/sql';
import type { ReplicaContext } from './context';
import { inTransaction, isoNow, itemRow, readItem } from './context';
import { enqueue, ensureBase } from './outbox';
import { refreshTaskReminders } from './structure-reminders';
import {
  TASK_PROPS, cardRow, cardScheduler, propertyDefOf, readLocalTask, readPending, readStoredProperty, recomputeCard, reminderRow, toCompletionRecord, toReminder, toReminderRecord, writeOptimistic, writeReminder,
} from './structure-store';
import type { CardRow, CompletionRow, LocalTask } from './structure-store';
import { ReplicaError } from './types';
import type { ReplicaErrorCode } from './types';

/**
 * The optimistic structure edits of the Android replica (32-SS5, Milestone 1021, PD-247 to PD-250), the twin of the Agent's `replica-structure-edits.ts`: each one plans with the portable planner the Hub's applier agrees with,
 * writes the local rows and appends ONE outbox operation in the same transaction, and returns at once. The Hub's answer reconciles them later (`structure-reconcile.ts`). A refusal of a planner (a closed code) throws a
 * `ReplicaError` of that code and writes nothing.
 *
 * Property edits keep the revision the editor SAW (only the Hub moves it) and the Hub-confirmed value an unacknowledged edit stands on (`property_pending`), so a second offline edit names the same base and a feed row never
 * overwrites the optimistic value. A property edit is folded into the newest unsent operation of the same item and property.
 */

export interface StructureEditOptions { tz?: string }

const DEFAULT_TZ = 'UTC';
const COMPLETION_ID_PREFIX = 'cmp-';

const fail = (code: ReplicaErrorCode, message: string): never => { throw new ReplicaError(code, message); };

const compact = (id: string): string => id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 56);

export interface StructureEdits {
  setProperty(itemId: string, propertyId: string, value: unknown): Promise<{ opId: string | null; itemId: string; propertyId: string }>;
  clearProperty(itemId: string, propertyId: string): Promise<{ opId: string | null; itemId: string; propertyId: string }>;
  completeTask(taskId: string, options?: StructureEditOptions): Promise<{ opId: string; completion: SaveSphereTaskCompletion; task: LocalTask; advanced: boolean }>;
  undoCompleteTask(taskId: string, completionId: string): Promise<{ opId: string; task: LocalTask }>;
  skipTask(taskId: string, options?: StructureEditOptions): Promise<{ opId: string; task: LocalTask }>;
  undoSkipTask(taskId: string): Promise<{ opId: string; task: LocalTask }>;
  createReminder(itemId: string, at: string): Promise<{ opId: string; reminder: SaveSphereReminder }>;
  updateReminder(id: string, patch: { state: ReminderState; snoozedUntil?: string | null }): Promise<{ opId: string; reminder: SaveSphereReminder }>;
  deleteReminder(id: string): Promise<{ opId: string }>;
  /** Opens (creates or restores) the entry of a day or week under the id the Hub derives from the owner key; `not-synced` until the Hub has said the key. */
  openJournal(period: 'day' | 'week', localDate: string): Promise<{ opId: string | null; itemId: string; created: boolean; restored: boolean }>;
  reviewCard(itemId: string, ordinal: number, rating: 1 | 2 | 3 | 4, durationMs?: number): Promise<{ opId: string; reviewId: string; card: CardRow }>;
  undoReviewCard(itemId: string, ordinal: number): Promise<{ opId: string; card: CardRow }>;
}

interface LiveOp { op_id: string; ord: number; state: string; op_type: string; envelope: string }
interface LogRow { id: string; item_id: string; ordinal: number; kind: 'review' | 'undo'; rating: number | null; reviewed_at: string; duration_ms: number; state_before: string | null; target_id: string | null }

export function createStructureEdits(ctx: ReplicaContext): StructureEdits {
  const emit = (itemIds: readonly string[]): void => { ctx.emit({ kind: 'items', itemIds: [...itemIds] }); ctx.emit({ kind: 'outbox' }); };

  const held = async (c: SqlConnection, itemId: string, what = 'item'): Promise<NonNullable<Awaited<ReturnType<typeof itemRow>>>> => {
    const row = await itemRow(c, itemId);
    if (row === null) return fail('unknown-item', `This ${what} is not on this device.`);
    return row;
  };

  /** The newest live operation of an item (its folding target and its base source). */
  const newestLive = (c: SqlConnection, itemId: string): Promise<LiveOp | null> =>
    c.first<LiveOp>("SELECT op_id, ord, state, op_type, envelope FROM outbox_ops WHERE item_id = ? AND state IN ('pending', 'inflight') ORDER BY ord DESC LIMIT 1", itemId);

  /** What the editor saw: the Hub-confirmed value an unacknowledged edit stands on, else the stored one. */
  async function seenOf(c: SqlConnection, itemId: string, propertyId: string): Promise<{ value: ItemPropertyValue | null; revision: number }> {
    const pending = await readPending(c, itemId, propertyId);
    if (pending !== undefined) return { value: pending.base, revision: pending.baseRevision };
    const stored = await readStoredProperty(c, itemId, propertyId);
    return { value: stored?.value ?? null, revision: stored?.revision ?? 0 };
  }

  /** Queues a property operation: folded into the newest unsent operation of the same property, else appended. */
  async function queueProperty(c: SqlConnection, op: Extract<SaveSphereReplicaOp, { type: 'property.set' | 'property.clear' }>, at: string): Promise<string | null> {
    const last = await newestLive(c, op.itemId);
    if (last !== null && (last.op_type === 'property.set' || last.op_type === 'property.clear')) {
      const envelope = JSON.parse(last.envelope) as SaveSphereReplicaOpEnvelope;
      const old = envelope.op as typeof op;
      if (old.propertyId === op.propertyId && last.state === 'pending') {
        envelope.op = { ...op, baseRevision: old.baseRevision, base: old.base } as typeof op;
        envelope.at = at;
        await c.run('UPDATE outbox_ops SET envelope = ?, op_type = ?, updated_at = ? WHERE op_id = ?', JSON.stringify(envelope), op.type, at, last.op_id);
        return last.op_id;
      }
    }
    return enqueue(c, ctx, op, op.itemId);
  }

  async function writeProperty(c: SqlConnection, itemId: string, propertyId: string, value: ItemPropertyValue | null, now: string): Promise<{ opId: string | null }> {
    const def = await propertyDefOf(c, propertyId);
    if (def === undefined) return fail('unknown-property', 'That property is not defined on this device.');
    if (def.deleted) return fail('unknown-property', 'That property was deleted.');
    const seen = await seenOf(c, itemId, propertyId);
    const same = JSON.stringify(seen.value) === JSON.stringify(value) && await readPending(c, itemId, propertyId) === undefined;
    if (same) return { opId: null };
    const planned = value === null
      ? planPropertyClear({ itemId, propertyId, seen, now })
      : planPropertySet({ itemId, propertyId, def: { kind: def.kind, config: def.config }, seen, value, now });
    if (!planned.ok) {
      if (planned.code === 'empty') return writeProperty(c, itemId, propertyId, null, now);
      return fail(planned.code === 'computed-kind' ? 'computed-property' : 'invalid-value', planned.message);
    }
    await writeOptimistic(c, itemId, propertyId, def.kind, planned.local.value, now);
    return { opId: await queueProperty(c, planned.op as Extract<SaveSphereReplicaOp, { type: 'property.set' | 'property.clear' }>, now) };
  }

  const taskOf = async (c: SqlConnection, taskId: string): Promise<LocalTask> => {
    const row = await held(c, taskId, 'task');
    if (row.type !== 'task') return fail('invalid', 'That item is not a task.');
    return readLocalTask(c, taskId);
  };

  const writeTaskFields = async (c: SqlConnection, taskId: string, changes: { status: LocalTask['status']; completed_at: string | null; due?: string | null }, now: string): Promise<void> => {
    await writeOptimistic(c, taskId, TASK_PROPS.status, 'select', changes.status, now);
    await writeOptimistic(c, taskId, TASK_PROPS.completedAt, 'date', changes.completed_at, now);
    if (changes.due !== undefined) await writeOptimistic(c, taskId, TASK_PROPS.due, 'date', changes.due, now);
  };

  const completionRows = (c: SqlConnection, taskId: string): Promise<CompletionRow[]> =>
    c.all<CompletionRow>('SELECT id, task_id, completed_at, satisfied_due, local, withdrawn, prior_json FROM task_completions WHERE task_id = ? AND withdrawn = 0', taskId);

  const occurrences = async (c: SqlConnection, taskId: string): Promise<number> => (await completionRows(c, taskId)).length;

  const newCompletionId = (): string => `${COMPLETION_ID_PREFIX}${compact(ctx.newId())}`.slice(0, 64);

  async function tx<T>(itemIds: readonly string[], fn: (c: SqlConnection) => Promise<T>): Promise<T> {
    const out = await inTransaction(ctx, fn);
    emit(itemIds);
    return out;
  }

  const logOf = async (c: SqlConnection, itemId: string, ordinal: number) =>
    (await c.all<LogRow>('SELECT id, item_id, ordinal, kind, rating, reviewed_at, duration_ms, state_before, target_id FROM card_reviews WHERE item_id = ? AND ordinal = ?', itemId, ordinal))
      .map((r) => ({ id: r.id, itemId: r.item_id, ordinal: r.ordinal, kind: r.kind, rating: r.rating, reviewedAt: r.reviewed_at, durationMs: r.duration_ms, stateBefore: r.state_before === null ? null : JSON.parse(r.state_before) as never, targetId: r.target_id }));

  const createdOf = async (c: SqlConnection, itemId: string, fallback: string): Promise<string> => (await c.first<{ created_at: string }>('SELECT created_at FROM items WHERE item_id = ?', itemId))?.created_at ?? fallback;

  return {
    async setProperty(itemId, propertyId, value) {
      const now = isoNow(ctx);
      const out = await tx([itemId], async (c) => {
        await held(c, itemId);
        const written = await writeProperty(c, itemId, propertyId, value as ItemPropertyValue, now);
        if (propertyId === TASK_PROPS.due || propertyId === TASK_PROPS.status) await refreshTaskReminders(c, ctx, itemId);
        return written;
      });
      return { opId: out.opId, itemId, propertyId };
    },

    async clearProperty(itemId, propertyId) {
      const now = isoNow(ctx);
      const out = await tx([itemId], async (c) => {
        await held(c, itemId);
        const written = await writeProperty(c, itemId, propertyId, null, now);
        if (propertyId === TASK_PROPS.due || propertyId === TASK_PROPS.status) await refreshTaskReminders(c, ctx, itemId);
        return written;
      });
      return { opId: out.opId, itemId, propertyId };
    },

    async completeTask(taskId, options = {}) {
      const now = isoNow(ctx);
      const tz = options.tz ?? DEFAULT_TZ;
      const completionId = newCompletionId();
      return tx([taskId], async (c) => {
        const task = await taskOf(c, taskId);
        const planned = planTaskComplete({ id: taskId, status: task.status, due: task.due, completedAt: task.completedAt, recurrence: task.recurrence }, now, { completionId, tz, occurrencesSoFar: await occurrences(c, taskId) });
        if (!planned.ok) return fail(planned.code, planned.message);
        const record = planned.local.record as TaskCompletionRecord;
        const prior = JSON.stringify({ status: task.status, due: task.due, completedAt: task.completedAt });
        await writeTaskFields(c, taskId, planned.local.changes, now);
        await c.run('INSERT INTO task_completions(id, task_id, completed_at, satisfied_due, local, withdrawn, prior_json) VALUES(?, ?, ?, ?, 1, 0, ?)', record.id, taskId, record.completedAt, record.satisfiedDue, prior);
        const rows = await completionRows(c, taskId);
        const keep = new Set(pruneCompletions(rows.map(toCompletionRecord)).map((r) => r.id));
        for (const r of rows) if (!keep.has(r.id) && r.local === 0) await c.run('DELETE FROM task_completions WHERE id = ?', r.id);
        await refreshTaskReminders(c, ctx, taskId);
        const opId = await enqueue(c, ctx, planned.op, taskId);
        return { opId, completion: { id: record.id, taskId, completedAt: record.completedAt, satisfiedDue: record.satisfiedDue }, task: await readLocalTask(c, taskId), advanced: planned.local.advanced === true };
      });
    },

    async undoCompleteTask(taskId, completionId) {
      const now = isoNow(ctx);
      return tx([taskId], async (c) => {
        const task = await taskOf(c, taskId);
        const row = (await completionRows(c, taskId)).find((r) => r.id === completionId);
        if (row === undefined) return fail('not-found', 'That completion is not on this device.');
        // What the task was before the completion: this device's own record, else the state the log row implies (a completion made elsewhere moved a recurring task's due on from `satisfiedDue`).
        const prior = row.prior_json === null ? undefined : JSON.parse(row.prior_json) as { status: LocalTask['status']; due: string | null; completedAt: string | null };
        const previous = prior ?? { status: 'todo' as const, due: row.satisfied_due ?? task.due, completedAt: null };
        const planned = planTaskCompleteUndo(previous, toCompletionRecord(row));
        await writeTaskFields(c, taskId, planned.local.changes as { status: LocalTask['status']; completed_at: string | null; due?: string | null }, now);
        await c.run('UPDATE task_completions SET withdrawn = 1, local = 1 WHERE id = ?', completionId);
        await refreshTaskReminders(c, ctx, taskId);
        const opId = await enqueue(c, ctx, planned.op, taskId);
        return { opId, task: await readLocalTask(c, taskId) };
      });
    },

    async skipTask(taskId, options = {}) {
      const now = isoNow(ctx);
      return tx([taskId], async (c) => {
        const task = await taskOf(c, taskId);
        const planned = planTaskSkip({ id: taskId, status: task.status, due: task.due, completedAt: task.completedAt, recurrence: task.recurrence }, now, { tz: options.tz ?? DEFAULT_TZ, occurrencesSoFar: await occurrences(c, taskId) });
        if (!planned.ok) return fail(planned.code, planned.message);
        await writeTaskFields(c, taskId, planned.local.changes, now);
        await refreshTaskReminders(c, ctx, taskId);
        const opId = await enqueue(c, ctx, planned.op, taskId);
        return { opId, task: await readLocalTask(c, taskId) };
      });
    },

    async undoSkipTask(taskId) {
      const now = isoNow(ctx);
      return tx([taskId], async (c) => {
        const task = await taskOf(c, taskId);
        // The due the skip replaced: carried by the newest unsent skip of this task. Without one (the skip already reached the Hub) the Hub restores it and its answer is adopted.
        const skip = (await c.all<{ envelope: string }>("SELECT envelope FROM outbox_ops WHERE item_id = ? AND op_type = 'task.skip' AND state IN ('pending', 'inflight') ORDER BY ord DESC LIMIT 1", taskId))[0];
        const skipped = skip === undefined ? undefined : (JSON.parse(skip.envelope) as SaveSphereReplicaOpEnvelope).op;
        const previousDue = skipped !== undefined && skipped.type === 'task.skip' ? skipped.skippedDue ?? null : task.due;
        const planned = planTaskSkipUndo(taskId, { id: taskId, status: task.status, due: task.due, completedAt: task.completedAt, previousDue });
        if (skip !== undefined) await writeTaskFields(c, taskId, planned.local.changes, now);
        await refreshTaskReminders(c, ctx, taskId);
        const opId = await enqueue(c, ctx, planned.op, taskId);
        return { opId, task: await readLocalTask(c, taskId) };
      });
    },

    async createReminder(itemId, at) {
      const now = isoNow(ctx);
      const id = `rem:${compact(ctx.newId())}`.slice(0, 128);
      return tx([itemId], async (c) => {
        await held(c, itemId);
        const planned = planReminderCreate({ id, itemId, at, now });
        if (!planned.ok) return fail(planned.code, planned.message);
        await writeReminder(c, planned.local as Reminder, { local: 1, withdrawn: 0, prior: null });
        const opId = await enqueue(c, ctx, planned.op, itemId);
        return { opId, reminder: toReminderRecord((await reminderRow(c, id))!) };
      });
    },

    async updateReminder(id, patch) {
      const now = isoNow(ctx);
      let itemId = '';
      const out = await inTransaction(ctx, async (c) => {
        const row = await reminderRow(c, id);
        if (row === null || row.withdrawn === 1) return fail('not-found', 'That reminder is not on this device.');
        itemId = row.item_id;
        const stored = toReminder(row);
        const planned = planReminderUpdate(stored, patch, now);
        if (!planned.ok) return fail(planned.code, planned.message);
        // The first unacknowledged local change remembers what a refusal goes back to.
        await writeReminder(c, planned.local as Reminder, { local: 1, withdrawn: 0, prior: row.local === 1 && row.prior_json !== null ? row.prior_json : JSON.stringify(stored) });
        const opId = await enqueue(c, ctx, planned.op, row.item_id);
        return { opId, reminder: toReminderRecord((await reminderRow(c, id))!) };
      });
      emit([itemId]);
      return out;
    },

    async deleteReminder(id) {
      let itemId = '';
      const out = await inTransaction(ctx, async (c) => {
        const row = await reminderRow(c, id);
        if (row === null || row.withdrawn === 1) return fail('not-found', 'That reminder is not on this device.');
        itemId = row.item_id;
        const planned = planReminderDelete(toReminder(row));
        if (!planned.ok) return fail(planned.code, planned.message);
        await c.run('UPDATE reminders SET withdrawn = 1, local = 1 WHERE id = ?', id);
        // A reminder this device made and the Hub never saw simply goes: its create operation is the only thing queued for it and a delete after it is harmless (the Hub reports `unchanged`).
        return { opId: await enqueue(c, ctx, planned.op, row.item_id) };
      });
      emit([itemId]);
      return out;
    },

    async openJournal(period, localDate) {
      const ownerKey = (await ctx.db.first<{ owner_key: string | null }>('SELECT owner_key FROM replica_state WHERE id = 1'))?.owner_key ?? null;
      if (ownerKey === null) return fail('not-synced', 'This device has not synced with the Hub yet, so it cannot open a journal entry offline; sync once first.');
      const planned = planJournalOpen({ ownerKey, period, localDate });
      if (!planned.ok) return fail(planned.code, planned.message);
      const entry = planned.entry;
      if (entry === null) return fail('not-synced', 'This device has not synced with the Hub yet.');
      const now = isoNow(ctx);
      const out = await inTransaction(ctx, async (c) => {
        const have = await itemRow(c, entry.id);
        if (have !== null && have.type !== 'journal') return fail('invalid', 'An item with that id already exists.');
        // A live entry: nothing to queue (the Hub's `journal.open` would answer `unchanged`).
        if (have !== null && have.trashed_at === null) return { opId: null, itemId: entry.id, created: false, restored: false, changed: false };
        if (have === null) {
          await c.run(`INSERT INTO items(item_id, type, title, pinned, archived, revision, created_at, updated_at, sync_state) VALUES(?, 'journal', ?, 0, 0, 1, ?, ?, 'pending')`, entry.id, entry.title, now, now);
        } else {
          const before = await readItem(c, entry.id);
          if (before !== null) await ensureBase(c, entry.id, before);
          await c.run("UPDATE items SET trashed_at = NULL, updated_at = ?, sync_state = CASE WHEN sync_state = 'failed' THEN 'failed' ELSE 'pending' END WHERE item_id = ?", now, entry.id);
        }
        for (const p of entry.properties) {
          if (await readStoredProperty(c, entry.id, p.propertyId) === undefined) await writeOptimistic(c, entry.id, p.propertyId, p.propertyId.endsWith(':period') ? 'select' : 'date', p.value, now);
        }
        return { opId: await enqueue(c, ctx, planned.op, entry.id), itemId: entry.id, created: have === null, restored: have !== null, changed: true };
      });
      if (out.changed) emit([entry.id]);
      return { opId: out.opId, itemId: out.itemId, created: out.created, restored: out.restored };
    },

    async reviewCard(itemId, ordinal, rating, durationMs = 0) {
      const now = isoNow(ctx);
      const id = `rv-${compact(ctx.newId())}`.slice(0, 64);
      return tx([itemId], async (c) => {
        if (await cardRow(c, itemId, ordinal) === null) return fail('not-found', 'That card is not on this device.');
        await held(c, itemId);
        const planned = planCardReview({ itemId, ordinal, log: await logOf(c, itemId, ordinal), rating, at: now, id, durationMs, scheduler: cardScheduler(), createdAt: await createdOf(c, itemId, now) });
        const r = planned.local.row;
        await c.run('INSERT INTO card_reviews(id, item_id, ordinal, kind, rating, reviewed_at, duration_ms, state_before, target_id, local) VALUES(?, ?, ?, ?, ?, ?, ?, ?, NULL, 1)',
          r.id, itemId, ordinal, 'review', rating, r.reviewedAt, r.durationMs, JSON.stringify(planned.op.stateBefore));
        await recomputeCard(c, ctx, itemId, ordinal);
        const opId = await enqueue(c, ctx, planned.op, itemId);
        return { opId, reviewId: id, card: (await cardRow(c, itemId, ordinal)) as CardRow };
      });
    },

    async undoReviewCard(itemId, ordinal) {
      const now = isoNow(ctx);
      const id = `un-${compact(ctx.newId())}`.slice(0, 64);
      return tx([itemId], async (c) => {
        if (await cardRow(c, itemId, ordinal) === null) return fail('not-found', 'That card is not on this device.');
        await held(c, itemId);
        const planned = planCardReviewUndo({ itemId, ordinal, log: await logOf(c, itemId, ordinal), at: now, id, scheduler: cardScheduler(), createdAt: await createdOf(c, itemId, now) });
        if (!planned.ok) return fail(planned.code, planned.message);
        const r = planned.local.row;
        await c.run('INSERT INTO card_reviews(id, item_id, ordinal, kind, rating, reviewed_at, duration_ms, state_before, target_id, local) VALUES(?, ?, ?, ?, NULL, ?, 0, NULL, ?, 1)',
          r.id, itemId, ordinal, 'undo', r.reviewedAt, r.targetId);
        await recomputeCard(c, ctx, itemId, ordinal);
        const opId = await enqueue(c, ctx, planned.op, itemId);
        return { opId, card: (await cardRow(c, itemId, ordinal)) as CardRow };
      });
    },
  };
}

/** `journalItemId` re-exported so the specs compare this device's offline id with the Hub's. */
export { journalItemId };
