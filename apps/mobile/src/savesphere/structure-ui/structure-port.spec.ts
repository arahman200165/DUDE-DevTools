import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { SaveSphereItem } from '@dude-devtools/contracts/hub';
import { BUILTIN_PROPERTY_DEFS } from '@dude-devtools/savesphere/structure-builtins';
import { migrateMobileDatabase } from '../../storage/migrations';
import type { SqlConnection, SqlDatabase, SqlValue } from '../../storage/sql';
import { createMobileReplica } from '../replica';
import type { MobileReplica } from '../replica';
import { ReplicaError } from '../types';
import type { ReplicaEntities, ReplicaFeedEntry } from '../types';
import { PROP_DUE, PROP_PRIORITY, PROP_STATUS, bucketModels, quickAddPreview } from './agenda-model';
import { StructureUiError, mapStructureError } from './errors';
import { propertyRows } from './property-model';
import { createStructurePort, unavailablePort } from './structure-port';

/** The structure port over a REAL Android replica (in-memory SQLite, the production migrations): the screens' read and write path, with no Hub and no network anywhere in the rig (PD-096). */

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
const opened: NodeSql[] = [];
afterEach(async () => { for (const db of opened.splice(0)) { try { await db.close(); } catch { /* closed */ } } });
let seq = 0;
const E = (entityKind: ReplicaFeedEntry['entityKind'], entityId: string): ReplicaFeedEntry => ({ seq: ++seq, entityKind, entityId, op: 'upsert', revision: 1 });
const apply = (replica: MobileReplica, entries: ReplicaFeedEntry[], entities: ReplicaEntities = {}) => replica.applyFeedPage({ entries, nextSeq: entries[entries.length - 1]?.seq ?? 0, headSeq: entries[entries.length - 1]?.seq ?? 0 }, entities);

async function setup(options: { ownerKey?: boolean } = {}): Promise<MobileReplica> {
  let ids = 0;
  const db = new NodeSql(); opened.push(db); await migrateMobileDatabase(db);
  const replica = createMobileReplica({ db, now: () => new Date('2026-12-14T10:00:00.000Z'), newId: () => `id-${String(++ids).padStart(4, '0')}` });
  if (options.ownerKey === true) await replica.setOwnerKey('owner-test-1');
  const defs = BUILTIN_PROPERTY_DEFS.map(d => ({ ...d, builtin: true, revision: 1, createdAt: T0, updatedAt: T0, deletedAt: null, needsReview: false, conflictOf: null }));
  await apply(replica, defs.map(d => E('property-def', d.id)), { propertyDefs: defs as never });
  return replica;
}

const NOW = '2026-12-14T10:00:00.000Z';

describe('the structure port over the Android replica', () => {
  it('a quick-added task lands in its bucket, completes with an undo, and works with no Hub at all', async () => {
    const port = createStructurePort(await setup());
    const preview = quickAddPreview('buy milk tomorrow !high', { now: NOW, tz: 'UTC' });
    expect(preview.canSave).toBe(true);
    expect(preview.writes.map(write => write.propertyId)).toEqual([PROP_STATUS, PROP_DUE, PROP_PRIORITY]);
    const id = await port.createTask(preview.title, preview.writes);
    let agenda = await port.agenda('UTC');
    expect(bucketModels(agenda).find(model => model.info.id === 'upcoming')?.rows.map(row => row.title)).toEqual(['buy milk']);
    const done = await port.completeTask(id, 'UTC');
    agenda = await port.agenda('UTC');
    expect(agenda.counts.done).toBe(1);
    expect(agenda.counts.upcoming).toBe(0);
    await port.undoComplete(id, done.completionId);
    agenda = await port.agenda('UTC');
    expect(agenda.counts.upcoming).toBe(1);
  });

  it('lists the properties of an item with its stored values and edits one by the validated write', async () => {
    const replica = await setup();
    const port = createStructurePort(replica);
    const id = await port.createTask('write report', [{ propertyId: PROP_STATUS, value: 'todo' }]);
    const before = propertyRows(await port.itemProperties(id));
    expect(before.map(row => row.id)).toContain(PROP_DUE);
    await port.setProperty(id, PROP_DUE, '2026-12-20');
    const after = propertyRows(await port.itemProperties(id));
    expect(after.find(row => row.id === PROP_DUE)?.text).toBe('2026-12-20');
    await port.setProperty(id, PROP_DUE, null);
    expect(propertyRows(await port.itemProperties(id)).find(row => row.id === PROP_DUE)?.text).toBe('empty');
  });

  it('turns a refusal of the replica into a typed error with a fixed sentence', async () => {
    const port = createStructurePort(await setup());
    const id = await port.createTask('x', []);
    const error = await port.setProperty(id, PROP_DUE, 'not a date').catch((issue: unknown) => issue);
    expect(error).toBeInstanceOf(StructureUiError);
    expect((error as StructureUiError).kind).toBe('rejected');
    expect((error as StructureUiError).message).not.toContain('not a date');
    const missing = await port.completeTask('nope', 'UTC').catch((issue: unknown) => issue);
    expect((missing as StructureUiError).kind).toBe('not-found');
  });

  it('opening the journal without the owner key is not-synced, and with it creates the entry offline', async () => {
    const refused = await createStructurePort(await setup()).openJournal('day', '2026-12-14').catch((issue: unknown) => issue);
    expect((refused as StructureUiError).kind).toBe('not-synced');
    const port = createStructurePort(await setup({ ownerKey: true }));
    const opened = await port.openJournal('day', '2026-12-14');
    expect(opened.created).toBe(true);
    expect(await port.journalEntries('2026-12-01', '2026-12-31')).toEqual([{ id: opened.itemId, date: '2026-12-14', period: 'day' }]);
    expect((await port.openJournal('day', '2026-12-14')).created).toBe(false);
  });

  it('evaluates no view on an empty replica and reads empty decks and queues without error', async () => {
    const port = createStructurePort(await setup());
    expect((await port.views()).views).toEqual([]);
    expect(await port.decks('UTC')).toEqual([]);
    expect((await port.queue(null, 'UTC')).queue).toEqual([]);
    expect(await port.remindersOf('nothing')).toEqual([]);
  });
});

describe('the due reminders of the home (Milestone 1023)', () => {
  it('reads them through the replica and turns a refusal into a typed error', async () => {
    const due = { reminders: [], now: '2026-12-14T10:00:00.000Z' };
    const port = createStructurePort({ structureReads: { dueReminders: async () => due } } as never);
    expect(await port.dueReminders()).toBe(due);
    const failing = createStructurePort({ structureReads: { dueReminders: async () => { throw new Error('boom: secret'); } } } as never);
    const error = await failing.dueReminders().catch((issue: unknown) => issue);
    expect(error).toBeInstanceOf(StructureUiError);
    expect((error as StructureUiError).message).not.toContain('secret');
  });
});

describe('errors and the unavailable port', () => {
  it('maps a ReplicaError by code, any other throw to the generic sentence', () => {
    expect(mapStructureError(new ReplicaError('series-over', 'internal detail')).message).toBe('The last occurrence of this repeating task has passed.');
    expect(mapStructureError(new ReplicaError('limit', 'a sentence with a secret')).kind).toBe('failed');
    expect(mapStructureError(new Error('boom: secret')).message).not.toContain('secret');
    const typed = new StructureUiError('unavailable', 'x');
    expect(mapStructureError(typed)).toBe(typed);
  });

  it('with no runtime every call rejects unavailable', async () => {
    const port = unavailablePort();
    expect(port.available).toBe(false);
    for (const call of [() => port.agenda('UTC'), () => port.queue(null, 'UTC'), () => port.dueReminders(), () => port.openJournal('day', '2026-12-14'), () => port.setProperty('a', 'b', 'c')]) {
      expect(((await call().catch((issue: unknown) => issue)) as StructureUiError).kind).toBe('unavailable');
    }
  });
});
