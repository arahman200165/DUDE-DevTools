import { afterEach, describe, expect, it } from 'vitest';
import type { SaveSphereCardReview, SaveSphereCardState, SaveSphereReminder, SaveSphereReplicaOpResult, SaveSphereTaskCompletion } from '@dude-devtools/contracts/hub';
import { BUILTIN_PROPERTY_DEFS, itemPropertyKey, journalItemId } from '@dude-devtools/savesphere';
import { createScheduler, replayCardState } from '@dude-devtools/savesphere-srs';
import type { LogEntry } from '@dude-devtools/savesphere-srs';
import { allRows } from '@dude-devtools/sqlite-store';
import { OWNER_KEY, T0, feedEntry, hubItem, makeReplica } from './replica-fixtures.js';
import type { SaveSphereReplica } from './replica.js';
import type { ReplicaEntities } from './replica-types.js';
import { ReplicaError } from './replica-types.js';

/** The structure edits, their reconciliation with the Hub's answers, the feed apply of the four log kinds and the local reads (32-SS5, Milestone 1021, replica version 6). */

const closers: Array<() => void> = [];
afterEach(() => { while (closers.length > 0) closers.pop()?.(); });
let clock = new Date('2026-12-14T10:00:00.000Z');
function setup(options: { ownerKey?: string | null } = {}): ReturnType<typeof makeReplica> {
  clock = new Date('2026-12-14T10:00:00.000Z');
  const made = makeReplica({ now: () => clock, ...options });
  closers.push(made.close);
  // The Hub announces the built-in property definitions through the feed.
  const defs = BUILTIN_PROPERTY_DEFS.map((d) => ({ ...d, builtin: true, revision: 1, createdAt: T0, updatedAt: T0, deletedAt: null, needsReview: false, conflictOf: null }));
  apply(made.replica, defs.map((d) => E('property-def', d.id)), { propertyDefs: defs as never });
  return made;
}
const tick = (ms = 1000): void => { clock = new Date(clock.getTime() + ms); };
let seq = 0;
const E = (kind: Parameters<typeof feedEntry>[1], id: string, op: 'upsert' | 'delete' = 'upsert'): ReturnType<typeof feedEntry> => feedEntry(++seq, kind, id, op);
const apply = (replica: SaveSphereReplica, entries: ReturnType<typeof feedEntry>[], entities: ReplicaEntities = {}) =>
  replica.applyFeedPage({ entries, nextSeq: entries[entries.length - 1]?.seq ?? 0, headSeq: entries[entries.length - 1]?.seq ?? 0 }, entities);

const seedItem = (replica: SaveSphereReplica, id: string, type: 'task' | 'flashcard' | 'note' | 'journal' = 'task', title = `Item ${id}`): void => {
  apply(replica, [E('item', id)], { items: [hubItem(id, { type, title, createdAt: '2026-12-01T00:00:00.000Z' })] });
};
const applied = (opId: string, outcome: Record<string, unknown> = {}, appliedSeq: number | null = 1): SaveSphereReplicaOpResult => ({ opId, status: 'applied', appliedSeq, outcome: { type: 'x', status: 'applied', ...outcome } } as never);
const rejected = (opId: string, reason: string): SaveSphereReplicaOpResult => ({ opId, status: 'rejected', reason, message: `refused: ${reason}` } as never);
const opsOf = (replica: SaveSphereReplica, type?: string) => replica.listOps(['pending', 'inflight']).filter((o) => type === undefined || o.type === type);
const stored = (replica: SaveSphereReplica, itemId: string, propertyId: string) => replica.itemProperties([itemId]).find((p) => p.propertyId === propertyId);
const code = (fn: () => unknown): string => { try { fn(); } catch (e) { if (e instanceof ReplicaError) return e.code; throw e; } return 'none'; };
const uid = (n: number): string => `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const must = (id: string | null): string => { if (id === null) throw new Error('expected an operation'); return id; };

describe('properties', () => {
  it('writes the value, queues one operation based on what the editor saw, and folds a second edit into it', () => {
    const { replica } = setup();
    seedItem(replica, 't1');
    const first = replica.structureEdits.setProperty('t1', 'builtin:task:priority', 'high');
    expect(stored(replica, 't1', 'builtin:task:priority')?.value).toBe('high');
    expect(opsOf(replica, 'property.set')[0]?.opId).toBe(first.opId);
    const envelope = JSON.parse((replica.db.prepare('SELECT envelope FROM outbox_ops WHERE op_id = ?').get(first.opId) as { envelope: string }).envelope);
    expect(envelope.op).toMatchObject({ type: 'property.set', itemId: 't1', propertyId: 'builtin:task:priority', value: 'high', baseRevision: 0, base: null });
    tick();
    const second = replica.structureEdits.setProperty('t1', 'builtin:task:priority', 'low');
    expect(second.opId).toBe(first.opId);
    expect(opsOf(replica, 'property.set')).toHaveLength(1);
    expect(stored(replica, 't1', 'builtin:task:priority')?.value).toBe('low');
  });

  it('refuses a bad value, an unknown property and a missing item without writing', () => {
    const { replica } = setup();
    seedItem(replica, 't1');
    expect(code(() => replica.structureEdits.setProperty('t1', 'builtin:task:priority', 'urgent'))).toBe('invalid-value');
    expect(code(() => replica.structureEdits.setProperty('t1', 'no-such-property', 'x'))).toBe('unknown-property');
    expect(code(() => replica.structureEdits.setProperty('ghost', 'builtin:task:priority', 'high'))).toBe('unknown-item');
    expect(opsOf(replica)).toEqual([]);
  });

  it('keeps the optimistic value against a feed row, adopts the Hub answer, and marks a lost value as a conflict', () => {
    const { replica } = setup();
    seedItem(replica, 't1');
    const opId = must(replica.structureEdits.setProperty('t1', 'builtin:task:priority', 'high').opId);
    const key = itemPropertyKey('t1', 'builtin:task:priority');
    apply(replica, [E('item-property', key)], { itemProperties: [{ itemId: 't1', propertyId: 'builtin:task:priority', value: 'medium', base: null, revision: 4, updatedAt: T0 }] });
    expect(stored(replica, 't1', 'builtin:task:priority')?.value).toBe('high');
    replica.applyOpResults([applied(opId, { property: { propertyId: 'builtin:task:priority', value: 'medium', revision: 5, updatedAt: T0, conflict: { reason: 'concurrent-edit', lost: 'high' } } })]);
    expect(stored(replica, 't1', 'builtin:task:priority')).toMatchObject({ value: 'medium', revision: 5 });
    expect(replica.listOps(['conflict'])).toMatchObject([{ opId, state: 'conflict', reason: 'concurrent-edit' }]);
    expect(replica.db.prepare('SELECT COUNT(*) AS n FROM property_pending').get()).toEqual({ n: 0 });
  });

  it('rolls a refused clear back to the value the Hub confirmed', () => {
    const { replica } = setup();
    const U1 = uid(1);
    seedItem(replica, U1);
    const key = itemPropertyKey(U1, 'builtin:task:priority');
    apply(replica, [E('item-property', key)], { itemProperties: [{ itemId: U1, propertyId: 'builtin:task:priority', value: 'medium', base: null, revision: 2, updatedAt: T0 }] });
    const opId = must(replica.structureEdits.clearProperty(U1, 'builtin:task:priority').opId);
    expect(stored(replica, U1, 'builtin:task:priority')).toBeUndefined();
    replica.applyOpResults([rejected(opId, 'stale-plan')]);
    expect(stored(replica, U1, 'builtin:task:priority')).toMatchObject({ value: 'medium', revision: 2 });
    expect(replica.listOps(['rejected'])).toMatchObject([{ opId, reason: 'stale-plan' }]);
  });

  it('is idempotent when the same answer arrives again', () => {
    const { replica } = setup();
    seedItem(replica, 't1');
    const opId = must(replica.structureEdits.setProperty('t1', 'builtin:task:priority', 'high').opId);
    replica.applyOpResults([applied(opId, { property: { propertyId: 'builtin:task:priority', value: 'high', revision: 1, updatedAt: T0, conflict: null } })]);
    const again = replica.applyOpResults([{ opId, status: 'duplicate', appliedSeq: 1 }]);
    expect(again.applied + again.duplicates + again.rejected).toBe(0);
    expect(stored(replica, 't1', 'builtin:task:priority')).toMatchObject({ value: 'high', revision: 1 });
  });
});

describe('tasks', () => {
  const dueOf = (replica: SaveSphereReplica, id: string) => stored(replica, id, 'builtin:task:due')?.value;
  const statusOf = (replica: SaveSphereReplica, id: string) => stored(replica, id, 'builtin:task:status')?.value;

  it('completes a task: status, completed_at, a local log row and one operation; the Hub answer settles it', () => {
    const { replica } = setup();
    seedItem(replica, 't1');
    const out = replica.structureEdits.completeTask('t1');
    expect(out.task).toMatchObject({ status: 'done', completedAt: clock.toISOString() });
    expect(statusOf(replica, 't1')).toBe('done');
    expect(replica.structureReads.taskCompletions('t1')).toEqual([out.completion]);
    expect(code(() => replica.structureEdits.completeTask('t1'))).toBe('already-finished');
    replica.applyOpResults([applied(out.opId, { task: { itemId: 't1', status: 'done', due: null, completedAt: out.completion.completedAt, itemRevision: 2 }, completionId: out.completion.id })]);
    expect(replica.db.prepare('SELECT local FROM task_completions WHERE id = ?').get(out.completion.id)).toEqual({ local: 0 });
    expect(replica.listOps(['acked'])).toHaveLength(1);
  });

  it('rolls a refused completion back: the task is as before and the log row is gone', () => {
    const { replica } = setup();
    seedItem(replica, 't1');
    const edit = must(replica.structureEdits.setProperty('t1', 'builtin:task:due', '2026-12-20').opId);
    replica.applyOpResults([applied(edit, { property: { propertyId: 'builtin:task:due', value: '2026-12-20', revision: 1, updatedAt: T0, conflict: null } })]);
    const out = replica.structureEdits.completeTask('t1');
    replica.applyOpResults([rejected(out.opId, 'already-finished')]);
    expect(statusOf(replica, 't1')).toBeUndefined();
    expect(dueOf(replica, 't1')).toBe('2026-12-20');
    expect(replica.structureReads.taskCompletions('t1')).toEqual([]);
  });

  it('advances a recurring task, skips an occurrence, and undoes both', () => {
    const { replica } = setup();
    seedItem(replica, 't1');
    replica.structureEdits.setProperty('t1', 'builtin:task:due', '2026-12-14');
    replica.structureEdits.setProperty('t1', 'builtin:task:recurrence', 'FREQ=DAILY');
    const done = replica.structureEdits.completeTask('t1');
    expect(done.advanced).toBe(true);
    expect(done.task).toMatchObject({ status: 'todo', due: '2026-12-15' });
    const undo = replica.structureEdits.undoCompleteTask('t1', done.completion.id);
    expect(undo.task).toMatchObject({ status: 'todo', due: '2026-12-14', completedAt: null });
    expect(replica.structureReads.taskCompletions('t1')).toEqual([]);
    const skipped = replica.structureEdits.skipTask('t1');
    expect(skipped.task.due).not.toBe('2026-12-14');
    const unskipped = replica.structureEdits.undoSkipTask('t1');
    expect(unskipped.task.due).toBe('2026-12-14');
    expect(opsOf(replica).map((o) => o.type)).toEqual(['property.set', 'property.set', 'task.complete', 'task.complete-undo', 'task.skip', 'task.skip-undo']);
    replica.applyOpResults([applied(undo.opId, { task: { itemId: 't1', status: 'todo', due: '2026-12-14', completedAt: null, itemRevision: 3 } })]);
    expect(replica.db.prepare('SELECT COUNT(*) AS n FROM task_completions').get()).toEqual({ n: 0 });
  });

  it('refuses a skip of a task that does not recur', () => {
    const { replica } = setup();
    seedItem(replica, 't1');
    expect(code(() => replica.structureEdits.skipTask('t1'))).toBe('not-recurring');
  });

  it('derives the due reminder locally on a due change, with the deterministic id, and drops it on completion', () => {
    const { replica } = setup();
    seedItem(replica, 't1');
    replica.structureEdits.setProperty('t1', 'builtin:task:due', '2026-12-20T09:00:00.000Z');
    expect(replica.structureReads.listReminders({ itemId: 't1' })).toMatchObject([{ id: 'rem:t1:due:0', kind: 'due', at: '2026-12-20T09:00:00.000Z', state: 'pending' }]);
    replica.structureEdits.completeTask('t1');
    expect(replica.structureReads.listReminders({ itemId: 't1' })).toEqual([]);
  });

  it('buckets the agenda with the portable bucketOf', () => {
    const { replica } = setup();
    for (const [id, due] of [['a', '2026-12-10'], ['b', '2026-12-14'], ['c', '2026-12-30'], ['d', null]] as const) {
      seedItem(replica, id);
      if (due !== null) replica.structureEdits.setProperty(id, 'builtin:task:due', due);
    }
    replica.structureEdits.completeTask('d');
    const agenda = replica.structureReads.taskAgenda({ tz: 'UTC' });
    expect(Object.fromEntries(Object.entries(agenda.buckets).map(([k, v]) => [k, v.map((t) => t.itemId)]))).toEqual({ overdue: ['a'], today: ['b'], upcoming: ['c'], 'no-date': [], done: ['d'] });
  });
});

describe('creating a task offline', () => {
  it('creates a task item with one item.create operation of type task, then takes property edits on it', () => {
    const { replica } = setup();
    const made = replica.createItem({ type: 'task', title: 'Pay rent' });
    expect(made).toMatchObject({ type: 'task', title: 'Pay rent' });
    expect(opsOf(replica, 'item.create')).toHaveLength(1);
    const envelope = JSON.parse((replica.db.prepare("SELECT envelope FROM outbox_ops WHERE op_type = 'item.create'").get() as { envelope: string }).envelope);
    expect(envelope.op).toMatchObject({ type: 'item.create', itemType: 'task', title: 'Pay rent' });
    replica.structureEdits.setProperty(made.id, 'builtin:task:priority', 'high');
    expect(replica.structureReads.taskAgenda().counts['no-date']).toBe(1);
    expect(code(() => replica.createItem({ type: 'file' }))).toBe('invalid');
  });
});

describe('reminders', () => {
  const rem = (over: Partial<SaveSphereReminder> = {}): SaveSphereReminder => ({ id: 'rem-x', itemId: 'n1', kind: 'custom', at: '2026-12-20T09:00:00.000Z', state: 'pending', snoozedUntil: null, updatedAt: T0, ...over });

  it('creates, snoozes and deletes a custom reminder, each one operation, with a refusal rolling back', () => {
    const { replica } = setup();
    seedItem(replica, 'n1', 'note');
    const created = replica.structureEdits.createReminder('n1', '2026-12-20T09:00:00.000Z');
    const id = created.reminder.id;
    expect(replica.structureReads.listReminders({ itemId: 'n1' })).toHaveLength(1);
    replica.applyOpResults([applied(created.opId, { reminder: created.reminder })]);
    tick();
    const snoozed = replica.structureEdits.updateReminder(id, { state: 'snoozed', snoozedUntil: '2026-12-20T10:00:00.000Z' });
    expect(snoozed.reminder).toMatchObject({ state: 'snoozed', snoozedUntil: '2026-12-20T10:00:00.000Z' });
    expect(code(() => replica.structureEdits.updateReminder(id, { state: 'snoozed' }))).toBe('invalid-time');
    replica.applyOpResults([rejected(snoozed.opId, 'invalid-time')]);
    expect(replica.structureReads.listReminders({ itemId: 'n1' })[0]).toMatchObject({ state: 'pending', snoozedUntil: null });
    const del = replica.structureEdits.deleteReminder(id);
    expect(replica.structureReads.listReminders({ itemId: 'n1' })).toEqual([]);
    replica.applyOpResults([rejected(del.opId, 'derived')]);
    expect(replica.structureReads.listReminders({ itemId: 'n1' })).toHaveLength(1);
  });

  it('refuses to delete a derived reminder and rolls a refused create away', () => {
    const { replica } = setup();
    seedItem(replica, 'n1', 'note');
    apply(replica, [E('reminder', 'rem:n1:due:0')], { reminders: [rem({ id: 'rem:n1:due:0', kind: 'due' })] });
    expect(code(() => replica.structureEdits.deleteReminder('rem:n1:due:0'))).toBe('derived');
    const created = replica.structureEdits.createReminder('n1', '2026-12-21T09:00:00.000Z');
    replica.applyOpResults([rejected(created.opId, 'not-found')]);
    expect(replica.structureReads.listReminders({ itemId: 'n1' }).map((r) => r.id)).toEqual(['rem:n1:due:0']);
  });

  it('merges a fed reminder last-writer-wins and lists the due ones', () => {
    const { replica } = setup();
    seedItem(replica, 'n1', 'note');
    apply(replica, [E('reminder', 'rem-x')], { reminders: [rem({ updatedAt: '2026-12-14T09:00:00.000Z', state: 'dismissed' })] });
    apply(replica, [E('reminder', 'rem-x')], { reminders: [rem({ updatedAt: '2026-12-13T09:00:00.000Z', state: 'pending' })] });
    expect(replica.structureReads.listReminders()[0]).toMatchObject({ state: 'dismissed' });
    apply(replica, [E('reminder', 'rem-y')], { reminders: [rem({ id: 'rem-y', at: '2026-12-14T09:30:00.000Z' })] });
    expect(replica.structureReads.dueReminders().reminders.map((r) => r.id)).toEqual(['rem-y']);
    apply(replica, [E('reminder', 'rem-y', 'delete')]);
    expect(replica.structureReads.listReminders().map((r) => r.id)).toEqual(['rem-x']);
  });
});

describe('journal', () => {
  it('derives the offline entry id from the owner key exactly as the Hub does, and queues one open', () => {
    const { replica } = setup();
    const out = replica.structureEdits.openJournal('day', '2026-12-14');
    expect(out).toMatchObject({ created: true, restored: false, itemId: journalItemId({ ownerKey: OWNER_KEY, period: 'day', localDate: '2026-12-14' }) });
    expect(replica.getItem(out.itemId)).toMatchObject({ type: 'journal' });
    expect(stored(replica, out.itemId, 'builtin:journal:date')?.value).toBe('2026-12-14');
    expect(stored(replica, out.itemId, 'builtin:journal:period')?.value).toBe('day');
    expect(replica.structureEdits.openJournal('day', '2026-12-14')).toMatchObject({ opId: null, created: false });
    expect(replica.structureEdits.openJournal('week', '2026-12-17').itemId).toBe(journalItemId({ ownerKey: OWNER_KEY, period: 'week', localDate: '2026-12-14' }));
    expect(replica.structureReads.journalEntries({ from: '2026-12-01', to: '2026-12-31' }).map((e) => [e.date, e.period])).toEqual([['2026-12-14', 'day'], ['2026-12-14', 'week']]);
  });

  it('is not-synced without the owner key, and a refused open removes the entry it made', () => {
    const none = setup({ ownerKey: null });
    expect(code(() => none.replica.structureEdits.openJournal('day', '2026-12-14'))).toBe('not-synced');
    const { replica } = setup();
    const out = replica.structureEdits.openJournal('day', '2026-12-14');
    const opId = must(out.opId);
    replica.applyOpResults([rejected(opId, 'invalid')]);
    replica.dismissOp(opId);
    expect(replica.getItem(out.itemId)).toBeNull();
    expect(code(() => replica.structureEdits.openJournal('month' as never, '2026-12-14'))).toBe('invalid-date');
  });

  it('answers on this day from the entries held', () => {
    const { replica } = setup();
    for (const date of ['2025-12-14', '2024-12-14', '2026-12-14']) {
      const id = uid(100 + Number(date.slice(0, 4)) % 100);
      seedItem(replica, id, 'journal');
      apply(replica, [E('item-property', itemPropertyKey(id, 'builtin:journal:date'))], { itemProperties: [{ itemId: id, propertyId: 'builtin:journal:date', value: date, base: null, revision: 1, updatedAt: T0 }] });
    }
    expect(replica.structureReads.journalOnThisDay({ today: '2026-12-14' }).map((e) => [e.date, e.yearsAgo])).toEqual([['2025-12-14', 1], ['2024-12-14', 2]]);
  });
});

describe('cards', () => {
  const cardState = (itemId: string, over: Partial<SaveSphereCardState> = {}): SaveSphereCardState => ({
    itemId, ordinal: 0, kind: 'basic', cardKey: null, due: '2026-12-01T00:00:00.000Z', stability: 0, difficulty: 0, elapsedDays: 0, scheduledDays: 0, learningStep: 0, reps: 0, lapses: 0, state: 'new', lastReview: null,
    updatedAt: T0, revision: 1, ...over,
  } as SaveSphereCardState);
  const seedCard = (replica: SaveSphereReplica, id = 'f1'): void => {
    seedItem(replica, id, 'flashcard');
    apply(replica, [E('card-state', `${id}:0`)], { cardStates: [cardState(id)] });
  };
  const review = (id: string, at: string, rating: 1 | 2 | 3 | 4, over: Partial<SaveSphereCardReview> = {}): SaveSphereCardReview => ({ id, itemId: 'f1', ordinal: 0, kind: 'review', rating, reviewedAt: at, durationMs: 0, stateBefore: null, targetId: null, ...over } as SaveSphereCardReview);

  it('reviews a card: a local log row, the replayed state, one operation; undo is a compensating row', () => {
    const { replica } = setup();
    seedCard(replica);
    const out = replica.structureEdits.reviewCard('f1', 0, 3, 1200);
    expect(out.card.state).not.toBe('new');
    expect(out.card.reps).toBe(1);
    tick();
    const undo = replica.structureEdits.undoReviewCard('f1', 0);
    expect(undo.card.state).toBe('new');
    expect(replica.db.prepare('SELECT COUNT(*) AS n FROM card_reviews').get()).toEqual({ n: 2 });
    expect(code(() => replica.structureEdits.undoReviewCard('f1', 0))).toBe('nothing-to-undo');
    expect(code(() => replica.structureEdits.reviewCard('f1', 5, 3))).toBe('not-found');
    replica.applyOpResults([applied(out.opId, { card: cardState('f1', { reps: 1, revision: 2 }) }), applied(undo.opId, {})]);
    expect(replica.db.prepare('SELECT COUNT(*) AS n FROM card_reviews WHERE local = 1').get()).toEqual({ n: 0 });
  });

  it('rolls a refused review back and recomputes the state', () => {
    const { replica } = setup();
    seedCard(replica);
    const out = replica.structureEdits.reviewCard('f1', 0, 4);
    replica.applyOpResults([rejected(out.opId, 'not-found')]);
    expect(replica.db.prepare('SELECT COUNT(*) AS n FROM card_reviews').get()).toEqual({ n: 0 });
    // The first review of a card is refused: the log is empty again and the card is new again, not left as the optimistic learning state.
    expect(replica.db.prepare("SELECT state, reps FROM card_state WHERE item_id = 'f1'").get()).toEqual({ state: 'new', reps: 0 });
  });

  it('unions fed reviews and recomputes the state exactly as replayCardState does on the same log', () => {
    const { replica } = setup();
    seedCard(replica);
    const r1 = review('r1', '2026-12-02T10:00:00.000Z', 3);
    const r2 = review('r2', '2026-12-05T10:00:00.000Z', 4);
    const r3 = review('r3', '2026-12-06T10:00:00.000Z', 1);
    const undo = review('u1', '2026-12-06T11:00:00.000Z', 3, { kind: 'undo', rating: null, targetId: 'r3' });
    // Two pages in a different order, with an overlap: the union is the same.
    apply(replica, [E('card-review', 'r2'), E('card-review', 'r1')], { cardReviews: [r2, r1] });
    apply(replica, [E('card-review', 'r3'), E('card-review', 'u1'), E('card-review', 'r1')], { cardReviews: [r3, undo, r1] });
    expect(replica.db.prepare('SELECT COUNT(*) AS n FROM card_reviews').get()).toEqual({ n: 4 });
    const scheduler = createScheduler();
    const zero = scheduler.newCardState('2026-12-01T00:00:00.000Z');
    const entries: LogEntry[] = [
      { id: 'r1', cardId: 'f1:0', kind: 'review', rating: 3, at: r1.reviewedAt, durationMs: 0, stateBefore: zero },
      { id: 'r2', cardId: 'f1:0', kind: 'review', rating: 4, at: r2.reviewedAt, durationMs: 0, stateBefore: zero },
      { id: 'r3', cardId: 'f1:0', kind: 'review', rating: 1, at: r3.reviewedAt, durationMs: 0, stateBefore: zero },
      { id: 'u1', cardId: 'f1:0', kind: 'undo', targetId: 'r3', at: undo.reviewedAt },
    ];
    const expected = replayCardState('f1:0', entries, { now: '2026-12-01T00:00:00.000Z', scheduler });
    const row = replica.db.prepare('SELECT due, stability, difficulty, reps, lapses, state, last_review FROM card_state WHERE item_id = ?').get('f1') as Record<string, unknown>;
    expect(row).toEqual({ due: expected.due, stability: expected.stability, difficulty: expected.difficulty, reps: expected.reps, lapses: expected.lapses, state: expected.state, last_review: expected.lastReview ?? null });
    // A served state that disagrees with the log is not trusted.
    apply(replica, [E('card-state', 'f1:0')], { cardStates: [cardState('f1', { reps: 99, state: 'review', due: '2030-01-01T00:00:00.000Z' })] });
    expect(replica.db.prepare('SELECT reps, due FROM card_state WHERE item_id = ?').get('f1')).toEqual({ reps: expected.reps, due: expected.due });
  });

  const collection = (id: string, name: string, deck?: true) => ({ id, kind: 'collection', name, parentId: null, sort: 0, revision: 1, createdAt: T0, updatedAt: T0, trashedAt: null, ...(deck === undefined ? {} : { deck }) });
  const passage = (replica: SaveSphereReplica, itemId: string, kind: string, text: string): void => {
    replica.db.prepare("INSERT INTO passages(item_id, block_id, kind, text) VALUES(?, ?, ?, ?)").run(itemId, `b${text.length}`, kind, text);
  };

  it('lists only the collections the Hub flagged as decks, and builds the day queue', () => {
    const { replica } = setup();
    apply(replica, [E('collection', 'c1'), E('collection', 'c2')], { collections: [collection('c1', 'Spanish', true), collection('c2', 'Loose cards')] as never });
    apply(replica, [E('item', 'f1'), E('item', 'f2'), E('card-state', 'f1:0'), E('card-state', 'f2:0')], {
      items: [hubItem('f1', { type: 'flashcard', title: 'Hola', collectionIds: ['c1'], createdAt: '2026-12-01T00:00:00.000Z' }), hubItem('f2', { type: 'flashcard', title: 'Adios', collectionIds: ['c2'], createdAt: '2026-12-01T00:00:00.000Z' })],
      cardStates: [cardState('f1'), cardState('f2')],
    });
    // c2 holds a card but is not a deck; c1 is.
    expect(replica.structureReads.listDecks()).toMatchObject([{ id: 'c1', name: 'Spanish', total: 1, new: 1, queue: 1 }]);
    expect(replica.structureReads.listDecks()).toHaveLength(1);
    const queue = replica.structureReads.cardQueue({ deckId: 'c1' });
    expect(queue.queue).toMatchObject([{ itemId: 'f1', ordinal: 0, title: 'Hola', state: 'new', front: 'Hola', back: '' }]);
    expect(queue.queue[0]?.intervals).toHaveLength(4);
    expect(code(() => replica.structureReads.cardQueue({ deckId: 'nope' }))).toBe('not-found');
    // A later feed row that clears the flag removes the deck.
    apply(replica, [E('collection', 'c1')], { collections: [collection('c1', 'Spanish')] as never });
    expect(replica.structureReads.listDecks()).toEqual([]);
  });

  it('serves the front and back of a queue card from the derived passages, a cloze card included', () => {
    const { replica } = setup();
    apply(replica, [E('collection', 'c1')], { collections: [collection('c1', 'Mixed', true)] as never });
    apply(replica, [E('item', 'f1'), E('item', 'f2'), E('item', 'f3'), E('card-state', 'f1:0'), E('card-state', 'f2:0'), E('card-state', 'f2:1'), E('card-state', 'f3:0')], {
      items: [
        hubItem('f1', { type: 'flashcard', title: 'Capital', collectionIds: ['c1'], createdAt: '2026-12-01T00:00:00.000Z' }),
        hubItem('f2', { type: 'flashcard', title: 'Cloze', collectionIds: ['c1'], createdAt: '2026-12-01T00:00:00.000Z' }),
        hubItem('f3', { type: 'flashcard', title: 'Not derived yet', collectionIds: ['c1'], createdAt: '2026-12-01T00:00:00.000Z' }),
      ],
      cardStates: [cardState('f1'), cardState('f2', { kind: 'cloze' }), cardState('f2', { kind: 'cloze', ordinal: 1 }), cardState('f3')],
    });
    for (const [kind, text] of [['heading', 'Front'], ['paragraph', 'Capital of France?'], ['heading', 'Back'], ['paragraph', 'Paris']] as const) passage(replica, 'f1', kind, text);
    for (const [kind, text] of [['heading', 'Front'], ['paragraph', '{{c1::Paris}} is in {{c2::France}}']] as const) passage(replica, 'f2', kind, text);
    // A Hub-fed passage (OCR text) is never part of the card.
    replica.db.prepare("INSERT INTO passages(item_id, block_id, kind, text, origin) VALUES('f1', 'p1.art', 'ocr', 'noise', 'feed')").run();
    const byCard = new Map(replica.structureReads.cardQueue({ deckId: 'c1' }).queue.map((c) => [`${c.itemId}:${c.ordinal}`, c]));
    expect(byCard.get('f1:0')).toMatchObject({ front: 'Capital of France?', back: 'Paris' });
    expect(byCard.get('f2:0')).toMatchObject({ front: '[…] is in France', back: '**Paris** is in France' });
    expect(byCard.get('f2:1')).toMatchObject({ front: 'Paris is in […]', back: 'Paris is in **France**' });
    expect(byCard.get('f3:0')).toMatchObject({ front: 'Not derived yet', back: '' });
  });
});

describe('completions feed', () => {
  const completion = (id: string, taskId = 't1', completedAt = '2026-12-10T10:00:00.000Z'): SaveSphereTaskCompletion => ({ id, taskId, completedAt, satisfiedDue: null });

  it('unions by id, ignores an item this device does not hold, and applies a delete', () => {
    const { replica } = setup();
    seedItem(replica, 't1');
    apply(replica, [E('task-completion', 'c1'), E('task-completion', 'c2')], { taskCompletions: [completion('c1'), completion('c2', 't1', '2026-12-11T10:00:00.000Z')] });
    apply(replica, [E('task-completion', 'c1'), E('task-completion', 'c9')], { taskCompletions: [completion('c1'), completion('c9', 'unknown')] });
    expect(replica.structureReads.taskCompletions('t1').map((c) => c.id)).toEqual(['c2', 'c1']);
    apply(replica, [E('task-completion', 'c1', 'delete')]);
    expect(replica.structureReads.taskCompletions('t1').map((c) => c.id)).toEqual(['c2']);
  });

  it('never lets the feed remove a row this device made and the Hub has not acknowledged', () => {
    const { replica } = setup();
    seedItem(replica, 't1');
    const out = replica.structureEdits.completeTask('t1');
    apply(replica, [E('task-completion', out.completion.id, 'delete')]);
    expect(replica.structureReads.taskCompletions('t1').map((c) => c.id)).toEqual([out.completion.id]);
  });
});

describe('reset', () => {
  it('clears the structure tables with the rest', () => {
    const { replica } = setup();
    seedItem(replica, 't1');
    replica.structureEdits.completeTask('t1');
    replica.reset({ discardPending: true });
    for (const table of ['task_completions', 'reminders', 'card_state', 'card_reviews', 'property_pending', 'item_properties']) {
      expect(allRows(replica.db.prepare(`SELECT 1 FROM ${table}`))).toEqual([]);
    }
  });
});
