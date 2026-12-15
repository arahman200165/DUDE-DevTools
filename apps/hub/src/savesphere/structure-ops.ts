import type { SaveSphereReplicaPropertyOutcome, SaveSphereStructureOp } from '@dude-devtools/contracts/hub';
import { SaveSphereError, iso } from './context.js';
import type { SaveSphereActor, SaveSphereContext } from './context.js';
import type { CardsService } from './srs/cards-service.js';
import type { StructureServices } from './structure/index.js';
import type { MetadataOpOutcome } from './metadata-ops.js';
import { TASK_COMPLETED_AT_PROPERTY } from './structure/tasks-service.js';
import { clearedRevision, readStoredValue } from './structure/store.js';

/**
 * The structure operations a replica pushes (32-SS5, Milestone 1021, PD-244, PD-247 to PD-250; the wire schema is `savesphere-replica-structure-ops.schema.ts`, which documents each merge rule). Each is applied
 * through the EXISTING Hub service of its entity, so the validators, the revisions, the feed rows and the closed audit rows are the owner routes' own, and `applyOnce` (`metadata-ops.ts`) makes it at most once per
 * `(device, opId)`. A refused operation throws a `SaveSphereError` and leaves nothing behind; a MERGE is not a refusal: it is an applied operation whose outcome says how it landed (`merged`, `unchanged`, a property
 * `conflict` marker). A vault item has no `items` row, so every operation that names one answers `not-found`. Times a device reports are clamped to the Hub's clock: a clock that runs ahead never writes the future.
 */
export type StructureOp = SaveSphereStructureOp;

const STRUCTURE_TYPES: ReadonlySet<string> = new Set([
  'property.set', 'property.clear', 'task.complete', 'task.complete-undo', 'task.skip', 'task.skip-undo',
  'reminder.create', 'reminder.update', 'reminder.delete', 'journal.open', 'card.review', 'card.review-undo',
]);
export const isStructureOp = (op: { type: string }): op is StructureOp => STRUCTURE_TYPES.has(op.type);

/** What the applier needs beyond the notes services: the owner key of the journal ids (the owner id) and the flashcard service (it needs the document store, so it is built by the route). */
export interface StructureOpContext {
  ownerKey?: string;
  cards?: CardsService;
}

export function applyStructureOp(ctx: SaveSphereContext, structure: StructureServices, deviceId: string, op: StructureOp, editedAt: string, context: StructureOpContext): MetadataOpOutcome {
  const actor: SaveSphereActor = { kind: 'device', id: deviceId };
  const { db } = ctx;
  const parse = (text: string, what: string): number => {
    const ms = Date.parse(text);
    if (Number.isNaN(ms)) throw new SaveSphereError('invalid', `${what} is not a valid date.`);
    return Math.min(ms, ctx.now());
  };

  switch (op.type) {
    case 'property.set':
    case 'property.clear': {
      parse(editedAt, 'The edit time');
      const result = structure.itemProperties.write(op.itemId, [{
        propertyId: op.propertyId, value: op.type === 'property.set' ? op.value : null, basedOnRevision: op.baseRevision, ...(op.base === undefined ? {} : { base: op.base }), at: editedAt,
      }], actor).results[0]!;
      const property: SaveSphereReplicaPropertyOutcome = {
        propertyId: result.propertyId, value: result.value as SaveSphereReplicaPropertyOutcome['value'], revision: result.revision, updatedAt: result.updatedAt,
        conflict: result.conflict === null ? null : { reason: result.conflict.reason, lost: result.conflict.lost as SaveSphereReplicaPropertyOutcome['value'] },
      };
      return { type: op.type, status: result.status === 'cleared' ? 'applied' : result.status, property };
    }

    case 'task.complete': {
      const before = structure.tasks.state(op.taskId);
      if (before === undefined) throw new SaveSphereError(db.prepare('SELECT 1 AS x FROM items WHERE id = ?').get(op.taskId) === undefined ? 'not-found' : 'invalid', 'That task does not exist.');
      const completedMs = parse(op.at, 'The completion time');
      // The log is a union: a completion of an occurrence the task already moved past (done, or `due` is no longer the one the replica satisfied) joins the log and changes nothing else.
      const movedOn = before.status === 'done' || (op.satisfiedDue !== undefined && before.due !== op.satisfiedDue);
      if (movedOn) {
        const added = structure.tasks.appendCompletion({ id: op.id, taskId: op.taskId, completedAt: iso(completedMs), satisfiedDue: op.satisfiedDue === undefined ? before.due : op.satisfiedDue }, actor);
        // `completed_at` is the LATEST completion (PD-247), so the task reads the same whichever replica's completion arrived first.
        if (added && (before.completedAt === null || completedMs > Date.parse(before.completedAt))) {
          const stored = readStoredValue(db, op.taskId, TASK_COMPLETED_AT_PROPERTY, 'date');
          structure.itemProperties.write(op.taskId, [{ propertyId: TASK_COMPLETED_AT_PROPERTY, value: iso(completedMs), basedOnRevision: stored?.revision ?? clearedRevision(db, op.taskId, TASK_COMPLETED_AT_PROPERTY) }], actor);
        }
        return { type: op.type, status: added ? 'merged' : 'unchanged', completionId: op.id, task: structure.tasks.state(op.taskId)! };
      }
      const done = structure.tasks.complete(op.taskId, { now: completedMs, id: op.id, ...(op.tz === undefined ? {} : { tz: op.tz }) }, actor);
      return { type: op.type, status: done.replayed ? 'unchanged' : 'applied', completionId: op.id, task: done.task };
    }

    case 'task.complete-undo': {
      const undone = structure.tasks.withdrawCompletion(op.taskId, op.completionId, actor);
      return { type: op.type, status: undone.outcome === 'none' ? 'unchanged' : undone.outcome === 'withdrawn' ? 'merged' : 'applied', completionId: op.completionId, task: undone.task };
    }

    case 'task.skip': {
      const before = structure.tasks.state(op.taskId);
      if (before === undefined) throw new SaveSphereError('not-found', 'That task does not exist.');
      // The occurrence the replica skipped is no longer the current one (another replica skipped or completed it first): nothing to do.
      if (op.skippedDue !== undefined && before.due !== op.skippedDue) return { type: op.type, status: 'unchanged', task: before };
      const skipped = structure.tasks.skip(op.taskId, { now: parse(op.at, 'The skip time'), ...(op.tz === undefined ? {} : { tz: op.tz }) }, actor);
      return { type: op.type, status: 'applied', task: skipped.task };
    }

    case 'task.skip-undo': {
      const state = structure.tasks.state(op.taskId);
      if (state === undefined) throw new SaveSphereError('not-found', 'That task does not exist.');
      const revisionId = structure.tasks.latestSkipRevision(op.taskId);
      if (revisionId === null) return { type: op.type, status: 'unchanged', task: state };
      return { type: op.type, status: 'applied', task: structure.tasks.undoSkip(op.taskId, { revisionId }, actor).task };
    }

    case 'reminder.create': {
      const existing = structure.reminders.get(op.id);
      const reminder = structure.reminders.createCustom(op.itemId, { at: op.at, id: op.id }, actor);
      return { type: op.type, status: existing === undefined ? 'applied' : 'unchanged', reminder };
    }

    case 'reminder.update': {
      const now = parse(op.updatedAt, 'The update time');
      const before = structure.reminders.get(op.id);
      const reminder = structure.reminders.update(op.id, { state: op.state, ...(op.snoozedUntil === null ? {} : { snoozedUntil: op.snoozedUntil }) }, actor, { now, asVersion: true });
      return { type: op.type, status: before !== undefined && JSON.stringify(before) === JSON.stringify(reminder) ? 'unchanged' : 'applied', reminder };
    }

    case 'reminder.delete': {
      if (structure.reminders.get(op.id) === undefined) return { type: op.type, status: 'unchanged' };
      structure.reminders.delete(op.id, actor);
      return { type: op.type, status: 'applied' };
    }

    case 'journal.open': {
      if (context.ownerKey === undefined) throw new SaveSphereError('invalid', 'The Hub has no owner to derive a journal entry id from.');
      const opened = structure.journal.open({ period: op.period, localDate: op.localDate, ownerKey: context.ownerKey }, actor);
      return { type: op.type, status: opened.created ? 'applied' : 'unchanged', itemId: opened.item.id, created: opened.created, restored: opened.restored };
    }

    case 'card.review':
    case 'card.review-undo': {
      if (context.cards === undefined) throw new SaveSphereError('invalid', 'Flashcards are not available on this Hub right now.');
      const entry = op.type === 'card.review'
        ? { id: op.id, itemId: op.itemId, ordinal: op.ordinal, kind: 'review', rating: op.rating, reviewedAt: op.at, durationMs: op.durationMs, stateBefore: op.stateBefore ?? null, targetId: null }
        : { id: op.id, itemId: op.itemId, ordinal: op.ordinal, kind: 'undo', rating: null, reviewedAt: op.at, durationMs: 0, stateBefore: null, targetId: op.targetId };
      const appended = context.cards.appendReviews([entry], actor);
      const refused = appended.rejected[0];
      if (refused !== undefined) {
        const message = { invalid: 'The review is not valid.', future: 'The review is dated in the future.', 'unknown-card': 'That card does not exist.', conflict: 'A different review already has this id.' }[refused.reason];
        throw new SaveSphereError(refused.reason === 'unknown-card' ? 'not-found' : refused.reason === 'conflict' ? 'exists' : 'invalid', message);
      }
      const card = context.cards.card(op.itemId, op.ordinal);
      return { type: op.type, status: appended.appended === 0 ? 'unchanged' : 'applied', ...(card === undefined ? {} : { card }) };
    }
  }
  // Unreachable for a validated union; a corrupted caller is refused like any other unknown operation.
  throw new SaveSphereError('invalid', 'Unknown structure operation.');
}
