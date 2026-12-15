import { describe, expect, it } from 'vitest';
import { journalItemId } from './journal.js';
import {
  liveReviewRows, planCardReview, planCardReviewUndo, planJournalOpen, planPropertyClear, planPropertySet, planReminderCreate, planReminderDelete, planReminderUpdate, planTaskComplete, planTaskCompleteUndo, planTaskSkip,
  planTaskSkipUndo, replayCardRows, STRUCTURE_PROPERTY_IDS, toWireScheduling,
} from './replica-structure-ops.js';
import type { CardScheduler, ReplicaReviewRow, SchedulerCardState } from './replica-structure-ops.js';
import type { Reminder } from './reminder.js';
import type { TaskCompletionRecord } from './task.js';

/**
 * The replica planners of Milestone 1021: each returns the operation payload and the optimistic local change from the rows a replica holds. They reuse the portable engines, so the specs pin what is specific here:
 * the payload shapes, the refusals before anything is queued, the reuse of the merge rules, and that a card's replayed state does not depend on the order the log arrived in.
 */
const DAY = 86_400_000;
/** A tiny deterministic scheduler with the structural shape of the srs one: enough to prove the planners' replay logic without the FSRS maths (which `savesphere-srs` specs). */
const scheduler: CardScheduler = {
  newCardState: (now) => ({ due: new Date(now ?? 0).toISOString(), stability: 0, difficulty: 0, elapsedDays: 0, scheduledDays: 0, learningStep: 0, reps: 0, lapses: 0, state: 'new' }),
  review: (state, rating, at, durationMs) => {
    const when = new Date(at).toISOString();
    const next: SchedulerCardState = {
      ...state, reps: state.reps + 1, lapses: state.lapses + (rating === 1 ? 1 : 0), stability: state.stability + rating, difficulty: rating, state: 'review', lastReview: when,
      due: new Date(Date.parse(when) + rating * DAY).toISOString(), scheduledDays: rating,
    };
    void durationMs;
    return { state: next, logEntry: { stateBefore: state } };
  },
};

describe('property planners', () => {
  const def = { kind: 'select', config: { options: [{ id: 'low', name: 'Low', color: null }, { id: 'high', name: 'High', color: null }] } } as const;
  const seen = { value: 'low', revision: 3 };

  it('plans a set with the revision and value the editor saw, and the local row keeps that revision (only the Hub moves it)', () => {
    const plan = planPropertySet({ itemId: 'i1', propertyId: 'p1', def, seen, value: 'high', now: '2026-12-14T00:00:00.000Z' });
    expect(plan).toEqual({
      ok: true,
      op: { type: 'property.set', itemId: 'i1', propertyId: 'p1', value: 'high', baseRevision: 3, base: 'low' },
      local: { itemId: 'i1', propertyId: 'p1', value: 'high', revision: 3, updatedAt: '2026-12-14T00:00:00.000Z' },
    });
  });

  it('refuses an invalid value with the validator\'s closed code before anything is queued', () => {
    expect(planPropertySet({ itemId: 'i1', propertyId: 'p1', def, seen, value: 'urgent', now: 'x' })).toMatchObject({ ok: false, code: 'unknown-option' });
    expect(planPropertySet({ itemId: 'i1', propertyId: 'p1', def: { kind: 'formula', config: {} }, seen, value: 'x', now: 'x' })).toMatchObject({ ok: false, code: 'computed-kind' });
  });

  it('plans a clear', () => {
    expect(planPropertyClear({ itemId: 'i1', propertyId: 'p1', seen, now: 't' })).toMatchObject({ op: { type: 'property.clear', baseRevision: 3, base: 'low' }, local: { value: null, revision: 3 } });
  });
});

describe('task planners', () => {
  const NOW = '2026-12-14T10:00:00.000Z';
  const task = { id: 't1', status: 'todo', due: '2026-12-14', completedAt: null } as const;

  it('completes a plain task: done, the log row, and an operation carrying the due it satisfied', () => {
    const plan = planTaskComplete(task, NOW, { completionId: 'c1', tz: 'UTC' });
    expect(plan).toEqual({
      ok: true,
      op: { type: 'task.complete', taskId: 't1', id: 'c1', at: NOW, tz: 'UTC', satisfiedDue: '2026-12-14' },
      local: { changes: { status: 'done', completed_at: NOW }, record: { id: 'c1', taskId: 't1', completedAt: NOW, satisfiedDue: '2026-12-14' }, advanced: false },
    });
  });

  it('advances a recurring task with the same engine the Hub runs, counting the completions in hand', () => {
    const plan = planTaskComplete({ ...task, recurrence: 'FREQ=WEEKLY;BYDAY=MO' }, NOW, { completionId: 'c1', tz: 'UTC' });
    expect(plan).toMatchObject({ ok: true, local: { changes: { status: 'todo', due: '2026-12-21' }, advanced: true } });
    const last = planTaskComplete({ ...task, recurrence: 'FREQ=WEEKLY;BYDAY=MO;COUNT=2' }, NOW, { completionId: 'c2', tz: 'UTC', occurrencesSoFar: 1 });
    expect(last).toMatchObject({ ok: true, local: { changes: { status: 'done' }, advanced: false } });
  });

  it('refuses a finished task, and undoes a completion back to the snapshot', () => {
    expect(planTaskComplete({ ...task, status: 'done' }, NOW, { completionId: 'c1', tz: 'UTC' })).toMatchObject({ ok: false, code: 'already-finished' });
    expect(planTaskComplete({ ...task, status: 'cancelled' }, NOW, { completionId: 'c1', tz: 'UTC' })).toMatchObject({ ok: false, code: 'already-finished' });
    const done = planTaskComplete({ ...task, status: 'doing' }, NOW, { completionId: 'c1', tz: 'UTC' });
    if (!done.ok) throw new Error('expected a plan');
    const record = done.local.record as TaskCompletionRecord;
    const undo = planTaskCompleteUndo({ status: 'doing', due: '2026-12-14', completedAt: null }, record);
    expect(undo).toMatchObject({ op: { type: 'task.complete-undo', taskId: 't1', completionId: 'c1' }, local: { changes: { status: 'doing', completed_at: null, due: '2026-12-14' }, removeCompletionId: 'c1' } });
  });

  it('skips a recurring task to the first occurrence after now without a log row, and refuses one that does not recur', () => {
    const plan = planTaskSkip({ ...task, recurrence: 'FREQ=WEEKLY;BYDAY=MO' }, '2026-12-14T10:00:00.000Z', { tz: 'UTC' });
    expect(plan).toMatchObject({ ok: true, op: { type: 'task.skip', taskId: 't1', skippedDue: '2026-12-14', tz: 'UTC' }, local: { changes: { status: 'todo', due: '2026-12-21' } } });
    if (plan.ok) expect(plan.local.record).toBeUndefined();
    expect(planTaskSkip(task, NOW, { tz: 'UTC' })).toMatchObject({ ok: false, code: 'not-recurring' });
    expect(planTaskSkip({ ...task, status: 'done', recurrence: 'FREQ=DAILY' }, NOW, { tz: 'UTC' })).toMatchObject({ ok: false, code: 'already-finished' });
    expect(planTaskSkipUndo('t1', { ...task, previousDue: '2026-12-14' })).toMatchObject({ op: { type: 'task.skip-undo', taskId: 't1' }, local: { changes: { due: '2026-12-14' } } });
  });
});

describe('reminder planners', () => {
  const stored: Reminder = { id: 'rem-1', itemId: 'i1', kind: 'custom', at: '2026-12-25T09:00:00.000Z', state: 'pending', updatedAt: '2026-12-14T00:00:00.000Z' };

  it('creates a custom reminder and refuses an unreadable time', () => {
    expect(planReminderCreate({ id: 'rem-1', itemId: 'i1', at: stored.at, now: stored.updatedAt })).toEqual({ ok: true, op: { type: 'reminder.create', id: 'rem-1', itemId: 'i1', at: stored.at }, local: stored });
    expect(planReminderCreate({ id: 'rem-1', itemId: 'i1', at: 'soon', now: 'x' })).toMatchObject({ ok: false, code: 'invalid-time' });
  });

  it('merges last-writer-wins like the Hub: a snooze carries the merged state, an older or equal update is unchanged', () => {
    const snoozed = planReminderUpdate(stored, { state: 'snoozed', snoozedUntil: '2026-12-25T10:00:00.000Z' }, '2026-12-14T01:00:00.000Z');
    expect(snoozed).toMatchObject({
      ok: true, op: { type: 'reminder.update', id: 'rem-1', state: 'snoozed', snoozedUntil: '2026-12-25T10:00:00.000Z', updatedAt: '2026-12-14T01:00:00.000Z' }, local: { state: 'snoozed' },
    });
    expect(planReminderUpdate(stored, { state: 'snoozed', snoozedUntil: '2026-12-25T10:00:00.000Z' }, '2026-12-13T00:00:00.000Z')).toMatchObject({ ok: false, code: 'unchanged' });
    expect(planReminderUpdate({ ...stored, state: 'dismissed' }, { state: 'dismissed' }, '2026-12-15T00:00:00.000Z')).toMatchObject({ ok: false, code: 'unchanged' });
    expect(planReminderUpdate(stored, { state: 'snoozed' }, '2026-12-15T00:00:00.000Z')).toMatchObject({ ok: false, code: 'invalid-time' });
    const dismissed = planReminderUpdate(stored, { state: 'dismissed' }, '2026-12-15T00:00:00.000Z');
    expect(dismissed).toMatchObject({ ok: true, op: { state: 'dismissed', snoozedUntil: null } });
  });

  it('deletes only a custom reminder', () => {
    expect(planReminderDelete(stored)).toEqual({ ok: true, op: { type: 'reminder.delete', id: 'rem-1' } });
    expect(planReminderDelete({ ...stored, kind: 'due' })).toMatchObject({ ok: false, code: 'derived' });
  });
});

describe('journal planner', () => {
  it('derives the deterministic entry id so two replicas that open one day agree, and keys a week by its Monday', () => {
    const a = planJournalOpen({ ownerKey: 'owner-1', period: 'day', localDate: '2026-12-14' });
    const b = planJournalOpen({ ownerKey: 'owner-1', period: 'day', localDate: '2026-12-14' });
    expect(a).toEqual(b);
    if (!a.ok) throw new Error('expected a plan');
    expect(a.entry).toMatchObject({ id: journalItemId({ ownerKey: 'owner-1', period: 'day', localDate: '2026-12-14' }), type: 'journal', properties: [
      { propertyId: STRUCTURE_PROPERTY_IDS.journalDate, value: '2026-12-14' }, { propertyId: STRUCTURE_PROPERTY_IDS.journalPeriod, value: 'day' },
    ] });
    expect(a.op).toEqual({ type: 'journal.open', period: 'day', localDate: '2026-12-14' });
    const week = planJournalOpen({ ownerKey: 'owner-1', period: 'week', localDate: '2026-12-17' });
    expect(week).toMatchObject({ keyDate: '2026-12-14', entry: { id: journalItemId({ ownerKey: 'owner-1', period: 'week', localDate: '2026-12-14' }) } });
  });

  it('queues the operation with no local copy while the owner key is unknown, and refuses a bad date', () => {
    expect(planJournalOpen({ period: 'day', localDate: '2026-12-14' })).toMatchObject({ ok: true, entry: null, op: { type: 'journal.open' } });
    expect(planJournalOpen({ ownerKey: 'o', period: 'day', localDate: '2026-02-30' })).toMatchObject({ ok: false, code: 'invalid-date' });
    expect(planJournalOpen({ ownerKey: 'o', period: 'week', localDate: '1970-01-01' })).toMatchObject({ ok: false, code: 'invalid-date' });
    expect(planJournalOpen({ period: 'week', localDate: '1970-01-03' })).toMatchObject({ ok: false, code: 'invalid-date' });
  });
});

describe('card planners', () => {
  const id = (n: number): string => `rev-${n}`;
  const rate = (log: ReplicaReviewRow[], n: number, rating: 1 | 2 | 3 | 4, day: number) => {
    const plan = planCardReview({ itemId: 'c1', ordinal: 0, log, rating, at: new Date(Date.UTC(2026, 11, day)).toISOString(), id: id(n), durationMs: 900, scheduler, createdAt: '2026-12-01T00:00:00.000Z' });
    return plan;
  };

  it('plans a rating: the payload carries the state before, the local row is the log entry and the state is the replay', () => {
    const first = rate([], 1, 3, 10);
    expect(first.op).toEqual({ type: 'card.review', itemId: 'c1', ordinal: 0, rating: 3, id: 'rev-1', at: '2026-12-10T00:00:00.000Z', durationMs: 900, stateBefore: toWireScheduling(scheduler.newCardState('2026-12-01T00:00:00.000Z')) });
    expect(first.local.row).toMatchObject({ id: 'rev-1', kind: 'review', rating: 3, targetId: null });
    expect(first.local.state).toMatchObject({ reps: 1, state: 'review', lastReview: '2026-12-10T00:00:00.000Z' });
    const second = rate([first.local.row], 2, 4, 12);
    expect(second.local.state.reps).toBe(2);
    expect((second.op).stateBefore).toMatchObject({ reps: 1 });
  });

  it('replays the same state whatever order the log arrived in (the union of an append-only log)', () => {
    const rows: ReplicaReviewRow[] = [];
    for (const [n, rating, day] of [[1, 3, 10], [2, 1, 11], [3, 4, 13], [4, 2, 12]] as const) rows.push(rate([], n, rating, day).local.row);
    const forward = replayCardRows(rows, 'c1', 0, scheduler, '2026-12-01T00:00:00.000Z');
    const shuffled = [rows[3]!, rows[0]!, rows[2]!, rows[1]!];
    expect(replayCardRows(shuffled, 'c1', 0, scheduler, '2026-12-01T00:00:00.000Z')).toEqual(forward);
    expect(liveReviewRows(shuffled, 'c1', 0).map((r) => r.id)).toEqual(['rev-1', 'rev-2', 'rev-4', 'rev-3']);
  });

  it('undoes the last live review with a compensating row, never a delete, and refuses when there is none', () => {
    expect(planCardReviewUndo({ itemId: 'c1', ordinal: 0, log: [], at: '2026-12-15T00:00:00.000Z', id: 'und-1', scheduler })).toMatchObject({ ok: false, code: 'nothing-to-undo' });
    const one = rate([], 1, 3, 10).local.row;
    const two = rate([one], 2, 4, 12).local.row;
    const undo = planCardReviewUndo({ itemId: 'c1', ordinal: 0, log: [one, two], at: '2026-12-15T00:00:00.000Z', id: 'und-1', scheduler, createdAt: '2026-12-01T00:00:00.000Z' });
    if (!undo.ok) throw new Error('expected a plan');
    expect(undo.op).toEqual({ type: 'card.review-undo', itemId: 'c1', ordinal: 0, id: 'und-1', targetId: 'rev-2', at: '2026-12-15T00:00:00.000Z' });
    expect(undo.local.row).toMatchObject({ kind: 'undo', rating: null, targetId: 'rev-2', stateBefore: null });
    expect(undo.local.state.reps).toBe(1);
    // The undone review is out of the replay; a second undo then targets the one before it.
    const again = planCardReviewUndo({ itemId: 'c1', ordinal: 0, log: [one, two, undo.local.row], at: '2026-12-16T00:00:00.000Z', id: 'und-2', scheduler });
    expect(again).toMatchObject({ ok: true, op: { targetId: 'rev-1' } });
  });
});
