import type { SaveSphereReplicaOpEnvelope, SaveSphereReplicaOpOutcome, SaveSphereStructureOp } from '@dude-devtools/contracts/hub';
import type { ItemPropertyValue, Reminder } from '@dude-devtools/savesphere';
import { allRows } from '@dude-devtools/sqlite-store';
import type { ReplicaContext } from './replica-context.js';
import { isoNow } from './replica-context.js';
import {
  TASK_PROPS, clearPending, propertyDefOf, readPending, readStoredProperty, recomputeCard, reminderRow, toReminder, writePending, writeReminder, writeStoredProperty,
} from './replica-structure-store.js';

/**
 * What the Hub's answer does to the optimistic rows of a structure operation (32-SS5, Milestone 1021). `applyOpResults` (`replica-outbox.ts`) calls this inside its transaction, once per answered operation:
 *
 * - APPLIED: the Hub's outcome is adopted where nothing newer is queued for the same thing (the stored value and revision of a property, the task fields, the reminder row the Hub's merge kept), the `local` flag of a log row is cleared
 *   and a withdrawn row is removed. A property conflict is reported to the caller, which records it on the operation (state `conflict`) so the owner sees what lost.
 * - DUPLICATE (applied before): the same, without an outcome: the feed delivers the Hub's rows.
 * - REJECTED: the local change is rolled back, but only when no later queued operation touches the same thing (those were planned on top of it); the refusal reason and message stay on the operation until it is dismissed.
 *
 * A live operation is one in state `pending` or `inflight`.
 */

interface OpRow { op_id: string; op_type: string; item_id: string | null; envelope: string }

type StructureEnvelopeOp = SaveSphereStructureOp;

const isStructure = (type: string): boolean => /^(property|task|reminder|journal|card)\./.test(type);
export const isStructureOpType = isStructure;

/** The keys an operation changes locally: what "another live operation touches the same thing" compares. */
function keysOf(op: StructureEnvelopeOp): string[] {
  switch (op.type) {
    case 'property.set': case 'property.clear': return [`prop:${op.itemId}:${op.propertyId}`];
    case 'task.complete': case 'task.complete-undo': case 'task.skip': case 'task.skip-undo':
      return [TASK_PROPS.status, TASK_PROPS.due, TASK_PROPS.completedAt].map((p) => `prop:${op.taskId}:${p}`);
    case 'reminder.create': case 'reminder.update': case 'reminder.delete': return [`rem:${op.id}`];
    case 'journal.open': return [];
    case 'card.review': case 'card.review-undo': return [`card:${op.itemId}:${op.ordinal}`];
  }
}

function liveOpsExcept(ctx: ReplicaContext, opId: string): StructureEnvelopeOp[] {
  return allRows<{ envelope: string; op_type: string }>(ctx.db.prepare("SELECT envelope, op_type FROM outbox_ops WHERE state IN ('pending', 'inflight') AND op_id <> ?"), opId)
    .filter((r) => isStructure(r.op_type))
    .map((r) => (JSON.parse(r.envelope) as SaveSphereReplicaOpEnvelope).op as StructureEnvelopeOp);
}

const touchedByOthers = (others: readonly StructureEnvelopeOp[]): Set<string> => new Set(others.flatMap(keysOf));

function adoptProperty(ctx: ReplicaContext, others: ReadonlySet<string>, itemId: string, propertyId: string, value: ItemPropertyValue | null, revision: number, updatedAt: string | null): void {
  const { db } = ctx;
  const def = propertyDefOf(db, propertyId);
  if (others.has(`prop:${itemId}:${propertyId}`)) {
    // A later local edit stands on top of this one: the Hub's answer becomes the base it will be merged onto.
    if (readPending(db, itemId, propertyId) !== undefined) writePending(db, itemId, propertyId, { base: value, baseRevision: revision });
    return;
  }
  clearPending(db, itemId, propertyId);
  if (def === undefined) return;
  writeStoredProperty(db, itemId, propertyId, def.kind, value, revision, updatedAt ?? isoNow(ctx));
}

function restoreProperty(ctx: ReplicaContext, others: ReadonlySet<string>, itemId: string, propertyId: string): void {
  const { db } = ctx;
  const pending = readPending(db, itemId, propertyId);
  if (pending === undefined || others.has(`prop:${itemId}:${propertyId}`)) return;
  const def = propertyDefOf(db, propertyId);
  if (def !== undefined) writeStoredProperty(db, itemId, propertyId, def.kind, pending.base, pending.baseRevision, isoNow(ctx));
  clearPending(db, itemId, propertyId);
}

const TASK_PROPERTY_IDS = [TASK_PROPS.status, TASK_PROPS.due, TASK_PROPS.completedAt];

export interface ReconcileConflict { reason: string; message: string }

/** Adopts an applied outcome (or a duplicate's lack of one). Returns a conflict marker when a property value lost. */
export function reconcileApplied(ctx: ReplicaContext, row: OpRow, outcome: SaveSphereReplicaOpOutcome | undefined): ReconcileConflict | null {
  const { db } = ctx;
  const op = (JSON.parse(row.envelope) as SaveSphereReplicaOpEnvelope).op as StructureEnvelopeOp;
  const others = touchedByOthers(liveOpsExcept(ctx, row.op_id));
  switch (op.type) {
    case 'property.set': case 'property.clear': {
      const p = outcome?.property;
      if (p === undefined) { if (!others.has(`prop:${op.itemId}:${op.propertyId}`)) clearPending(db, op.itemId, op.propertyId); return null; }
      adoptProperty(ctx, others, op.itemId, op.propertyId, p.value as ItemPropertyValue | null, p.revision, p.updatedAt);
      return p.conflict === null ? null : {
        reason: p.conflict.reason,
        message: p.conflict.reason === 'limit-exceeded' ? 'The value you set could not be merged (it exceeded a limit); the Hub kept the other.' : 'Another device changed this value at the same time; the Hub kept the later edit.',
      };
    }
    case 'task.complete': case 'task.complete-undo': case 'task.skip': case 'task.skip-undo': {
      const t = outcome?.task;
      if (t !== undefined) {
        // The answer carries the item's revision, not each property's: the stored revision is kept and the feed's item-property rows (which follow) bring the real ones.
        const keep = (id: string): number => readStoredProperty(db, op.taskId, id)?.revision ?? readPending(db, op.taskId, id)?.baseRevision ?? 0;
        adoptProperty(ctx, others, op.taskId, TASK_PROPS.status, t.status, keep(TASK_PROPS.status), null);
        adoptProperty(ctx, others, op.taskId, TASK_PROPS.due, t.due, keep(TASK_PROPS.due), null);
        adoptProperty(ctx, others, op.taskId, TASK_PROPS.completedAt, t.completedAt, keep(TASK_PROPS.completedAt), null);
      } else for (const id of TASK_PROPERTY_IDS) if (!others.has(`prop:${op.taskId}:${id}`)) clearPending(db, op.taskId, id);
      if (op.type === 'task.complete') db.prepare('UPDATE task_completions SET local = 0, prior_json = NULL WHERE id = ?').run(op.id);
      if (op.type === 'task.complete-undo') db.prepare('DELETE FROM task_completions WHERE id = ?').run(op.completionId);
      return null;
    }
    case 'reminder.create': case 'reminder.update': {
      const have = reminderRow(db, op.id);
      const theirs = outcome?.reminder;
      if (have === undefined) return null;
      if (others.has(`rem:${op.id}`)) return null;
      if (theirs === undefined) { writeReminder(db, toReminder(have), { local: 0, withdrawn: 0, prior: null }); return null; }
      // The Hub's row is already the last-writer-wins result of every version it saw, ours included.
      writeReminder(db, { id: theirs.id, itemId: theirs.itemId, kind: theirs.kind, at: theirs.at, state: theirs.state, ...(theirs.snoozedUntil === null ? {} : { snoozedUntil: theirs.snoozedUntil }), updatedAt: theirs.updatedAt }, { local: 0, withdrawn: 0, prior: null });
      return null;
    }
    case 'reminder.delete': db.prepare('DELETE FROM reminders WHERE id = ?').run(op.id); return null;
    case 'journal.open':
      if (row.item_id !== null) for (const id of ['builtin:journal:date', 'builtin:journal:period']) clearPending(db, row.item_id, id);
      return null;
    case 'card.review': case 'card.review-undo': {
      db.prepare('UPDATE card_reviews SET local = 0 WHERE id = ?').run(op.id);
      if (outcome?.card !== undefined) db.prepare('UPDATE card_state SET revision = MAX(revision, ?) WHERE item_id = ? AND ordinal = ?').run(outcome.card.revision, op.itemId, op.ordinal);
      return null;
    }
  }
}

/** Rolls a refused operation's local change back (unless a later live operation stands on it). */
export function reconcileRejected(ctx: ReplicaContext, row: OpRow): void {
  const { db } = ctx;
  const op = (JSON.parse(row.envelope) as SaveSphereReplicaOpEnvelope).op as StructureEnvelopeOp;
  const others = touchedByOthers(liveOpsExcept(ctx, row.op_id));
  switch (op.type) {
    case 'property.set': case 'property.clear': restoreProperty(ctx, others, op.itemId, op.propertyId); return;
    case 'task.complete': case 'task.skip': case 'task.skip-undo': case 'task.complete-undo':
      for (const id of TASK_PROPERTY_IDS) restoreProperty(ctx, others, op.taskId, id);
      if (op.type === 'task.complete') db.prepare('DELETE FROM task_completions WHERE id = ? AND local = 1').run(op.id);
      if (op.type === 'task.complete-undo') db.prepare('UPDATE task_completions SET withdrawn = 0 WHERE id = ?').run(op.completionId);
      return;
    case 'reminder.create': if (!others.has(`rem:${op.id}`)) db.prepare('DELETE FROM reminders WHERE id = ? AND local = 1').run(op.id); return;
    case 'reminder.update': {
      const have = reminderRow(db, op.id);
      if (have === undefined || others.has(`rem:${op.id}`)) return;
      if (have.prior_json !== null) writeReminder(db, JSON.parse(have.prior_json) as Reminder, { local: 0, withdrawn: 0, prior: null });
      return;
    }
    case 'reminder.delete': db.prepare('UPDATE reminders SET withdrawn = 0 WHERE id = ?').run(op.id); return;
    case 'journal.open': return; // the item rows are handled by the outbox (a created entry is kept as failed until dismissed, a restore reverts to its base)
    case 'card.review': case 'card.review-undo':
      db.prepare('DELETE FROM card_reviews WHERE id = ? AND local = 1').run(op.id);
      recomputeCard(ctx, op.itemId, op.ordinal, true);
      return;
  }
}
