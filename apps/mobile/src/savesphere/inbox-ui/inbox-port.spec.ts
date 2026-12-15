import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { SaveSphereItem, SaveSphereReplicaOpResult } from '@dude-devtools/contracts/hub';
import { migrateMobileDatabase } from '../../storage/migrations';
import type { SqlConnection, SqlDatabase, SqlValue } from '../../storage/sql';
import { createMobileReplica } from '../replica';
import type { MobileReplica } from '../replica';
import type { ReplicaFeedEntry } from '../types';
import { StructureUiError } from '../structure-ui/errors';
import { snapshotOf } from './inbox-model';
import { createInboxPort, notebookOptions, unavailableInboxPort } from './inbox-port';

/** The inbox port over a REAL Android replica (in-memory SQLite, the production migrations): the screen's read and write path, a rejected operation rolling back with a typed error, and the offline queue, with no Hub and no network anywhere in the rig (PD-096). */

class NodeSql implements SqlDatabase {
  readonly db = new DatabaseSync(':memory:');
  private queue = Promise.resolve();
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
const HOUR = 3_600_000;
const opened: NodeSql[] = [];
afterEach(async () => { for (const db of opened.splice(0)) { try { await db.close(); } catch { /* closed */ } } });

async function setup(): Promise<{ replica: MobileReplica; clock: { at: number } }> {
  const clock = { at: Date.parse('2026-12-14T10:00:00.000Z') };
  const db = new NodeSql(); opened.push(db); await migrateMobileDatabase(db);
  let n = 0;
  return { replica: createMobileReplica({ db, now: () => new Date(clock.at), newId: () => `id-${String(++n).padStart(4, '0')}` }), clock };
}
let seq = 0;
const entry = (entityKind: ReplicaFeedEntry['entityKind'], entityId: string): ReplicaFeedEntry => ({ seq: ++seq, entityKind, entityId, op: 'upsert', revision: 1 });
const page = (entries: ReplicaFeedEntry[]) => ({ entries, nextSeq: entries[entries.length - 1].seq, headSeq: entries[entries.length - 1].seq });
const seed = (replica: MobileReplica, id: string, extra: Partial<SaveSphereItem> = {}) => replica.applyFeedPage(page([entry('item', id)]), { items: [{
  id, type: 'note', title: `Item ${id}`, pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1, createdAt: T0, updatedAt: T0, collectionIds: [], tags: [], deletedEdit: false,
  conflictOf: null, createdByDevice: null, inboxAt: '2026-12-13T10:00:00.000Z', inboxReason: 'capture', snoozedUntil: null, ...extra,
} as SaveSphereItem] });
const collection = (id: string, extra: Record<string, unknown> = {}) => ({ id, kind: 'notebook' as const, name: id, parentId: null, sort: 0, revision: 1, createdAt: T0, updatedAt: T0, trashedAt: null, ...extra });
const seedCollections = (replica: MobileReplica, collections: ReturnType<typeof collection>[]) => replica.applyFeedPage(page(collections.map(c => entry('collection', c.id))), { collections } as never);
const rejected = (opId: string, reason: string): SaveSphereReplicaOpResult => ({ opId, status: 'rejected', reason, message: `refused: ${reason}` }) as never;
const failure = async (work: () => Promise<unknown>): Promise<StructureUiError> => { try { await work(); } catch (error) { expect(error).toBeInstanceOf(StructureUiError); return error as StructureUiError; } throw new Error('expected a refusal'); };

describe('the inbox port over the Android replica', () => {
  it('lists, counts and triages from this phone with no Hub: file, then the list and the badge follow', async () => {
    const { replica } = await setup();
    await seedCollections(replica, [collection('c1')]);
    await seed(replica, 'a');
    await seed(replica, 'b', { inboxAt: '2026-12-13T11:00:00.000Z', inboxReason: 'needs-review' });
    const port = createInboxPort(replica);
    expect(port.available).toBe(true);
    expect((await port.list({})).entries.map(e => e.item.id)).toEqual(['b', 'a']);
    expect(await port.count()).toMatchObject({ total: 2, needsReview: 1 });
    expect(await port.notebooks()).toEqual([{ id: 'c1', name: 'c1', depth: 0 }]);
    const outcome = await port.triage(['a'], { action: 'file', collectionId: 'c1' });
    expect(outcome).toMatchObject({ applied: 1, failed: 0 });
    expect((await port.list({})).entries.map(e => e.item.id)).toEqual(['b']);
    expect(await port.count()).toMatchObject({ total: 1 });
    expect((await replica.outbox()).ops.pending).toBe(1);
  });

  it('queues offline: every action is written to the replica first and waits in the outbox until a sync', async () => {
    const { replica } = await setup();
    await seed(replica, 'a');
    await seed(replica, 'b');
    const port = createInboxPort(replica);
    await port.triage(['a'], { action: 'archive' });
    await port.triage(['b'], { action: 'tag', tags: ['later'] });
    expect(await replica.hasPendingChanges()).toBe(true);
    expect((await replica.listOps(['pending'])).map(op => op.type)).toEqual(['item.update', 'item.update']);
    expect(await replica.getItem('a')).toMatchObject({ syncState: 'pending', archived: true });
  });

  it('snoozes with a time, and the item is back at the time with no job and no alarm', async () => {
    const { replica, clock } = await setup();
    await seed(replica, 'a');
    const port = createInboxPort(replica);
    await port.triage(['a'], { action: 'snooze', until: new Date(clock.at + 2 * HOUR).toISOString() });
    expect((await port.list({})).entries).toEqual([]);
    expect((await port.list({ snoozed: 'only' })).entries.map(e => e.item.id)).toEqual(['a']);
    expect((await port.count()).snoozed).toBe(1);
    clock.at += 2 * HOUR;
    expect((await port.list({})).entries.map(e => e.item.id)).toEqual(['a']);
  });

  it('trash is the soft delete, and Undo puts the item back in the inbox where it was (time, reason and snooze)', async () => {
    const { replica, clock } = await setup();
    await seed(replica, 'a', { snoozedUntil: new Date(clock.at + 5 * HOUR).toISOString() });
    await seed(replica, 'b', { inboxReason: 'duplicate' });
    const port = createInboxPort(replica);
    const before = (await port.list({ snoozed: 'show' })).entries;
    const snapshots = before.map(snapshotOf);
    expect((await port.triage(['a', 'b'], { action: 'trash' })).applied).toBe(2);
    expect(await replica.getItem('a')).toMatchObject({ trashedAt: expect.any(String), inboxAt: null });
    expect((await port.list({ snoozed: 'show' })).entries).toEqual([]);
    await port.undoTrash(snapshots);
    expect(await replica.getItem('a')).toMatchObject({ trashedAt: null, inboxAt: '2026-12-13T10:00:00.000Z', inboxReason: 'capture', snoozedUntil: new Date(clock.at + 5 * HOUR).toISOString() });
    expect(await replica.getItem('b')).toMatchObject({ trashedAt: null, inboxAt: '2026-12-13T10:00:00.000Z', inboxReason: 'duplicate' });
    expect((await port.list({ snoozed: 'show' })).entries.map(e => e.item.id).sort()).toEqual(['a', 'b']);
    // Nothing is ever purged here: the trash and its restore are the existing soft-delete operations.
    expect((await replica.listOps(['pending'])).map(op => op.type).every(type => type === 'item.trash' || type === 'item.restore' || type === 'item.update')).toBe(true);
  });

  it('converts to a task and reports the new task id', async () => {
    const { replica } = await setup();
    await seed(replica, 'n', { title: 'Call the dentist' });
    const port = createInboxPort(replica);
    const outcome = await port.triage(['n'], { action: 'convert-to-task' });
    const taskId = outcome.results[0].taskId as string;
    expect(await replica.getItem(taskId)).toMatchObject({ type: 'task', title: 'Call the dentist' });
    expect((await port.list({})).entries).toEqual([]);
  });

  it('turns a rejected operation into a rollback: the item is back in the inbox and the refusal is on the outbox', async () => {
    const { replica } = await setup();
    await seedCollections(replica, [collection('c1')]);
    await seed(replica, 'a');
    const port = createInboxPort(replica);
    await port.triage(['a'], { action: 'file', collectionId: 'c1' });
    expect((await port.list({})).entries).toEqual([]);
    await replica.applyOpResults((await replica.claimOps()).map(e => rejected(e.opId, 'limit-exceeded')));
    expect((await port.list({})).entries.map(e => e.item.id)).toEqual(['a']);
    expect(await replica.getItem('a')).toMatchObject({ collectionIds: [] });
    expect(await replica.listOps(['rejected'])).toHaveLength(1);
  });
});

describe('the typed errors', () => {
  it('turns a refused request into a StructureUiError with a fixed sentence and the replica code', async () => {
    const { replica } = await setup();
    await seed(replica, 'a');
    await seedCollections(replica, [collection('dead', { trashedAt: T0 })]);
    const port = createInboxPort(replica);
    const noBook = await failure(() => port.triage(['a'], { action: 'file', collectionId: 'ghost' }));
    expect(noBook).toMatchObject({ kind: 'not-found', code: 'not-found', message: 'That item, notebook or collection is not on this phone any more.' });
    const dead = await failure(() => port.triage(['a'], { action: 'file', collectionId: 'dead' }));
    expect(dead).toMatchObject({ kind: 'rejected', code: 'invalid' });
    const past = await failure(() => port.triage(['a'], { action: 'snooze', until: '2020-01-01T00:00:00.000Z' }));
    expect(past.message).toMatch(/snooze time/);
    const none = await failure(() => port.triage([], { action: 'done' }));
    expect(none.kind).toBe('rejected');
    const badCursor = await failure(() => port.list({ cursor: 'nope' }));
    expect(badCursor.code).toBe('invalid');
    for (const error of [noBook, dead, past, none, badCursor]) expect(error.message).not.toMatch(/Item a|ghost|dead/);
  });

  it('a screen with no runtime gets the unavailable port: every call rejects the same way', async () => {
    const port = unavailableInboxPort();
    expect(port.available).toBe(false);
    for (const call of [() => port.list({}), () => port.count(), () => port.notebooks(), () => port.tags(), () => port.triage(['a'], { action: 'done' }), () => port.undoTrash([])]) {
      expect(await failure(call)).toMatchObject({ kind: 'unavailable' });
    }
  });
});

describe('the notebook chooser', () => {
  it('lists live ordinary notebooks in tree order with their depth, and leaves out trashed and smart ones', () => {
    const rows = [
      { id: 'b', parentId: null, name: 'B', trashedAt: null, smart: false },
      { id: 'a', parentId: null, name: 'A', trashedAt: null, smart: false },
      { id: 'a1', parentId: 'a', name: 'A1', trashedAt: null, smart: false },
      { id: 'gone', parentId: null, name: 'Gone', trashedAt: T0, smart: false },
      { id: 'smart', parentId: null, name: 'Smart', trashedAt: null, smart: true },
      { id: 'orphan', parentId: 'missing', name: 'Orphan', trashedAt: null, smart: false },
    ];
    expect(notebookOptions(rows as never).map(option => `${option.depth}:${option.id}`)).toEqual(['0:b', '0:a', '1:a1', '0:orphan']);
  });
});
