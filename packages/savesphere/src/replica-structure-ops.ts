import { dismiss, markFired, mergeReminder, snooze } from './reminder.js';
import type { Reminder, ReminderState } from './reminder.js';
import { journalItemId, journalKeyDate, journalTitle, isJournalPeriod, isLocalDate } from './journal.js';
import type { JournalPeriod } from './journal.js';
import { validatePropertyValue } from './property-value.js';
import type { PropertyValueDef, PropertyValueErrorCode } from './property-value.js';
import { makeAdvanceDue } from './recurrence.js';
import type { ItemPropertyValue } from './structure.js';
import { completeTask, uncompleteTask } from './task.js';
import type { TaskChanges, TaskCompletionRecord, TaskSnapshot, TaskStatus } from './task.js';

/**
 * The replica side of the structure operations (32-SS5, Milestone 1021, PD-244, PD-247 to PD-250): pure planners that, from the rows a replica holds, produce BOTH the operation payload the Hub applies
 * (the wire shape of `savesphere-replica-structure-ops.schema.ts`, which the Hub's specs hold this file to) AND the optimistic local change, so the Device Agent and the Android app cannot drift. Nothing here
 * reads a clock, a random source or a host global: `now` is an ISO instant and ids are minted by the caller. The planners REUSE the portable engines (`completeTask`, `makeAdvanceDue`, the reminder
 * transitions and `mergeReminder`, `journalItemId`), so the local state a replica shows is the state the Hub reaches. The card planners take a structural scheduler (`CardScheduler`, which the
 * `@dude-devtools/savesphere-srs` scheduler satisfies) because this package must not depend on it.
 *
 * A replica holds the Hub's last answer and shows its own pending edits on top. After the operation is applied the Hub's outcome is adopted (a merged text, a reminder the Hub's merge kept, the derived
 * card state); the planners never need the answer to be right, only the same function the Hub runs.
 */

export const STRUCTURE_PROPERTY_IDS = {
  taskStatus: 'builtin:task:status',
  taskDue: 'builtin:task:due',
  taskCompletedAt: 'builtin:task:completed_at',
  taskRecurrence: 'builtin:task:recurrence',
  journalDate: 'builtin:journal:date',
  journalPeriod: 'builtin:journal:period',
} as const;

export type ReplicaStructureOp =
  | { type: 'property.set'; itemId: string; propertyId: string; value: ItemPropertyValue; baseRevision: number; base: ItemPropertyValue | null }
  | { type: 'property.clear'; itemId: string; propertyId: string; baseRevision: number; base: ItemPropertyValue | null }
  | { type: 'task.complete'; taskId: string; id: string; at: string; tz?: string; satisfiedDue: string | null }
  | { type: 'task.complete-undo'; taskId: string; completionId: string }
  | { type: 'task.skip'; taskId: string; at: string; tz?: string; skippedDue: string | null }
  | { type: 'task.skip-undo'; taskId: string }
  | { type: 'reminder.create'; id: string; itemId: string; at: string }
  | { type: 'reminder.update'; id: string; state: ReminderState; snoozedUntil: string | null; updatedAt: string }
  | { type: 'reminder.delete'; id: string }
  | { type: 'journal.open'; period: JournalPeriod; localDate: string }
  | { type: 'card.review'; itemId: string; ordinal: number; rating: 1 | 2 | 3 | 4; id: string; at: string; durationMs: number; stateBefore: WireCardScheduling }
  | { type: 'card.review-undo'; itemId: string; ordinal: number; id: string; targetId: string; at: string };

/** A refused plan: nothing was changed and no operation is queued. */
export interface PlanRefused<C extends string> { ok: false; code: C; message: string }
const refuse = <C extends string>(code: C, message: string): PlanRefused<C> => ({ ok: false, code, message });

// ---- Properties -------------------------------------------------------------------------------------------------------------------------------------

/** The value the editor saw: what the replica holds for the property. `revision` is the revision of the stored value (or of its tombstone: 0 when it never had one). */
export interface PropertySeen { value: ItemPropertyValue | null; revision: number }

/** The optimistic local row after a property edit: the revision stays the one the editor saw (only the Hub moves it), so a second offline edit still names the revision it was based on. */
export interface PropertyLocalChange { itemId: string; propertyId: string; value: ItemPropertyValue | null; revision: number; updatedAt: string }

export type PropertyPlan =
  | { ok: true; op: Extract<ReplicaStructureOp, { type: 'property.set' | 'property.clear' }>; local: PropertyLocalChange }
  | PlanRefused<PropertyValueErrorCode>;

/** Plans setting a property value. The value is validated with the ONE portable validator (`validatePropertyValue`); an invalid one is refused here and never queued. An empty text is a clear. */
export function planPropertySet(input: { itemId: string; propertyId: string; def: PropertyValueDef; seen: PropertySeen; value: unknown; now: string }): PropertyPlan {
  const checked = validatePropertyValue(input.def, input.value);
  if (!checked.ok) return refuse(checked.code, checked.message);
  return {
    ok: true,
    op: { type: 'property.set', itemId: input.itemId, propertyId: input.propertyId, value: checked.value, baseRevision: input.seen.revision, base: input.seen.value },
    local: { itemId: input.itemId, propertyId: input.propertyId, value: checked.value, revision: input.seen.revision, updatedAt: input.now },
  };
}

/** Plans clearing a property value. */
export function planPropertyClear(input: { itemId: string; propertyId: string; seen: PropertySeen; now: string }): Extract<PropertyPlan, { ok: true }> {
  return {
    ok: true,
    op: { type: 'property.clear', itemId: input.itemId, propertyId: input.propertyId, baseRevision: input.seen.revision, base: input.seen.value },
    local: { itemId: input.itemId, propertyId: input.propertyId, value: null, revision: input.seen.revision, updatedAt: input.now },
  };
}

// ---- Tasks ------------------------------------------------------------------------------------------------------------------------------------------

/** The stored task fields a plan reads. `recurrence` is the stored `builtin:task:recurrence` text. */
export interface PlannedTask { id: string; status: TaskStatus; due: string | null; completedAt: string | null; recurrence?: string | null }

/** The property writes a completion or a skip makes locally, with the log row of a completion. */
export interface TaskLocalChange { changes: TaskChanges; record?: TaskCompletionRecord; advanced?: boolean }

export type TaskPlan<O extends ReplicaStructureOp> = { ok: true; op: O; local: TaskLocalChange } | PlanRefused<'already-finished' | 'not-recurring' | 'series-over'>;

/**
 * Plans completing a task at `now`. `completionId` is minted by the caller (a UUIDv7 or any id the Hub's completion-id pattern accepts); `occurrencesSoFar` is the number of completions the replica holds for the task
 * plus its skips (the one in hand is added here), like the Hub counts. A task that is already done or cancelled is refused, as the Hub refuses it; the operation carries `satisfiedDue` so a completion that reaches a task
 * that another replica already advanced joins the log without moving the task again.
 */
export function planTaskComplete(task: PlannedTask, now: string, options: { completionId: string; tz: string; occurrencesSoFar?: number }): TaskPlan<Extract<ReplicaStructureOp, { type: 'task.complete' }>> {
  if (task.status === 'done' || task.status === 'cancelled') return refuse('already-finished', `That task is already ${task.status}.`);
  const advance = task.recurrence === undefined || task.recurrence === null ? undefined : makeAdvanceDue(task.recurrence, { tz: options.tz, now, occurrencesSoFar: (options.occurrencesSoFar ?? 0) + 1 });
  const done = completeTask({ id: task.id, status: task.status, due: task.due, completedAt: task.completedAt }, now, { id: options.completionId, ...(advance === undefined ? {} : { advanceDue: advance }) });
  return {
    ok: true,
    op: { type: 'task.complete', taskId: task.id, id: options.completionId, at: now, tz: options.tz, satisfiedDue: task.due },
    local: { changes: done.changes, record: done.record, advanced: done.advanced },
  };
}

/** Plans undoing a completion this replica made: the snapshot is what the task was BEFORE it (the caller keeps it, as the Hub's revision does), the record is the log row to withdraw. */
export function planTaskCompleteUndo(previous: TaskSnapshot, record: TaskCompletionRecord): { ok: true; op: Extract<ReplicaStructureOp, { type: 'task.complete-undo' }>; local: TaskLocalChange & { removeCompletionId: string } } {
  const undo = uncompleteTask(previous, record);
  return { ok: true, op: { type: 'task.complete-undo', taskId: record.taskId, completionId: record.id }, local: { changes: undo.changes, removeCompletionId: undo.removeCompletionId } };
}

/** Plans skipping the current occurrence of a recurring task: `due` moves to the first occurrence after `now`, no completion row. */
export function planTaskSkip(task: PlannedTask, now: string, options: { tz: string; occurrencesSoFar?: number }): TaskPlan<Extract<ReplicaStructureOp, { type: 'task.skip' }>> {
  if (task.status === 'done' || task.status === 'cancelled') return refuse('already-finished', `That task is already ${task.status}.`);
  if (task.recurrence === undefined || task.recurrence === null) return refuse('not-recurring', 'That task does not recur.');
  const next = makeAdvanceDue(task.recurrence, { tz: options.tz, now, occurrencesSoFar: (options.occurrencesSoFar ?? 0) + 1, catchUp: true })(task.due);
  if (next === null) return refuse('series-over', 'That task has no occurrence left to skip to.');
  return { ok: true, op: { type: 'task.skip', taskId: task.id, at: now, tz: options.tz, skippedDue: task.due }, local: { changes: { status: task.status, completed_at: task.completedAt, due: next } } };
}

/** Plans undoing the newest skip: `previousDue` is the due the skip replaced. */
export function planTaskSkipUndo(taskId: string, previous: PlannedTask & { previousDue: string | null }): { ok: true; op: Extract<ReplicaStructureOp, { type: 'task.skip-undo' }>; local: TaskLocalChange } {
  return { ok: true, op: { type: 'task.skip-undo', taskId }, local: { changes: { status: previous.status, completed_at: previous.completedAt, due: previous.previousDue } } };
}

// ---- Reminders --------------------------------------------------------------------------------------------------------------------------------------

export type ReplicaReminderPlan<O extends ReplicaStructureOp> = { ok: true; op: O; local: Reminder | null } | PlanRefused<'invalid-time' | 'unchanged'>;

/** Plans a CUSTOM reminder on an item (`id` minted by the caller). */
export function planReminderCreate(input: { id: string; itemId: string; at: string; now: string }): ReplicaReminderPlan<Extract<ReplicaStructureOp, { type: 'reminder.create' }>> {
  if (Number.isNaN(Date.parse(input.at))) return refuse('invalid-time', 'The reminder time is not a valid date.');
  return { ok: true, op: { type: 'reminder.create', id: input.id, itemId: input.itemId, at: input.at }, local: { id: input.id, itemId: input.itemId, kind: 'custom', at: input.at, state: 'pending', updatedAt: input.now } };
}

/**
 * Plans a snooze, a dismissal, a fired mark or a reset of a reminder, merged last-writer-wins like the Hub (`mergeReminder`): an update older than the stored row changes nothing (`unchanged`). The operation carries the
 * merged state and its `updatedAt`, so applying it on the Hub reaches the same row.
 */
export function planReminderUpdate(stored: Reminder, patch: { state: ReminderState; snoozedUntil?: string | null }, now: string): ReplicaReminderPlan<Extract<ReplicaStructureOp, { type: 'reminder.update' }>> {
  let candidate: Reminder = stored;
  if (patch.state === 'snoozed') {
    if (patch.snoozedUntil === undefined || patch.snoozedUntil === null || Number.isNaN(Date.parse(patch.snoozedUntil))) return refuse('invalid-time', 'A snooze needs the time it ends.');
    candidate = snooze(candidate, patch.snoozedUntil, now);
  } else if (patch.state === 'dismissed') candidate = dismiss(candidate, now);
  else if (patch.state === 'fired') candidate = markFired(candidate, now);
  else if (patch.state === 'pending' && candidate.state !== 'pending') {
    const { snoozedUntil: _gone, ...rest } = candidate;
    void _gone;
    candidate = { ...rest, state: 'pending', updatedAt: now };
  }
  const merged = mergeReminder(stored, candidate);
  if (merged === stored) return refuse('unchanged', 'The reminder is already like that.');
  return { ok: true, op: { type: 'reminder.update', id: merged.id, state: merged.state, snoozedUntil: merged.snoozedUntil ?? null, updatedAt: merged.updatedAt }, local: merged };
}

/** Plans deleting a custom reminder (a derived one is dismissed instead: the caller decides by `kind`). */
export function planReminderDelete(stored: Reminder): { ok: true; op: Extract<ReplicaStructureOp, { type: 'reminder.delete' }> } | PlanRefused<'derived'> {
  if (stored.kind !== 'custom') return refuse('derived', 'A derived reminder follows its task: dismiss it instead.');
  return { ok: true, op: { type: 'reminder.delete', id: stored.id } };
}

// ---- Journal ----------------------------------------------------------------------------------------------------------------------------------------

export interface JournalLocalEntry { id: string; type: 'journal'; title: string; properties: ReadonlyArray<{ propertyId: string; value: string }> }

/**
 * Plans opening the entry of a day or week. The id is the deterministic `journalItemId` of the owner key (the Hub's `ownerKey` of the replica state), so two replicas that open one day offline create ONE item. The
 * `entry` is what to create locally when no item with that id exists (a trashed one is the caller's to restore); it is null while the owner key is unknown, and the operation is then queued without a local copy.
 */
export function planJournalOpen(input: { ownerKey?: string | null; period: JournalPeriod; localDate: string }): { ok: true; op: Extract<ReplicaStructureOp, { type: 'journal.open' }>; keyDate: string; entry: JournalLocalEntry | null } | PlanRefused<'invalid-date'> {
  if (!isJournalPeriod(input.period) || !isLocalDate(input.localDate)) return refuse('invalid-date', 'The date must be a calendar date, YYYY-MM-DD.');
  const keyDate = journalKeyDate(input.period, input.localDate);
  if (!isLocalDate(keyDate)) return refuse('invalid-date', 'That week starts before 1970, the first supported date.');
  const op = { type: 'journal.open', period: input.period, localDate: input.localDate } as const;
  if (input.ownerKey === undefined || input.ownerKey === null || input.ownerKey.length === 0) return { ok: true, op, keyDate, entry: null };
  return {
    ok: true, op, keyDate,
    entry: {
      id: journalItemId({ ownerKey: input.ownerKey, period: input.period, localDate: keyDate }), type: 'journal', title: journalTitle(input.period, keyDate),
      properties: [{ propertyId: STRUCTURE_PROPERTY_IDS.journalDate, value: keyDate }, { propertyId: STRUCTURE_PROPERTY_IDS.journalPeriod, value: input.period }],
    },
  };
}

// ---- Card reviews -----------------------------------------------------------------------------------------------------------------------------------

/** The scheduling state of a card as the srs scheduler holds it (`lastReview` optional). Structural: the `CardState` of `@dude-devtools/savesphere-srs` satisfies it. */
export interface SchedulerCardState {
  due: string; stability: number; difficulty: number; elapsedDays: number; scheduledDays: number; learningStep: number; reps: number; lapses: number;
  state: 'new' | 'learning' | 'review' | 'relearning'; lastReview?: string;
}

/** The scheduling state as it travels (`lastReview` always present). */
export type WireCardScheduling = Omit<SchedulerCardState, 'lastReview'> & { lastReview: string | null };

/** The slice of the srs `Scheduler` the planners use. */
export interface CardScheduler {
  newCardState(now?: Date | string): SchedulerCardState;
  review(state: SchedulerCardState, rating: 1 | 2 | 3 | 4, at: Date | string, durationMs?: number): { state: SchedulerCardState; logEntry: { stateBefore: SchedulerCardState } };
}

export const toWireScheduling = (state: SchedulerCardState): WireCardScheduling => ({
  due: state.due, stability: state.stability, difficulty: state.difficulty, elapsedDays: state.elapsedDays, scheduledDays: state.scheduledDays, learningStep: state.learningStep,
  reps: state.reps, lapses: state.lapses, state: state.state, lastReview: state.lastReview ?? null,
});

/** One row of a card's append-only log as a replica holds it (the `card_reviews` row). */
export interface ReplicaReviewRow {
  id: string; itemId: string; ordinal: number; kind: 'review' | 'undo'; rating: number | null; reviewedAt: string; durationMs: number; stateBefore: WireCardScheduling | null; targetId: string | null;
}

const timeOf = (row: ReplicaReviewRow): number => { const ms = Date.parse(row.reviewedAt); return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms; };
const byOrder = (a: ReplicaReviewRow, b: ReplicaReviewRow): number => (timeOf(a) !== timeOf(b) ? (timeOf(a) < timeOf(b) ? -1 : 1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The live (not undone) reviews of one card in the total order (`reviewedAt`, then id): the order the Hub replays. */
export function liveReviewRows(rows: readonly ReplicaReviewRow[], itemId: string, ordinal: number): ReplicaReviewRow[] {
  const undone = new Set(rows.filter((row) => row.kind === 'undo' && row.targetId !== null).map((row) => row.targetId));
  return rows.filter((row) => row.kind === 'review' && row.itemId === itemId && row.ordinal === ordinal && !undone.has(row.id) && row.rating !== null && row.rating >= 1 && row.rating <= 4 && !Number.isNaN(Date.parse(row.reviewedAt))).sort(byOrder);
}

/** A card's state by deterministic replay of its log from a new card (no fuzz, no clock): identical on every replica and on the Hub that holds the same union. */
export function replayCardRows(rows: readonly ReplicaReviewRow[], itemId: string, ordinal: number, scheduler: CardScheduler, now: string): SchedulerCardState {
  let state = scheduler.newCardState(now);
  for (const row of liveReviewRows(rows, itemId, ordinal)) state = scheduler.review(state, row.rating as 1 | 2 | 3 | 4, row.reviewedAt, row.durationMs).state;
  return state;
}

/** Plans one rating of a card at `at`: the operation, the log row to append locally, and the state the card now has (replayed over the whole log, so a back-dated review lands in its place). */
export function planCardReview(input: {
  itemId: string; ordinal: number; log: readonly ReplicaReviewRow[]; rating: 1 | 2 | 3 | 4; at: string; id: string; durationMs: number; scheduler: CardScheduler;
  /** The `createdAt` of the card's item: the due of a card with no live review (the Hub replays from it). Default `at`. */
  createdAt?: string;
}): { ok: true; op: Extract<ReplicaStructureOp, { type: 'card.review' }>; local: { row: ReplicaReviewRow; state: SchedulerCardState } } {
  const { itemId, ordinal, scheduler } = input;
  const origin = input.createdAt ?? input.at;
  const before = replayCardRows(input.log, itemId, ordinal, scheduler, origin);
  const stateBefore = toWireScheduling(before);
  const row: ReplicaReviewRow = { id: input.id, itemId, ordinal, kind: 'review', rating: input.rating, reviewedAt: input.at, durationMs: input.durationMs, stateBefore, targetId: null };
  return {
    ok: true,
    op: { type: 'card.review', itemId, ordinal, rating: input.rating, id: input.id, at: input.at, durationMs: input.durationMs, stateBefore },
    local: { row, state: replayCardRows([...input.log, row], itemId, ordinal, scheduler, origin) },
  };
}

/** Plans undoing the card's last live review with a compensating undo row (never a delete). Refused with `nothing-to-undo` when the card has no live review. */
export function planCardReviewUndo(input: {
  itemId: string; ordinal: number; log: readonly ReplicaReviewRow[]; at: string; id: string; scheduler: CardScheduler;
  /** The `createdAt` of the card's item (see `planCardReview`). Default `at`. */
  createdAt?: string;
}): { ok: true; op: Extract<ReplicaStructureOp, { type: 'card.review-undo' }>; local: { row: ReplicaReviewRow; state: SchedulerCardState } } | PlanRefused<'nothing-to-undo'> {
  const live = liveReviewRows(input.log, input.itemId, input.ordinal);
  const last = live[live.length - 1];
  if (last === undefined) return refuse('nothing-to-undo', 'That card has no review to undo.');
  const row: ReplicaReviewRow = { id: input.id, itemId: input.itemId, ordinal: input.ordinal, kind: 'undo', rating: null, reviewedAt: input.at, durationMs: 0, stateBefore: null, targetId: last.id };
  return {
    ok: true,
    op: { type: 'card.review-undo', itemId: input.itemId, ordinal: input.ordinal, id: input.id, targetId: last.id, at: input.at },
    local: { row, state: replayCardRows([...input.log, row], input.itemId, input.ordinal, input.scheduler, input.createdAt ?? input.at) },
  };
}
