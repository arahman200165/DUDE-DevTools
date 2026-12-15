import type { SaveSphereReplicaOpEnvelope, SaveSphereReplicaOpOutcome, SaveSphereStructureOp } from '@dude-devtools/contracts/hub';
import type { Reminder } from '@dude-devtools/savesphere/reminder';
import type { ItemPropertyValue } from '@dude-devtools/savesphere/structure';
import type { SqlConnection } from '../storage/sql';
import type { ReplicaContext } from './context';
import { isoNow } from './context';
import {
  TASK_PROPS, clearPending, propertyDefOf, readPending, readStoredProperty, recomputeCard, reminderRow, toReminder, writePending, writeReminder, writeStoredProperty,
} from './structure-store';

/**
 * What the Hub's answer does to the optimistic rows of a structure operation (32-SS5, Milestone 1021): the twin of the Agent's `replica-structure-reconcile.ts`. `applyOpResults` (`outbox.ts`) calls this inside its
 * transaction, once per answered operation:
 *
 * - APPLIED: the Hub's outcome is adopted where nothing newer is queued for the same thing (the stored value and revision of a property, the task fields, the reminder row the Hub's merge kept), the `local` flag of a log row is
 *   cleared and a withdrawn row is removed. A property conflict is reported to the caller, which records it on the operation (state `conflict`) so the owner sees what lost.
 * - DUPLICATE (applied before): the same, without an outcome: the feed delivers the Hub's rows.
 * - REJECTED: the local change is rolled back, but only when no later queued operation touches the same thing (those were planned on top of it); the refusal reason and message stay on the operation until it is dismissed.
 *
 * A live operation is one in state `pending` or `inflight`.
 */

interface OpRow { op_id: string; op_type: string; item_id: string | null; envelope: string }

type StructureEnvelopeOp = SaveSphereStructureOp;

export const isStructureOpType = (type: string): boolean => /^(property|task|reminder|journal|card)\./.test(type);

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

async function liveOpsExcept(c: SqlConnection, opId: string): Promise<StructureEnvelopeOp[]> {
  return (await c.all<{ envelope: string; op_type: string }>("SELECT envelope, op_type FROM outbox_ops WHERE state IN ('pending', 'inflight') AND op_id <> ?", opId))
    .filter((r) => isStructureOpType(r.op_type))
    .map((r) => (JSON.parse(r.envelope) as SaveSphereReplicaOpEnvelope).op as StructureEnvelopeOp);
}

const touchedByOthers = (others: readonly StructureEnvelopeOp[]): Set<string> => new Set(others.flatMap(keysOf));

async function adoptProperty(c: SqlConnection, ctx: ReplicaContext, others: ReadonlySet<string>, itemId: string, propertyId: string, value: ItemPropertyValue | null, revision: number, updatedAt: string | null): Promise<void> {
  const def = await propertyDefOf(c, propertyId);
  if (others.has(`prop:${itemId}:${propertyId}`)) {
    // A later local edit stands on top of this one: the Hub's answer becomes the base it will be merged onto.
    if (await readPending(c, itemId, propertyId) !== undefined) await writePending(c, itemId, propertyId, { base: value, baseRevision: revision });
    return;
  }
  await clearPending(c, itemId, propertyId);
  if (def === undefined) return;
  await writeStoredProperty(c, itemId, propertyId, def.kind, value, revision, updatedAt ?? isoNow(ctx));
}

async function restoreProperty(c: SqlConnection, ctx: ReplicaContext, others: ReadonlySet<string>, itemId: string, propertyId: string): Promise<void> {
  const pending = await readPending(c, itemId, propertyId);
  if (pending === undefined || others.has(`prop:${itemId}:${propertyId}`)) return;
  const def = await propertyDefOf(c, propertyId);
  if (def !== undefined) await writeStoredProperty(c, itemId, propertyId, def.kind, pending.base, pending.baseRevision, isoNow(ctx));
  await clearPending(c, itemId, propertyId);
}

const TASK_PROPERTY_IDS = [TASK_PROPS.status, TASK_PROPS.due, TASK_PROPS.completedAt];

export interface ReconcileConflict { reason: string; message: string }

/** Adopts an applied outcome (or a duplicate's lack of one). Returns a conflict marker when a property value lost. */
export async function reconcileApplied(c: SqlConnection, ctx: ReplicaContext, row: OpRow, outcome: SaveSphereReplicaOpOutcome | undefined): Promise<ReconcileConflict | null> {
  const op = (JSON.parse(row.envelope) as SaveSphereReplicaOpEnvelope).op as StructureEnvelopeOp;
  const others = touchedByOthers(await liveOpsExcept(c, row.op_id));
  switch (op.type) {
    case 'property.set': case 'property.clear': {
      const p = outcome?.property;
      if (p === undefined) { if (!others.has(`prop:${op.itemId}:${op.propertyId}`)) await clearPending(c, op.itemId, op.propertyId); return null; }
      await adoptProperty(c, ctx, others, op.itemId, op.propertyId, p.value as ItemPropertyValue | null, p.revision, p.updatedAt);
      return p.conflict === null ? null : {
        reason: p.conflict.reason,
        message: p.conflict.reason === 'limit-exceeded' ? 'The value you set could not be merged (it exceeded a limit); the Hub kept the other.' : 'Another device changed this value at the same time; the Hub kept the later edit.',
      };
    }
    case 'task.complete': case 'task.complete-undo': case 'task.skip': case 'task.skip-undo': {
      const t = outcome?.task;
      if (t !== undefined) {
        // The answer carries the item's revision, not each property's: the stored revision is kept and the feed's item-property rows (which follow) bring the real ones.
        const keep = async (id: string): Promise<number> => (await readStoredProperty(c, op.taskId, id))?.revision ?? (await readPending(c, op.taskId, id))?.baseRevision ?? 0;
        await adoptProperty(c, ctx, others, op.taskId, TASK_PROPS.status, t.status, await keep(TASK_PROPS.status), null);
        await adoptProperty(c, ctx, others, op.taskId, TASK_PROPS.due, t.due, await keep(TASK_PROPS.due), null);
        await adoptProperty(c, ctx, others, op.taskId, TASK_PROPS.completedAt, t.completedAt, await keep(TASK_PROPS.completedAt), null);
      } else for (const id of TASK_PROPERTY_IDS) if (!others.has(`prop:${op.taskId}:${id}`)) await clearPending(c, op.taskId, id);
      if (op.type === 'task.complete') await c.run('UPDATE task_completions SET local = 0, prior_json = NULL WHERE id = ?', op.id);
      if (op.type === 'task.complete-undo') await c.run('DELETE FROM task_completions WHERE id = ?', op.completionId);
      return null;
    }
    case 'reminder.create': case 'reminder.update': {
      const have = await reminderRow(c, op.id);
      const theirs = outcome?.reminder;
      if (have === null) return null;
      if (others.has(`rem:${op.id}`)) return null;
      if (theirs === undefined) { await writeReminder(c, toReminder(have), { local: 0, withdrawn: 0, prior: null }); return null; }
      // The Hub's row is already the last-writer-wins result of every version it saw, ours included.
      await writeReminder(c, { id: theirs.id, itemId: theirs.itemId, kind: theirs.kind, at: theirs.at, state: theirs.state, ...(theirs.snoozedUntil === null ? {} : { snoozedUntil: theirs.snoozedUntil }), updatedAt: theirs.updatedAt }, { local: 0, withdrawn: 0, prior: null });
      return null;
    }
    case 'reminder.delete': await c.run('DELETE FROM reminders WHERE id = ?', op.id); return null;
    case 'journal.open':
      if (row.item_id !== null) for (const id of ['builtin:journal:date', 'builtin:journal:period']) await clearPending(c, row.item_id, id);
      return null;
    case 'card.review': case 'card.review-undo': {
      await c.run('UPDATE card_reviews SET local = 0 WHERE id = ?', op.id);
      if (outcome?.card !== undefined) await c.run('UPDATE card_state SET revision = MAX(revision, ?) WHERE item_id = ? AND ordinal = ?', outcome.card.revision, op.itemId, op.ordinal);
      return null;
    }
  }
}

/** Rolls a refused operation's local change back (unless a later live operation stands on it). */
export async function reconcileRejected(c: SqlConnection, ctx: ReplicaContext, row: OpRow): Promise<void> {
  const op = (JSON.parse(row.envelope) as SaveSphereReplicaOpEnvelope).op as StructureEnvelopeOp;
  const others = touchedByOthers(await liveOpsExcept(c, row.op_id));
  switch (op.type) {
    case 'property.set': case 'property.clear': await restoreProperty(c, ctx, others, op.itemId, op.propertyId); return;
    case 'task.complete': case 'task.skip': case 'task.skip-undo': case 'task.complete-undo':
      for (const id of TASK_PROPERTY_IDS) await restoreProperty(c, ctx, others, op.taskId, id);
      if (op.type === 'task.complete') await c.run('DELETE FROM task_completions WHERE id = ? AND local = 1', op.id);
      if (op.type === 'task.complete-undo') await c.run('UPDATE task_completions SET withdrawn = 0 WHERE id = ?', op.completionId);
      return;
    case 'reminder.create': if (!others.has(`rem:${op.id}`)) await c.run('DELETE FROM reminders WHERE id = ? AND local = 1', op.id); return;
    case 'reminder.update': {
      const have = await reminderRow(c, op.id);
      if (have === null || others.has(`rem:${op.id}`)) return;
      if (have.prior_json !== null) await writeReminder(c, JSON.parse(have.prior_json) as Reminder, { local: 0, withdrawn: 0, prior: null });
      return;
    }
    case 'reminder.delete': await c.run('UPDATE reminders SET withdrawn = 0 WHERE id = ?', op.id); return;
    case 'journal.open': return; // the item rows are handled by the outbox (a created entry is kept as failed until dismissed, a restore reverts to its base)
    case 'card.review': case 'card.review-undo':
      await c.run('DELETE FROM card_reviews WHERE id = ? AND local = 1', op.id);
      await recomputeCard(c, ctx, op.itemId, op.ordinal, true);
      return;
  }
}
