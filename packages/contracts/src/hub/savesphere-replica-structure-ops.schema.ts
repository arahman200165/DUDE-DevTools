import Type, { type Static } from 'typebox';
import { SAVESPHERE_ID_PATTERN } from './savesphere-notes.schema.js';
import { SaveSphereJournalOpenRequest } from './savesphere-journal-routes.schema.js';
import { SAVESPHERE_REMINDER_ID_PATTERN, SAVESPHERE_REMINDER_STATES, SaveSphereReminder } from './savesphere-reminders-routes.schema.js';
import { SAVESPHERE_CARD_ORDINAL_MAX, SAVESPHERE_CARD_REVIEW_ID_PATTERN, SaveSphereCardScheduling, SaveSphereCardState } from './savesphere-srs-routes.schema.js';
import { SAVESPHERE_TASK_COMPLETION_ID_PATTERN, SaveSphereTaskState, SaveSphereTimeZone } from './savesphere-tasks-routes.schema.js';
import { SAVESPHERE_STRUCTURE_ID_PATTERN, SaveSpherePropertyValue } from './savesphere-structure.schema.js';

/**
 * The structure operations a replica pushes through `POST /replica/ops` (32-SS5, Milestone 1021, PD-244, PD-247 to PD-250): offline edits of property values, task completion, reminders, the journal and card
 * reviews, applied by the Hub through its ordinary services (`apps/hub/src/savesphere/structure-ops.ts`) so validation, revisions, feed rows and audit are the ones of the owner routes. They travel in the SAME
 * envelope as the metadata operations (`opId` is the idempotency key per device, the envelope `at` is when the edit was made on the device); a payload field called `at` is the instant of the thing itself
 * (the completion, the review). A vault item has no `items` row, so every operation that names one is `rejected` with `not-found` and writes nothing.
 *
 * Merge rules (PD-244, PD-247 to PD-250), by operation:
 * - `property.set` / `property.clear`: the Hub's item-property write. A value at the stored revision applies as written; an older `baseRevision` merges three ways (multi-select and relation values as an ADD-WINS set,
 *   text on the Hub, which the replica ADOPTS from `outcome.property`, everything else last-writer-wins). A losing value is reported in `outcome.property.conflict`, never dropped silently.
 * - `task.complete`: the log of completions is a UNION by id. A completion that reaches a task that already moved on (done, or its `due` is no longer `satisfiedDue`) is added to the log only (`status: merged`)
 *   and moves no property. `task.complete-undo` withdraws one completion by id; `task.skip-undo` undoes the newest skip not undone.
 * - `reminder.update`: last writer wins by `updatedAt` (the portable `mergeReminder`); an older update changes nothing (`unchanged`, `outcome.reminder` is the winner the replica adopts).
 * - `journal.open`: idempotent by the deterministic entry id; two replicas that open one day converge on one item.
 * - `card.review` / `card.review-undo`: append-only union of the review log by id; `card_state` is recomputed by deterministic replay on the Hub.
 */

const Id = Type.String({ pattern: SAVESPHERE_ID_PATTERN });
const Instant = Type.String({ minLength: 1, maxLength: 40 });
const NullableInstant = Type.Union([Instant, Type.Null()]);
const StructureId = Type.String({ pattern: SAVESPHERE_STRUCTURE_ID_PATTERN });
const NullableValue = Type.Union([SaveSpherePropertyValue, Type.Null()]);
const CompletionId = Type.String({ pattern: SAVESPHERE_TASK_COMPLETION_ID_PATTERN });
const ReminderId = Type.String({ pattern: SAVESPHERE_REMINDER_ID_PATTERN });
const ReviewId = Type.String({ pattern: SAVESPHERE_CARD_REVIEW_ID_PATTERN });
const Ordinal = Type.Integer({ minimum: 0, maximum: SAVESPHERE_CARD_ORDINAL_MAX });
const strEnum = <T extends string>(values: readonly T[]) => Type.Unsafe<T>({ type: 'string', enum: [...values] });

export const SAVESPHERE_STRUCTURE_OP_TYPES = [
  'property.set', 'property.clear', 'task.complete', 'task.complete-undo', 'task.skip', 'task.skip-undo',
  'reminder.create', 'reminder.update', 'reminder.delete', 'journal.open', 'card.review', 'card.review-undo',
] as const;
export type SaveSphereStructureOpType = (typeof SAVESPHERE_STRUCTURE_OP_TYPES)[number];

export const SaveSphereStructureOp = Type.Union([
  Type.Object({ type: Type.Literal('property.set'), itemId: Id, propertyId: StructureId, value: SaveSpherePropertyValue, baseRevision: Type.Integer({ minimum: 0 }), base: Type.Optional(NullableValue) }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('property.clear'), itemId: Id, propertyId: StructureId, baseRevision: Type.Integer({ minimum: 0 }), base: Type.Optional(NullableValue) }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('task.complete'), taskId: Id, id: CompletionId, at: Instant, tz: Type.Optional(SaveSphereTimeZone), satisfiedDue: Type.Optional(NullableInstant) }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('task.complete-undo'), taskId: Id, completionId: CompletionId }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('task.skip'), taskId: Id, at: Instant, tz: Type.Optional(SaveSphereTimeZone), skippedDue: Type.Optional(NullableInstant) }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('task.skip-undo'), taskId: Id }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('reminder.create'), id: ReminderId, itemId: Id, at: Instant }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('reminder.update'), id: ReminderId, state: strEnum(SAVESPHERE_REMINDER_STATES), snoozedUntil: NullableInstant, updatedAt: Instant }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('reminder.delete'), id: ReminderId }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('journal.open'), ...SaveSphereJournalOpenRequest.properties }, { additionalProperties: false }),
  Type.Object({
    type: Type.Literal('card.review'), itemId: Id, ordinal: Ordinal, rating: Type.Integer({ minimum: 1, maximum: 4 }), id: ReviewId, at: Instant,
    durationMs: Type.Integer({ minimum: 0, maximum: 86_400_000 }), stateBefore: Type.Optional(SaveSphereCardScheduling),
  }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal('card.review-undo'), itemId: Id, ordinal: Ordinal, id: ReviewId, targetId: ReviewId, at: Instant }, { additionalProperties: false }),
]);
export type SaveSphereStructureOp = Static<typeof SaveSphereStructureOp>;

/** What a property operation left stored (the replica adopts it: a merged text is the Hub's), and the marker of a value that lost (`conflict`, with the losing value; null when nothing lost). `value` null: no stored value. */
export const SaveSphereReplicaPropertyOutcome = Type.Object({
  propertyId: StructureId,
  value: NullableValue,
  revision: Type.Integer({ minimum: 0 }),
  updatedAt: NullableInstant,
  conflict: Type.Union([Type.Object({ reason: strEnum(['concurrent-edit', 'limit-exceeded'] as const), lost: NullableValue }, { additionalProperties: false }), Type.Null()]),
}, { additionalProperties: false });
export type SaveSphereReplicaPropertyOutcome = Static<typeof SaveSphereReplicaPropertyOutcome>;

/**
 * The extra outcome members of the structure operations, all optional (the metadata operations carry none): `property` for `property.*`; `task` (the task's state after) and `completionId` for `task.*`;
 * `reminder` (the stored row after, for the replica to adopt) for `reminder.*` except delete; `itemId`, `created` and `restored` for `journal.open`; `card` (the derived state after the replay) for `card.*`.
 */
export const SaveSphereReplicaStructureOutcome = {
  property: Type.Optional(SaveSphereReplicaPropertyOutcome),
  task: Type.Optional(SaveSphereTaskState),
  completionId: Type.Optional(CompletionId),
  reminder: Type.Optional(SaveSphereReminder),
  itemId: Type.Optional(Id),
  created: Type.Optional(Type.Boolean()),
  restored: Type.Optional(Type.Boolean()),
  card: Type.Optional(SaveSphereCardState),
} as const;
