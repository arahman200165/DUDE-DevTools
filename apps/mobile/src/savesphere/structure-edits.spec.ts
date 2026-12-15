import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { SaveSphereCardReview, SaveSphereCardState, SaveSphereItem, SaveSphereReminder, SaveSphereReplicaOpResult, SaveSphereTaskCompletion } from '@dude-devtools/contracts/hub';
import { journalItemId } from '@dude-devtools/savesphere/journal';
import { itemPropertyKey } from '@dude-devtools/savesphere/structure';
import { BUILTIN_PROPERTY_DEFS } from '@dude-devtools/savesphere/structure-builtins';
import { createScheduler, replayCardState } from '@dude-devtools/savesphere-srs';
import type { LogEntry } from '@dude-devtools/savesphere-srs';
import { migrateMobileDatabase } from '../storage/migrations';
import type { SqlConnection, SqlDatabase, SqlValue } from '../storage/sql';
import { createMobileReplica } from './replica';
import type { MobileReplica } from './replica';
import { ReplicaError } from './types';
import type { ReplicaEntities, ReplicaFeedEntry } from './types';

/** The structure edits, their reconciliation with the Hub's answers, the feed apply of the four log kinds and the local reads on the Android replica (32-SS5, Milestone 1021, schema version 7): the twin of the Agent's `replica-structure-edits.spec.ts`. */

class NodeSql implements SqlDatabase {
  readonly db: DatabaseSync;
  private queue = Promise.resolve();
  constructor() { this.db = new DatabaseSync(':memory:'); }
  async exec(sql: string): Promise<void> { this.db.exec(sql); }
  async run(sql: string, ...values: SqlValue[]): Promise<void> { this.db.prepare(sql).run(...values); }
  async all<T>(sql: string, ...values: SqlValue[]): Promise<T[]> { return this.db.prepare(sql).all(...values) as T[]; }
  async first<T>(sql: string, ...values: SqlValue[]): Promise<T | null> { return (this.db.prepare(sql).get(...values) as T | undefined) ?? null; }
  async exclusive<T>(work: (tx: SqlConnection) => Promise<T>): Promise<T> {
    const previous = this.queue; let release!: () => void; this.queue = new Promise(resolve => { release = resolve; }); await previous;
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = await work(this); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; } finally { release(); }
  }
  async close(): Promise<void> { this.db.close(); }
}

const T0 = '2026-12-06T10:00:00.000Z';
const OWNER_KEY = 'owner-test-1';
const opened: NodeSql[] = [];
afterEach(async () => { for (const db of opened.splice(0)) { try { await db.close(); } catch { /* closed */ } } });
let clock = new Date('2026-12-14T10:00:00.000Z');
let ids = 0;

interface Rig { db: NodeSql; replica: MobileReplica }
async function setup(options: { ownerKey?: string | null } = {}): Promise<Rig> {
  clock = new Date('2026-12-14T10:00:00.000Z');
  ids = 0;
  const db = new NodeSql(); opened.push(db); await migrateMobileDatabase(db);
  const replica = createMobileReplica({ db, now: () => clock, newId: () => `id-${String(++ids).padStart(4, '0')}` });
  if (options.ownerKey !== null) await replica.setOwnerKey(options.ownerKey ?? OWNER_KEY);
  // The Hub announces the built-in property definitions through the feed.
  const defs = BUILTIN_PROPERTY_DEFS.map((d) => ({ ...d, builtin: true, revision: 1, createdAt: T0, updatedAt: T0, deletedAt: null, needsReview: false, conflictOf: null }));
  await apply(replica, defs.map((d) => E('property-def', d.id)), { propertyDefs: defs as never });
  return { db, replica };
}
const tick = (ms = 1000): void => { clock = new Date(clock.getTime() + ms); };
let seq = 0;
const E = (entityKind: ReplicaFeedEntry['entityKind'], entityId: string, op: 'upsert' | 'delete' = 'upsert'): ReplicaFeedEntry => ({ seq: ++seq, entityKind, entityId, op, revision: 1 });
const apply = (replica: MobileReplica, entries: ReplicaFeedEntry[], entities: ReplicaEntities = {}) =>
  replica.applyFeedPage({ entries, nextSeq: entries[entries.length - 1]?.seq ?? 0, headSeq: entries[entries.length - 1]?.seq ?? 0 }, entities);

const hubItem = (id: string, over: Partial<SaveSphereItem> = {}): SaveSphereItem => ({
  id, type: 'note', title: `Item ${id}`, pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1,
  createdAt: T0, updatedAt: T0, collectionIds: [], tags: [], deletedEdit: false, conflictOf: null, createdByDevice: null, ...over,
});
const seedItem = async (replica: MobileReplica, id: string, type: 'task' | 'flashcard' | 'note' | 'journal' = 'task', title = `Item ${id}`): Promise<void> => {
  await apply(replica, [E('item', id)], { items: [hubItem(id, { type, title, createdAt: '2026-12-01T00:00:00.000Z' })] });
};
const applied = (opId: string, outcome: Record<string, unknown> = {}, appliedSeq: number | null = 1): SaveSphereReplicaOpResult => ({ opId, status: 'applied', appliedSeq, outcome: { type: 'x', status: 'applied', ...outcome } } as never);
const rejected = (opId: string, reason: string): SaveSphereReplicaOpResult => ({ opId, status: 'rejected', reason, message: `refused: ${reason}` } as never);
const opsOf = async (replica: MobileReplica, type?: string) => (await replica.listOps(['pending', 'inflight'])).filter((o) => type === undefined || o.type === type);
const stored = async (replica: MobileReplica, itemId: string, propertyId: string) => (await replica.listItemProperties([itemId])).find((p) => p.propertyId === propertyId);
const code = async (fn: () => Promise<unknown>): Promise<string> => { try { await fn(); } catch (e) { if (e instanceof ReplicaError) return e.code; throw e; } return 'none'; };
const uid = (n: number): string => `018f0000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const must = (id: string | null): string => { if (id === null) throw new Error('expected an operation'); return id; };
const row = (rig: Rig, sql: string, ...params: SqlValue[]): unknown => rig.db.db.prepare(sql).get(...params);
const rows = (rig: Rig, sql: string): unknown[] => rig.db.db.prepare(sql).all();

describe('properties', () => {
  it('writes the value, queues one operation based on what the editor saw, and folds a second edit into it', async () => {
    const rig = await setup(); const { replica } = rig;
    await seedItem(replica, 't1');
    const first = await replica.structureEdits.setProperty('t1', 'builtin:task:priority', 'high');
    expect((await stored(replica, 't1', 'builtin:task:priority'))?.value).toBe('high');
    expect((await opsOf(replica, 'property.set'))[0]?.opId).toBe(first.opId);
    const envelope = JSON.parse((row(rig, 'SELECT envelope FROM outbox_ops WHERE op_id = ?', first.opId as string) as { envelope: string }).envelope);
    expect(envelope.op).toMatchObject({ type: 'property.set', itemId: 't1', propertyId: 'builtin:task:priority', value: 'high', baseRevision: 0, base: null });
    tick();
    const second = await replica.structureEdits.setProperty('t1', 'builtin:task:priority', 'low');
    expect(second.opId).toBe(first.opId);
    expect(await opsOf(replica, 'property.set')).toHaveLength(1);
    expect((await stored(replica, 't1', 'builtin:task:priority'))?.value).toBe('low');
  });

  it('refuses a bad value, an unknown property and a missing item without writing', async () => {
    const { replica } = await setup();
    await seedItem(replica, 't1');
    expect(await code(() => replica.structureEdits.setProperty('t1', 'builtin:task:priority', 'urgent'))).toBe('invalid-value');
    expect(await code(() => replica.structureEdits.setProperty('t1', 'no-such-property', 'x'))).toBe('unknown-property');
    expect(await code(() => replica.structureEdits.setProperty('ghost', 'builtin:task:priority', 'high'))).toBe('unknown-item');
    expect(await opsOf(replica)).toEqual([]);
  });

  it('keeps the optimistic value against a feed row, adopts the Hub answer, and marks a lost value as a conflict', async () => {
    const rig = await setup(); const { replica } = rig;
    await seedItem(replica, 't1');
    const opId = must((await replica.structureEdits.setProperty('t1', 'builtin:task:priority', 'high')).opId);
    const key = itemPropertyKey('t1', 'builtin:task:priority');
    await apply(replica, [E('item-property', key)], { itemProperties: [{ itemId: 't1', propertyId: 'builtin:task:priority', value: 'medium', base: null, revision: 4, updatedAt: T0 }] });
    expect((await stored(replica, 't1', 'builtin:task:priority'))?.value).toBe('high');
    await replica.applyOpResults([applied(opId, { property: { propertyId: 'builtin:task:priority', value: 'medium', revision: 5, updatedAt: T0, conflict: { reason: 'concurrent-edit', lost: 'high' } } })]);
    expect(await stored(replica, 't1', 'builtin:task:priority')).toMatchObject({ value: 'medium', revision: 5 });
    expect(await replica.listOps(['conflict'])).toMatchObject([{ opId, state: 'conflict', reason: 'concurrent-edit' }]);
    expect(row(rig, 'SELECT COUNT(*) AS n FROM property_pending')).toEqual({ n: 0 });
  });

  it('rolls a refused clear back to the value the Hub confirmed', async () => {
    const { replica } = await setup();
    const U1 = uid(1);
    await seedItem(replica, U1);
    const key = itemPropertyKey(U1, 'builtin:task:priority');
    await apply(replica, [E('item-property', key)], { itemProperties: [{ itemId: U1, propertyId: 'builtin:task:priority', value: 'medium', base: null, revision: 2, updatedAt: T0 }] });
    const opId = must((await replica.structureEdits.clearProperty(U1, 'builtin:task:priority')).opId);
    expect(await stored(replica, U1, 'builtin:task:priority')).toBeUndefined();
    await replica.applyOpResults([rejected(opId, 'stale-plan')]);
    expect(await stored(replica, U1, 'builtin:task:priority')).toMatchObject({ value: 'medium', revision: 2 });
    expect(await replica.listOps(['rejected'])).toMatchObject([{ opId, reason: 'stale-plan' }]);
  });

  it('is idempotent when the same answer arrives again (by opId)', async () => {
    const { replica } = await setup();
    await seedItem(replica, 't1');
    const opId = must((await replica.structureEdits.setProperty('t1', 'builtin:task:priority', 'high')).opId);
    await replica.applyOpResults([applied(opId, { property: { propertyId: 'builtin:task:priority', value: 'high', revision: 1, updatedAt: T0, conflict: null } })]);
    const again = await replica.applyOpResults([{ opId, status: 'duplicate', appliedSeq: 1 }]);
    expect(again.applied + again.duplicates + again.rejected).toBe(0);
    expect(await stored(replica, 't1', 'builtin:task:priority')).toMatchObject({ value: 'high', revision: 1 });
  });
});

describe('tasks', () => {
  it('completes a task: status, completed_at, a local log row and one operation; the Hub answer settles it', async () => {
    const rig = await setup(); const { replica } = rig;
    await seedItem(replica, 't1');
    const out = await replica.structureEdits.completeTask('t1');
    expect(out.task).toMatchObject({ status: 'done', completedAt: clock.toISOString() });
    expect((await stored(replica, 't1', 'builtin:task:status'))?.value).toBe('done');
    expect(await replica.structureReads.taskCompletions('t1')).toEqual([out.completion]);
    expect(await code(() => replica.structureEdits.completeTask('t1'))).toBe('already-finished');
    await replica.applyOpResults([applied(out.opId, { task: { itemId: 't1', status: 'done', due: null, completedAt: out.completion.completedAt, itemRevision: 2 }, completionId: out.completion.id })]);
    expect(row(rig, 'SELECT local FROM task_completions WHERE id = ?', out.completion.id)).toEqual({ local: 0 });
    expect(await replica.listOps(['acked'])).toHaveLength(1);
  });

  it('rolls a refused completion back: the task is as before and the log row is gone', async () => {
    const { replica } = await setup();
    await seedItem(replica, 't1');
    const edit = must((await replica.structureEdits.setProperty('t1', 'builtin:task:due', '2026-12-20')).opId);
    await replica.applyOpResults([applied(edit, { property: { propertyId: 'builtin:task:due', value: '2026-12-20', revision: 1, updatedAt: T0, conflict: null } })]);
    const out = await replica.structureEdits.completeTask('t1');
    await replica.applyOpResults([rejected(out.opId, 'already-finished')]);
    expect(await stored(replica, 't1', 'builtin:task:status')).toBeUndefined();
    expect((await stored(replica, 't1', 'builtin:task:due'))?.value).toBe('2026-12-20');
    expect(await replica.structureReads.taskCompletions('t1')).toEqual([]);
  });

  it('advances a recurring task, skips an occurrence, and undoes both', async () => {
    const rig = await setup(); const { replica } = rig;
    await seedItem(replica, 't1');
    await replica.structureEdits.setProperty('t1', 'builtin:task:due', '2026-12-14');
    await replica.structureEdits.setProperty('t1', 'builtin:task:recurrence', 'FREQ=DAILY');
    const done = await replica.structureEdits.completeTask('t1');
    expect(done.advanced).toBe(true);
    expect(done.task).toMatchObject({ status: 'todo', due: '2026-12-15' });
    const undo = await replica.structureEdits.undoCompleteTask('t1', done.completion.id);
    expect(undo.task).toMatchObject({ status: 'todo', due: '2026-12-14', completedAt: null });
    expect(await replica.structureReads.taskCompletions('t1')).toEqual([]);
    const skipped = await replica.structureEdits.skipTask('t1');
    expect(skipped.task.due).not.toBe('2026-12-14');
    const unskipped = await replica.structureEdits.undoSkipTask('t1');
    expect(unskipped.task.due).toBe('2026-12-14');
    expect((await opsOf(replica)).map((o) => o.type)).toEqual(['property.set', 'property.set', 'task.complete', 'task.complete-undo', 'task.skip', 'task.skip-undo']);
    await replica.applyOpResults([applied(undo.opId, { task: { itemId: 't1', status: 'todo', due: '2026-12-14', completedAt: null, itemRevision: 3 } })]);
    expect(row(rig, 'SELECT COUNT(*) AS n FROM task_completions')).toEqual({ n: 0 });
  });

  it('refuses a skip of a task that does not recur', async () => {
    const { replica } = await setup();
    await seedItem(replica, 't1');
    expect(await code(() => replica.structureEdits.skipTask('t1'))).toBe('not-recurring');
  });

  it('derives the due reminder locally on a due change, with the deterministic id, and drops it on completion', async () => {
    const { replica } = await setup();
    await seedItem(replica, 't1');
    await replica.structureEdits.setProperty('t1', 'builtin:task:due', '2026-12-20T09:00:00.000Z');
    expect(await replica.structureReads.listReminders({ itemId: 't1' })).toMatchObject([{ id: 'rem:t1:due:0', kind: 'due', at: '2026-12-20T09:00:00.000Z', state: 'pending' }]);
    await replica.structureEdits.completeTask('t1');
    expect(await replica.structureReads.listReminders({ itemId: 't1' })).toEqual([]);
  });

  it('buckets the agenda with the portable bucketOf', async () => {
    const { replica } = await setup();
    for (const [id, due] of [['a', '2026-12-10'], ['b', '2026-12-14'], ['c', '2026-12-30'], ['d', null]] as const) {
      await seedItem(replica, id);
      if (due !== null) await replica.structureEdits.setProperty(id, 'builtin:task:due', due);
    }
    await replica.structureEdits.completeTask('d');
    const agenda = await replica.structureReads.taskAgenda({ tz: 'UTC' });
    expect(Object.fromEntries(Object.entries(agenda.buckets).map(([k, v]) => [k, v.map((t) => t.itemId)]))).toEqual({ overdue: ['a'], today: ['b'], upcoming: ['c'], 'no-date': [], done: ['d'] });
  });
});

describe('reminders', () => {
  const rem = (over: Partial<SaveSphereReminder> = {}): SaveSphereReminder => ({ id: 'rem-x', itemId: 'n1', kind: 'custom', at: '2026-12-20T09:00:00.000Z', state: 'pending', snoozedUntil: null, updatedAt: T0, ...over });

  it('creates, snoozes and deletes a custom reminder, each one operation, with a refusal rolling back', async () => {
    const { replica } = await setup();
    await seedItem(replica, 'n1', 'note');
    const created = await replica.structureEdits.createReminder('n1', '2026-12-20T09:00:00.000Z');
    const id = created.reminder.id;
    expect(await replica.structureReads.listReminders({ itemId: 'n1' })).toHaveLength(1);
    await replica.applyOpResults([applied(created.opId, { reminder: created.reminder })]);
    tick();
    const snoozed = await replica.structureEdits.updateReminder(id, { state: 'snoozed', snoozedUntil: '2026-12-20T10:00:00.000Z' });
    expect(snoozed.reminder).toMatchObject({ state: 'snoozed', snoozedUntil: '2026-12-20T10:00:00.000Z' });
    expect(await code(() => replica.structureEdits.updateReminder(id, { state: 'snoozed' }))).toBe('invalid-time');
    await replica.applyOpResults([rejected(snoozed.opId, 'invalid-time')]);
    expect((await replica.structureReads.listReminders({ itemId: 'n1' }))[0]).toMatchObject({ state: 'pending', snoozedUntil: null });
    const del = await replica.structureEdits.deleteReminder(id);
    expect(await replica.structureReads.listReminders({ itemId: 'n1' })).toEqual([]);
    await replica.applyOpResults([rejected(del.opId, 'derived')]);
    expect(await replica.structureReads.listReminders({ itemId: 'n1' })).toHaveLength(1);
  });

  it('refuses to delete a derived reminder and rolls a refused create away', async () => {
    const { replica } = await setup();
    await seedItem(replica, 'n1', 'note');
    await apply(replica, [E('reminder', 'rem:n1:due:0')], { reminders: [rem({ id: 'rem:n1:due:0', kind: 'due' })] });
    expect(await code(() => replica.structureEdits.deleteReminder('rem:n1:due:0'))).toBe('derived');
    const created = await replica.structureEdits.createReminder('n1', '2026-12-21T09:00:00.000Z');
    await replica.applyOpResults([rejected(created.opId, 'not-found')]);
    expect((await replica.structureReads.listReminders({ itemId: 'n1' })).map((r) => r.id)).toEqual(['rem:n1:due:0']);
  });

  it('defers the due reminders inside quiet hours and returns them after, and a snooze takes one out of the due list (Milestone 1023)', async () => {
    const db = new NodeSql(); opened.push(db); await migrateMobileDatabase(db);
    const quiet = { start: '09:00', end: '11:00', tz: 'UTC' };
    clock = new Date('2026-12-14T10:00:00.000Z');
    const replica = createMobileReplica({ db, now: () => clock, newId: () => 'id-q', reminderSettings: () => ({ defaultOffsetsMinutes: [0], ownerTz: 'UTC', quietHours: quiet }) });
    await replica.setOwnerKey(OWNER_KEY);
    await seedItem(replica, 'n1', 'note');
    await apply(replica, [E('reminder', 'rem-q')], { reminders: [rem({ id: 'rem-q', at: '2026-12-14T09:30:00.000Z' })] });
    expect((await replica.structureReads.dueReminders()).reminders).toEqual([]);
    expect((await replica.structureReads.listReminders()).map((r) => r.state)).toEqual(['pending']);
    clock = new Date('2026-12-14T11:30:00.000Z');
    expect((await replica.structureReads.dueReminders()).reminders.map((r) => r.id)).toEqual(['rem-q']);
    await replica.structureEdits.updateReminder('rem-q', { state: 'snoozed', snoozedUntil: '2026-12-14T12:30:00.000Z' });
    expect((await replica.structureReads.dueReminders()).reminders).toEqual([]);
    clock = new Date('2026-12-14T12:30:00.000Z');
    expect((await replica.structureReads.dueReminders()).reminders.map((r) => r.id)).toEqual(['rem-q']);
  });

  it('merges a fed reminder last-writer-wins and lists the due ones', async () => {
    const { replica } = await setup();
    await seedItem(replica, 'n1', 'note');
    await apply(replica, [E('reminder', 'rem-x')], { reminders: [rem({ updatedAt: '2026-12-14T09:00:00.000Z', state: 'dismissed' })] });
    await apply(replica, [E('reminder', 'rem-x')], { reminders: [rem({ updatedAt: '2026-12-13T09:00:00.000Z', state: 'pending' })] });
    expect((await replica.structureReads.listReminders())[0]).toMatchObject({ state: 'dismissed' });
    await apply(replica, [E('reminder', 'rem-y')], { reminders: [rem({ id: 'rem-y', at: '2026-12-14T09:30:00.000Z' })] });
    expect((await replica.structureReads.dueReminders()).reminders.map((r) => r.id)).toEqual(['rem-y']);
    await apply(replica, [E('reminder', 'rem-y', 'delete')]);
    expect((await replica.structureReads.listReminders()).map((r) => r.id)).toEqual(['rem-x']);
  });
});

describe('journal', () => {
  it('derives the offline entry id from the owner key exactly as the Hub does, and queues one open', async () => {
    const { replica } = await setup();
    const out = await replica.structureEdits.openJournal('day', '2026-12-14');
    expect(out).toMatchObject({ created: true, restored: false, itemId: journalItemId({ ownerKey: OWNER_KEY, period: 'day', localDate: '2026-12-14' }) });
    expect(await replica.getItem(out.itemId)).toMatchObject({ type: 'journal' });
    expect((await stored(replica, out.itemId, 'builtin:journal:date'))?.value).toBe('2026-12-14');
    expect((await stored(replica, out.itemId, 'builtin:journal:period'))?.value).toBe('day');
    expect(await replica.structureEdits.openJournal('day', '2026-12-14')).toMatchObject({ opId: null, created: false });
    expect((await replica.structureEdits.openJournal('week', '2026-12-17')).itemId).toBe(journalItemId({ ownerKey: OWNER_KEY, period: 'week', localDate: '2026-12-14' }));
    expect((await replica.structureReads.journalEntries({ from: '2026-12-01', to: '2026-12-31' })).map((e) => [e.date, e.period])).toEqual([['2026-12-14', 'day'], ['2026-12-14', 'week']]);
  });

  it('is not-synced without the owner key, and a refused open removes the entry it made', async () => {
    const none = await setup({ ownerKey: null });
    expect(await code(() => none.replica.structureEdits.openJournal('day', '2026-12-14'))).toBe('not-synced');
    const { replica } = await setup();
    const out = await replica.structureEdits.openJournal('day', '2026-12-14');
    const opId = must(out.opId);
    await replica.applyOpResults([rejected(opId, 'invalid')]);
    await replica.dismissOp(opId);
    expect(await replica.getItem(out.itemId)).toBeNull();
    expect(await code(() => replica.structureEdits.openJournal('month' as never, '2026-12-14'))).toBe('invalid-date');
  });

  it('stores the owner key the Hub announces and ignores an empty one', async () => {
    const { replica } = await setup({ ownerKey: null });
    expect((await replica.state()).ownerKey).toBeNull();
    await replica.setOwnerKey('');
    expect((await replica.state()).ownerKey).toBeNull();
    await replica.setOwnerKey('owner-9');
    expect((await replica.state()).ownerKey).toBe('owner-9');
  });

  it('answers on this day from the entries held', async () => {
    const { replica } = await setup();
    for (const date of ['2025-12-14', '2024-12-14', '2026-12-14']) {
      const id = uid(100 + Number(date.slice(0, 4)) % 100);
      await seedItem(replica, id, 'journal');
      await apply(replica, [E('item-property', itemPropertyKey(id, 'builtin:journal:date'))], { itemProperties: [{ itemId: id, propertyId: 'builtin:journal:date', value: date, base: null, revision: 1, updatedAt: T0 }] });
    }
    expect((await replica.structureReads.journalOnThisDay({ today: '2026-12-14' })).map((e) => [e.date, e.yearsAgo])).toEqual([['2025-12-14', 1], ['2024-12-14', 2]]);
  });
});

describe('cards', () => {
  const cardState = (itemId: string, over: Partial<SaveSphereCardState> = {}): SaveSphereCardState => ({
    itemId, ordinal: 0, kind: 'basic', cardKey: null, due: '2026-12-01T00:00:00.000Z', stability: 0, difficulty: 0, elapsedDays: 0, scheduledDays: 0, learningStep: 0, reps: 0, lapses: 0, state: 'new', lastReview: null,
    updatedAt: T0, revision: 1, ...over,
  } as SaveSphereCardState);
  const seedCard = async (replica: MobileReplica, id = 'f1'): Promise<void> => {
    await seedItem(replica, id, 'flashcard');
    await apply(replica, [E('card-state', `${id}:0`)], { cardStates: [cardState(id)] });
  };
  const review = (id: string, at: string, rating: 1 | 2 | 3 | 4, over: Partial<SaveSphereCardReview> = {}): SaveSphereCardReview => ({ id, itemId: 'f1', ordinal: 0, kind: 'review', rating, reviewedAt: at, durationMs: 0, stateBefore: null, targetId: null, ...over } as SaveSphereCardReview);

  it('reviews a card: a local log row, the replayed state, one operation; undo is a compensating row', async () => {
    const rig = await setup(); const { replica } = rig;
    await seedCard(replica);
    const out = await replica.structureEdits.reviewCard('f1', 0, 3, 1200);
    expect(out.card.state).not.toBe('new');
    expect(out.card.reps).toBe(1);
    tick();
    const undo = await replica.structureEdits.undoReviewCard('f1', 0);
    expect(undo.card.state).toBe('new');
    expect(row(rig, 'SELECT COUNT(*) AS n FROM card_reviews')).toEqual({ n: 2 });
    expect(await code(() => replica.structureEdits.undoReviewCard('f1', 0))).toBe('nothing-to-undo');
    expect(await code(() => replica.structureEdits.reviewCard('f1', 5, 3))).toBe('not-found');
    await replica.applyOpResults([applied(out.opId, { card: cardState('f1', { reps: 1, revision: 2 }) }), applied(undo.opId, {})]);
    expect(row(rig, 'SELECT COUNT(*) AS n FROM card_reviews WHERE local = 1')).toEqual({ n: 0 });
  });

  it('rolls a refused review back and recomputes the state', async () => {
    const rig = await setup(); const { replica } = rig;
    await seedCard(replica);
    const out = await replica.structureEdits.reviewCard('f1', 0, 4);
    await replica.applyOpResults([rejected(out.opId, 'not-found')]);
    expect(row(rig, 'SELECT COUNT(*) AS n FROM card_reviews')).toEqual({ n: 0 });
    expect(row(rig, "SELECT state, reps FROM card_state WHERE item_id = 'f1'")).toEqual({ state: 'new', reps: 0 });
  });

  it('unions fed reviews and recomputes the state exactly as replayCardState does on the same log', async () => {
    const rig = await setup(); const { replica } = rig;
    await seedCard(replica);
    const r1 = review('r1', '2026-12-02T10:00:00.000Z', 3);
    const r2 = review('r2', '2026-12-05T10:00:00.000Z', 4);
    const r3 = review('r3', '2026-12-06T10:00:00.000Z', 1);
    const undo = review('u1', '2026-12-06T11:00:00.000Z', 3, { kind: 'undo', rating: null, targetId: 'r3' });
    // Two pages in a different order, with an overlap: the union is the same.
    await apply(replica, [E('card-review', 'r2'), E('card-review', 'r1')], { cardReviews: [r2, r1] });
    await apply(replica, [E('card-review', 'r3'), E('card-review', 'u1'), E('card-review', 'r1')], { cardReviews: [r3, undo, r1] });
    expect(row(rig, 'SELECT COUNT(*) AS n FROM card_reviews')).toEqual({ n: 4 });
    const scheduler = createScheduler();
    const zero = scheduler.newCardState('2026-12-01T00:00:00.000Z');
    const entries: LogEntry[] = [
      { id: 'r1', cardId: 'f1:0', kind: 'review', rating: 3, at: r1.reviewedAt, durationMs: 0, stateBefore: zero },
      { id: 'r2', cardId: 'f1:0', kind: 'review', rating: 4, at: r2.reviewedAt, durationMs: 0, stateBefore: zero },
      { id: 'r3', cardId: 'f1:0', kind: 'review', rating: 1, at: r3.reviewedAt, durationMs: 0, stateBefore: zero },
      { id: 'u1', cardId: 'f1:0', kind: 'undo', targetId: 'r3', at: undo.reviewedAt },
    ];
    const expected = replayCardState('f1:0', entries, { now: '2026-12-01T00:00:00.000Z', scheduler });
    expect(row(rig, 'SELECT due, stability, difficulty, reps, lapses, state, last_review FROM card_state WHERE item_id = ?', 'f1'))
      .toEqual({ due: expected.due, stability: expected.stability, difficulty: expected.difficulty, reps: expected.reps, lapses: expected.lapses, state: expected.state, last_review: expected.lastReview ?? null });
    // A served state that disagrees with the log is not trusted.
    await apply(replica, [E('card-state', 'f1:0')], { cardStates: [cardState('f1', { reps: 99, state: 'review', due: '2030-01-01T00:00:00.000Z' })] });
    expect(row(rig, 'SELECT reps, due FROM card_state WHERE item_id = ?', 'f1')).toEqual({ reps: expected.reps, due: expected.due });
  });

  const collection = (id: string, name: string, deck?: true) => ({ id, kind: 'collection', name, parentId: null, sort: 0, revision: 1, createdAt: T0, updatedAt: T0, trashedAt: null, ...(deck === undefined ? {} : { deck }) });

  it('lists only the collections the Hub flagged as decks, and builds the day queue', async () => {
    const { replica } = await setup();
    await apply(replica, [E('collection', 'c1'), E('collection', 'c2')], { collections: [collection('c1', 'Spanish', true), collection('c2', 'Loose cards')] as never });
    await apply(replica, [E('item', 'f1'), E('item', 'f2'), E('card-state', 'f1:0'), E('card-state', 'f2:0')], {
      items: [hubItem('f1', { type: 'flashcard', title: 'Hola', collectionIds: ['c1'], createdAt: '2026-12-01T00:00:00.000Z' }), hubItem('f2', { type: 'flashcard', title: 'Adios', collectionIds: ['c2'], createdAt: '2026-12-01T00:00:00.000Z' })],
      cardStates: [cardState('f1'), cardState('f2')],
    });
    expect(await replica.structureReads.listDecks()).toMatchObject([{ id: 'c1', name: 'Spanish', total: 1, new: 1, queue: 1 }]);
    expect(await replica.structureReads.listDecks()).toHaveLength(1);
    const queue = await replica.structureReads.cardQueue({ deckId: 'c1' });
    expect(queue.queue).toMatchObject([{ itemId: 'f1', ordinal: 0, title: 'Hola', state: 'new', front: 'Hola', back: '' }]);
    expect(queue.queue[0]?.intervals).toHaveLength(4);
    expect(await code(() => replica.structureReads.cardQueue({ deckId: 'nope' }))).toBe('not-found');
    await apply(replica, [E('collection', 'c1')], { collections: [collection('c1', 'Spanish')] as never });
    expect(await replica.structureReads.listDecks()).toEqual([]);
  });

  it('serves the front and back of a queue card from the derived passages, a cloze card included', async () => {
    const rig = await setup(); const { replica } = rig;
    await apply(replica, [E('collection', 'c1')], { collections: [collection('c1', 'Mixed', true)] as never });
    await apply(replica, [E('item', 'f1'), E('item', 'f2'), E('item', 'f3'), E('card-state', 'f1:0'), E('card-state', 'f2:0'), E('card-state', 'f2:1'), E('card-state', 'f3:0')], {
      items: [
        hubItem('f1', { type: 'flashcard', title: 'Capital', collectionIds: ['c1'], createdAt: '2026-12-01T00:00:00.000Z' }),
        hubItem('f2', { type: 'flashcard', title: 'Cloze', collectionIds: ['c1'], createdAt: '2026-12-01T00:00:00.000Z' }),
        hubItem('f3', { type: 'flashcard', title: 'Not derived yet', collectionIds: ['c1'], createdAt: '2026-12-01T00:00:00.000Z' }),
      ],
      cardStates: [cardState('f1'), cardState('f2', { kind: 'cloze' }), cardState('f2', { kind: 'cloze', ordinal: 1 }), cardState('f3')],
    });
    const passage = (itemId: string, kind: string, text: string): void => { rig.db.db.prepare('INSERT INTO passages(item_id, block_id, kind, text) VALUES(?, ?, ?, ?)').run(itemId, `b${text.length}`, kind, text); };
    for (const [kind, text] of [['heading', 'Front'], ['paragraph', 'Capital of France?'], ['heading', 'Back'], ['paragraph', 'Paris']] as const) passage('f1', kind, text);
    for (const [kind, text] of [['heading', 'Front'], ['paragraph', '{{c1::Paris}} is in {{c2::France}}']] as const) passage('f2', kind, text);
    rig.db.db.prepare("INSERT INTO passages(item_id, block_id, kind, text, origin) VALUES('f1', 'p1.art', 'ocr', 'noise', 'feed')").run();
    const byCard = new Map((await replica.structureReads.cardQueue({ deckId: 'c1' })).queue.map((c) => [`${c.itemId}:${c.ordinal}`, c]));
    expect(byCard.get('f1:0')).toMatchObject({ front: 'Capital of France?', back: 'Paris' });
    expect(byCard.get('f2:0')).toMatchObject({ front: '[…] is in France', back: '**Paris** is in France' });
    expect(byCard.get('f2:1')).toMatchObject({ front: 'Paris is in […]', back: 'Paris is in **France**' });
    expect(byCard.get('f3:0')).toMatchObject({ front: 'Not derived yet', back: '' });
  });
});

describe('completions feed', () => {
  const completion = (id: string, taskId = 't1', completedAt = '2026-12-10T10:00:00.000Z'): SaveSphereTaskCompletion => ({ id, taskId, completedAt, satisfiedDue: null });

  it('unions by id, ignores an item this device does not hold, and applies a delete', async () => {
    const { replica } = await setup();
    await seedItem(replica, 't1');
    await apply(replica, [E('task-completion', 'c1'), E('task-completion', 'c2')], { taskCompletions: [completion('c1'), completion('c2', 't1', '2026-12-11T10:00:00.000Z')] });
    await apply(replica, [E('task-completion', 'c1'), E('task-completion', 'c9')], { taskCompletions: [completion('c1'), completion('c9', 'unknown')] });
    expect((await replica.structureReads.taskCompletions('t1')).map((c) => c.id)).toEqual(['c2', 'c1']);
    await apply(replica, [E('task-completion', 'c1', 'delete')]);
    expect((await replica.structureReads.taskCompletions('t1')).map((c) => c.id)).toEqual(['c2']);
  });

  it('never lets the feed remove a row this device made and the Hub has not acknowledged', async () => {
    const { replica } = await setup();
    await seedItem(replica, 't1');
    const out = await replica.structureEdits.completeTask('t1');
    await apply(replica, [E('task-completion', out.completion.id, 'delete')]);
    expect((await replica.structureReads.taskCompletions('t1')).map((c) => c.id)).toEqual([out.completion.id]);
  });

  it('names the four log kinds as feed references and drops a malformed card key', async () => {
    const { replica } = await setup();
    const refs = await replica.feedRefs([E('task-completion', 'c1'), E('reminder', 'rem-x'), E('card-review', 'r1'), E('card-state', 'f1:0'), E('card-state', 'no-ordinal'), E('card-state', 'f1:99')]);
    expect(refs.filter((r) => ['task-completion', 'reminder', 'card-review', 'card-state'].includes(r.kind)).map((r) => `${r.kind}:${r.id}`)).toEqual(['task-completion:c1', 'reminder:rem-x', 'card-review:r1', 'card-state:f1:0']);
  });
});

describe('purge and reset', () => {
  const tables = ['task_completions', 'reminders', 'card_state', 'card_reviews', 'property_pending', 'item_properties'];

  it('an item purge removes its completions, reminders, cards and pending bases', async () => {
    const rig = await setup(); const { replica } = rig;
    await seedItem(replica, 't1');
    await replica.structureEdits.setProperty('t1', 'builtin:task:due', '2026-12-20T09:00:00.000Z');
    await replica.structureEdits.completeTask('t1');
    await apply(replica, [E('item', 't1', 'delete')]);
    for (const table of tables) expect(rows(rig, `SELECT 1 FROM ${table}`)).toEqual([]);
  });

  it('reset clears the structure tables with the rest', async () => {
    const rig = await setup(); const { replica } = rig;
    await seedItem(replica, 't1');
    await replica.structureEdits.completeTask('t1');
    await replica.reset({ discardPending: true });
    for (const table of tables) expect(rows(rig, `SELECT 1 FROM ${table}`)).toEqual([]);
  });
});
