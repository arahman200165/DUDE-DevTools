import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { SaveSphereItem, SaveSphereReplicaOpResult } from '@dude-devtools/contracts/hub';
import { compareInbox, countInbox, isInboxMember, matchesInboxTab, matchesSnoozeFilter } from '@dude-devtools/savesphere/inbox';
import { migrateMobileDatabase } from '../storage/migrations';
import type { SqlConnection, SqlDatabase, SqlValue } from '../storage/sql';
import { createMobileReplica } from './replica';
import type { MobileReplica } from './replica';
import { ReplicaError } from './types';
import type { ReplicaFeedEntry } from './types';

/** The inbox on the Android replica (32-SS5, Milestone 1022, PD-261): the twin of the Agent's `replica-inbox-triage.spec.ts` over the real Android migrations: the list and counts, the per-item triage through the EXISTING outbox operations, the reconcile, snooze expiry and the vault. */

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
const HOUR = 3_600_000;
const opened: NodeSql[] = [];
afterEach(async () => { for (const db of opened.splice(0)) { try { await db.close(); } catch { /* closed */ } } });

interface Rig { replica: MobileReplica; db: NodeSql; clock: { at: number } }
async function setup(): Promise<Rig> {
  const clock = { at: Date.parse('2026-12-14T10:00:00.000Z') };
  const db = new NodeSql(); opened.push(db); await migrateMobileDatabase(db);
  let n = 0;
  const replica = createMobileReplica({ db, now: () => new Date(clock.at), newId: () => `id-${String(++n).padStart(4, '0')}` });
  return { replica, db, clock };
}
const iso = (rig: Rig, offsetMs: number): string => new Date(rig.clock.at + offsetMs).toISOString();

const hubItem = (id: string, overrides: Partial<SaveSphereItem> = {}): SaveSphereItem => ({
  id, type: 'note', title: `Item ${id}`, pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1,
  createdAt: T0, updatedAt: T0, collectionIds: [], tags: [], deletedEdit: false, conflictOf: null, createdByDevice: null, ...overrides,
});
let seq = 0;
const entry = (entityKind: ReplicaFeedEntry['entityKind'], entityId: string): ReplicaFeedEntry => ({ seq: ++seq, entityKind, entityId, op: 'upsert', revision: 1 });
const page = (entries: ReplicaFeedEntry[]) => ({ entries, nextSeq: entries[entries.length - 1].seq, headSeq: entries[entries.length - 1].seq });
const seed = (replica: MobileReplica, id: string, extra: Partial<SaveSphereItem> = {}) =>
  replica.applyFeedPage(page([entry('item', id)]), { items: [hubItem(id, { inboxAt: '2026-12-13T10:00:00.000Z', inboxReason: 'capture', snoozedUntil: null, ...extra })] });
const seedCollection = (replica: MobileReplica, id: string, trashedAt: string | null = null) =>
  replica.applyFeedPage(page([entry('collection', id)]), { collections: [{ id, kind: 'notebook' as const, name: `Notebook ${id}`, parentId: null, sort: 0, revision: 1, createdAt: T0, updatedAt: T0, trashedAt }] } as never);
const opsOf = (replica: MobileReplica) => replica.listOps(['pending', 'inflight']);
const opTypes = async (replica: MobileReplica): Promise<string[]> => (await opsOf(replica)).map(o => o.type);
const applied = (opId: string): SaveSphereReplicaOpResult => ({ opId, status: 'applied', appliedSeq: 1, outcome: { type: 'x', status: 'applied' } }) as never;
const rejected = (opId: string, reason: string): SaveSphereReplicaOpResult => ({ opId, status: 'rejected', reason, message: `refused: ${reason}` }) as never;
const ids = async (replica: MobileReplica, query: Parameters<MobileReplica['inboxReads']['list']>[0] = {}): Promise<string[]> => (await replica.inboxReads.list(query)).entries.map(e => e.item.id);
const only = <T>(list: readonly T[]): T => { expect(list).toHaveLength(1); return list[0]; };
const code = async (work: () => Promise<unknown>): Promise<string> => { try { await work(); } catch (error) { if (error instanceof ReplicaError) return error.code; throw error; } return 'none'; };

describe('the inbox list and counts on Android', () => {
  it('lists untriaged live items newest first, with the deleted-edit exception, and never a triaged, trashed or vault item', async () => {
    const { replica } = await setup();
    await seed(replica, 'old', { inboxAt: '2026-12-10T10:00:00.000Z' });
    await seed(replica, 'new', { inboxAt: '2026-12-13T10:00:00.000Z' });
    await seed(replica, 'tie-a', { inboxAt: '2026-12-12T10:00:00.000Z' });
    await seed(replica, 'tie-b', { inboxAt: '2026-12-12T10:00:00.000Z' });
    await seed(replica, 'triaged', { inboxAt: null, inboxReason: null });
    await seed(replica, 'trashed', { trashedAt: '2026-12-13T11:00:00.000Z' });
    await seed(replica, 'edited-after-delete', { trashedAt: '2026-12-13T11:00:00.000Z', deletedEdit: true, inboxReason: 'needs-review', inboxAt: '2026-12-13T12:00:00.000Z' });
    const vault = { ...hubItem('vault-1', { inboxAt: '2026-12-13T10:00:00.000Z', inboxReason: 'capture' }), type: 'credential' } as unknown as SaveSphereItem;
    expect((await replica.applyFeedPage(page([entry('item', 'vault-1')]), { items: [vault] })).refusedVault).toBe(1);
    expect(await ids(replica)).toEqual(['edited-after-delete', 'new', 'tie-b', 'tie-a', 'old']);
    expect((await replica.inboxReads.list()).entries[0]).toMatchObject({ channel: null, seenAgainCount: 0, lastSeenAt: null, bookmark: null });
  });

  it('applies the tab, type, date and snooze filters, and snooze is read when the list is read (a snoozed item reappears at expiry)', async () => {
    const rig = await setup();
    const { replica } = rig;
    await seed(replica, 'cap');
    await seed(replica, 'rev', { inboxReason: 'needs-review', inboxAt: '2026-12-13T11:00:00.000Z' });
    await seed(replica, 'dup', { inboxReason: 'duplicate', inboxAt: '2026-12-13T12:00:00.000Z' });
    await seed(replica, 'file', { type: 'file', inboxAt: '2026-12-13T13:00:00.000Z' });
    await seed(replica, 'napping', { snoozedUntil: iso(rig, 2 * HOUR), inboxAt: '2026-12-13T14:00:00.000Z' });
    expect(await ids(replica, { tab: 'needs-review' })).toEqual(['rev']);
    expect(await ids(replica, { tab: 'duplicates' })).toEqual(['dup']);
    expect(await ids(replica, { type: 'file' })).toEqual(['file']);
    expect(await ids(replica, { from: '2026-12-13T11:30:00.000Z', to: '2026-12-13T13:00:00.000Z' })).toEqual(['dup']);
    expect(await ids(replica)).toEqual(['file', 'dup', 'rev', 'cap']);
    expect(await ids(replica, { snoozed: 'only' })).toEqual(['napping']);
    expect(await ids(replica, { snoozed: 'show' })).toEqual(['napping', 'file', 'dup', 'rev', 'cap']);
    expect(await replica.inboxReads.count()).toMatchObject({ total: 4, snoozed: 1, nextWakeAt: iso(rig, 2 * HOUR) });
    rig.clock.at += 2 * HOUR;
    expect((await ids(replica))[0]).toBe('napping');
    expect(await ids(replica, { snoozed: 'only' })).toEqual([]);
    expect(await replica.inboxReads.count()).toMatchObject({ total: 5, snoozed: 0, nextWakeAt: null });
  });

  it('pages with a keyset cursor that survives ties, and refuses a bad query', async () => {
    const { replica } = await setup();
    for (let i = 0; i < 5; i++) await seed(replica, `i${i}`, { inboxAt: i < 3 ? '2026-12-13T10:00:00.000Z' : `2026-12-13T1${i}:00:00.000Z` });
    const first = await replica.inboxReads.list({ limit: 2 });
    expect(first.entries.map(e => e.item.id)).toEqual(['i4', 'i3']);
    const second = await replica.inboxReads.list({ limit: 2, cursor: first.nextCursor as string });
    expect(second.entries.map(e => e.item.id)).toEqual(['i2', 'i1']);
    const third = await replica.inboxReads.list({ limit: 2, cursor: second.nextCursor as string });
    expect(third.entries.map(e => e.item.id)).toEqual(['i0']);
    expect(third.nextCursor).toBeNull();
    for (const query of [{ cursor: 'not-a-cursor' }, { from: 'never' }, { tab: 'other' as never }, { snoozed: 'maybe' as never }, { type: 'canvas' as never }]) {
      expect(await code(() => replica.inboxReads.list(query)), JSON.stringify(query)).toBe('invalid');
    }
  });

  it('agrees with the portable rules over a mixed fixture (the SQL and isInboxMember, matchesInboxTab, matchesSnoozeFilter, countInbox and compareInbox are one rule)', async () => {
    const rig = await setup();
    const { replica } = rig;
    const kinds: Array<Partial<SaveSphereItem>> = [
      {}, { inboxReason: 'needs-review' }, { inboxReason: 'duplicate' }, { snoozedUntil: iso(rig, HOUR) }, { snoozedUntil: iso(rig, -HOUR) }, { inboxAt: null, inboxReason: null },
      { trashedAt: iso(rig, -HOUR) }, { trashedAt: iso(rig, -HOUR), deletedEdit: true, inboxReason: 'needs-review' }, { snoozedUntil: iso(rig, -1) }, { snoozedUntil: iso(rig, 0) },
    ];
    for (const [i, extra] of kinds.entries()) await seed(replica, `m${i}`, { inboxAt: `2026-12-13T0${i}:00:00.000Z`, ...extra });
    const now = iso(rig, 0);
    const all = await replica.listItems({ trashed: 'any', archived: 'any', limit: 500 });
    const members = all.filter(item => isInboxMember(item));
    for (const tab of ['all', 'needs-review', 'duplicates'] as const) {
      for (const snoozed of ['hide', 'show', 'only'] as const) {
        const expected = members.filter(m => matchesInboxTab(m, tab) && matchesSnoozeFilter(m, snoozed, now)).sort((a, b) => compareInbox({ inboxAt: a.inboxAt as string, id: a.id }, { inboxAt: b.inboxAt as string, id: b.id })).map(m => m.id);
        expect(await ids(replica, { tab, snoozed }), `${tab}/${snoozed}`).toEqual(expected);
      }
    }
    const { now: _now, ...counts } = await replica.inboxReads.count();
    void _now;
    expect(counts).toEqual(countInbox(all, now));
  });
});

describe('triage on Android through the existing operations', () => {
  it('files into a notebook: the membership, the leave and the queued item.update operations; filing again is unchanged', async () => {
    const { replica } = await setup();
    await seedCollection(replica, 'c1');
    await seed(replica, 'a');
    expect(await replica.inboxTriage.triage(['a'], { action: 'file', collectionId: 'c1' })).toMatchObject({ action: 'file', applied: 1, unchanged: 0, failed: 0 });
    expect(await replica.getItem('a')).toMatchObject({ collectionIds: ['c1'], inboxAt: null, inboxReason: null, syncState: 'pending' });
    expect(await opTypes(replica)).toEqual(['item.update']);
    // The Android outbox folds the second step into the first unsent update (one operation, both fields).
    expect((await opsOf(replica)).map(o => (o.envelope.op as { patch: object }).patch)).toEqual([{ collectionIds: ['c1'], inboxAt: null }]);
    expect(await replica.inboxTriage.triage(['a'], { action: 'file', collectionId: 'c1' })).toMatchObject({ applied: 0, unchanged: 1 });
    expect(await opsOf(replica)).toHaveLength(1);
    expect(await ids(replica)).toEqual([]);
  });

  it('tags (normalized, any order), archives, marks done and trashes, each leaving the inbox', async () => {
    const { replica } = await setup();
    for (const id of ['t', 'ar', 'dn', 'tr']) await seed(replica, id);
    expect((await replica.inboxTriage.triage(['t'], { action: 'tag', tags: ['#Fresh', 'work'] })).applied).toBe(1);
    expect(await replica.getItem('t')).toMatchObject({ tags: ['fresh', 'work'], inboxAt: null });
    expect((await replica.inboxTriage.triage(['ar'], { action: 'archive' })).applied).toBe(1);
    expect(await replica.getItem('ar')).toMatchObject({ archived: true, inboxAt: null });
    expect((await replica.inboxTriage.triage(['dn'], { action: 'done' })).applied).toBe(1);
    expect(await replica.getItem('dn')).toMatchObject({ inboxAt: null, archived: false, trashedAt: null });
    expect((await opsOf(replica)).filter(o => o.itemId === 'dn').map(o => o.envelope.op)).toEqual([expect.objectContaining({ type: 'item.update', patch: { inboxAt: null } })]);
    expect((await replica.inboxTriage.triage(['tr'], { action: 'trash' })).applied).toBe(1);
    expect(await replica.getItem('tr')).toMatchObject({ trashedAt: expect.any(String), inboxAt: null });
    expect((await opsOf(replica)).filter(o => o.itemId === 'tr').map(o => o.type)).toEqual(['item.trash']);
    expect(await ids(replica)).toEqual([]);
  });

  it('snoozes until a time, hides the item until then, brings it back at expiry and on unsnooze, and returns a triaged item', async () => {
    const rig = await setup();
    const { replica } = rig;
    await seed(replica, 'a');
    const until = iso(rig, 3 * HOUR);
    expect((await replica.inboxTriage.triage(['a'], { action: 'snooze', until })).applied).toBe(1);
    expect(await replica.getItem('a')).toMatchObject({ snoozedUntil: until, inboxAt: '2026-12-13T10:00:00.000Z' });
    expect(await ids(replica)).toEqual([]);
    expect((await opsOf(replica)).map(o => o.envelope.op)).toEqual([expect.objectContaining({ type: 'item.update', patch: { snoozedUntil: until } })]);
    rig.clock.at += 3 * HOUR;
    expect(await ids(replica)).toEqual(['a']);
    rig.clock.at -= 3 * HOUR;
    expect((await replica.inboxTriage.triage(['a'], { action: 'unsnooze' })).applied).toBe(1);
    expect(await ids(replica)).toEqual(['a']);
    expect((await replica.inboxTriage.triage(['a'], { action: 'unsnooze' })).unchanged).toBe(1);
    await replica.inboxTriage.triage(['a'], { action: 'done' });
    expect(await ids(replica)).toEqual([]);
    expect((await replica.inboxTriage.triage(['a'], { action: 'return' })).applied).toBe(1);
    expect(await replica.getItem('a')).toMatchObject({ inboxAt: iso(rig, 0), inboxReason: 'capture', snoozedUntil: null });
    expect(await ids(replica)).toEqual(['a']);
  });

  it('converts to a task: a NEW task item, a source link and the leave; the note keeps its base kind', async () => {
    const { replica } = await setup();
    await seed(replica, 'n', { title: 'Call the dentist' });
    const result = only((await replica.inboxTriage.triage(['n'], { action: 'convert-to-task' })).results);
    expect(result).toMatchObject({ itemId: 'n', status: 'applied', taskId: expect.any(String) });
    expect(await replica.getItem('n')).toMatchObject({ type: 'note', inboxAt: null });
    expect(await replica.getItem(result.taskId as string)).toMatchObject({ type: 'task', title: 'Call the dentist', syncState: 'pending' });
    const ops = (await opsOf(replica)).map(o => o.envelope.op);
    expect(ops).toHaveLength(3);
    expect(ops[0]).toMatchObject({ type: 'item.create', id: result.taskId, itemType: 'task', title: 'Call the dentist' });
    expect(ops[1]).toMatchObject({ type: 'link.create', fromItemId: result.taskId, toItemId: 'n', kind: 'source' });
    expect(ops[2]).toMatchObject({ type: 'item.update', id: 'n', patch: { inboxAt: null } });
    expect((await replica.inboxTriage.triage([result.taskId as string], { action: 'convert-to-task' })).results[0]).toMatchObject({ status: 'failed', reason: 'already-task' });
  });

  it('is per item, never all-or-nothing: a missing item, a trashed one and a deleted-edit one are each reported', async () => {
    const rig = await setup();
    const { replica } = rig;
    await seed(replica, 'ok');
    await seed(replica, 'gone-edit', { trashedAt: iso(rig, -HOUR), deletedEdit: true, inboxReason: 'needs-review' });
    await seed(replica, 'plain-trashed', { trashedAt: iso(rig, -HOUR), inboxAt: null, inboxReason: null });
    const outcome = await replica.inboxTriage.triage(['ok', 'ghost', 'plain-trashed', 'gone-edit', 'ok'], { action: 'archive' });
    expect(outcome).toMatchObject({ applied: 2, failed: 2, unchanged: 0 });
    expect(outcome.results.map(r => `${r.itemId}:${r.status}${r.reason === undefined ? '' : `:${r.reason}`}`)).toEqual(['ok:applied', 'ghost:failed:not-found', 'plain-trashed:failed:invalid', 'gone-edit:applied']);
    // The deleted-edit item the owner keeps is restored first, then archived (the second step folds into the first unsent update).
    expect(await replica.getItem('gone-edit')).toMatchObject({ trashedAt: null, archived: true });
    expect((await opsOf(replica)).filter(o => o.itemId === 'gone-edit').map(o => o.type)).toEqual(['item.restore', 'item.update']);
    expect((await replica.inboxTriage.triage(['gone-edit'], { action: 'done' })).results[0]).toMatchObject({ status: 'unchanged' });
    await seed(replica, 'again', { trashedAt: iso(rig, -HOUR), deletedEdit: true, inboxReason: 'needs-review' });
    expect((await replica.inboxTriage.triage(['again'], { action: 'done' })).results[0]).toMatchObject({ status: 'failed', reason: 'hub-only' });
  });

  it('refuses a request wrong as a whole before touching anything', async () => {
    const rig = await setup();
    const { replica } = rig;
    await seed(replica, 'a');
    await seedCollection(replica, 'dead', iso(rig, -HOUR));
    expect(await code(() => replica.inboxTriage.triage(['a'], { action: 'file' }))).toBe('not-found');
    expect(await code(() => replica.inboxTriage.triage(['a'], { action: 'file', collectionId: 'ghost' }))).toBe('not-found');
    expect(await code(() => replica.inboxTriage.triage(['a'], { action: 'file', collectionId: 'dead' }))).toBe('invalid');
    expect(await code(() => replica.inboxTriage.triage(['a'], { action: 'tag', tags: [] }))).toBe('invalid');
    expect(await code(() => replica.inboxTriage.triage(['a'], { action: 'snooze' }))).toBe('invalid');
    expect(await code(() => replica.inboxTriage.triage(['a'], { action: 'snooze', until: iso(rig, -HOUR) }))).toBe('invalid');
    expect(await code(() => replica.inboxTriage.triage(['a'], { action: 'snooze', until: iso(rig, 400 * 24 * HOUR) }))).toBe('invalid');
    expect(await code(() => replica.inboxTriage.triage([], { action: 'done' }))).toBe('invalid');
    expect(await code(() => replica.inboxTriage.triage(Array.from({ length: 201 }, (_, i) => `i${i}`), { action: 'done' }))).toBe('invalid');
    expect(await opsOf(replica)).toEqual([]);
    expect(await replica.getItem('a')).toMatchObject({ inboxAt: '2026-12-13T10:00:00.000Z', syncState: 'synced' });
  });

  it('a step that fails rolls the whole item back: nothing half-applied, no operation queued', async () => {
    const { replica } = await setup();
    await seed(replica, 'n', { title: 'Convert me' });
    // A planned conversion mints `id-0001`; an existing item with that id makes the first step throw inside the transaction.
    await seed(replica, 'id-0001', { inboxAt: null, inboxReason: null });
    const result = only((await replica.inboxTriage.triage(['n'], { action: 'convert-to-task' })).results);
    expect(result).toMatchObject({ status: 'failed', reason: 'invalid' });
    expect(await opsOf(replica)).toEqual([]);
    expect(await replica.getItem('n')).toMatchObject({ inboxAt: '2026-12-13T10:00:00.000Z', syncState: 'synced' });
  });

  it('emits one items change and one outbox change per applied item, with no network anywhere', async () => {
    const { replica } = await setup();
    await seed(replica, 'a');
    const kinds: string[] = [];
    replica.onChange(change => { kinds.push(change.kind); });
    await replica.inboxTriage.triage(['a'], { action: 'archive' });
    expect(kinds).toEqual(['items', 'outbox']);
  });
});

describe('the Android outbox and the Hub answer', () => {
  it('queues offline, then reconciles: every operation applied settles the rows', async () => {
    const rig = await setup();
    const { replica } = rig;
    await seedCollection(replica, 'c1');
    await seed(replica, 'a');
    await seed(replica, 'b');
    await replica.inboxTriage.triage(['a'], { action: 'file', collectionId: 'c1' });
    await replica.inboxTriage.triage(['b'], { action: 'snooze', until: iso(rig, 5 * HOUR) });
    expect(await replica.hasPendingChanges()).toBe(true);
    const claimed = await replica.claimOps();
    expect(claimed.map(e => e.op.type)).toEqual(['item.update', 'item.update']);
    expect(await replica.applyOpResults(claimed.map(e => applied(e.opId)))).toMatchObject({ applied: 2, rejected: 0 });
    expect(await replica.getItem('a')).toMatchObject({ syncState: 'synced', collectionIds: ['c1'], inboxAt: null });
    expect(await replica.getItem('b')).toMatchObject({ syncState: 'synced', snoozedUntil: iso(rig, 5 * HOUR) });
    expect(await replica.hasPendingChanges()).toBe(false);
  });

  it('rolls back a refused triage to what the Hub last confirmed, inbox included', async () => {
    const { replica } = await setup();
    await seedCollection(replica, 'c1');
    await seed(replica, 'a');
    await seed(replica, 'b', { inboxReason: 'needs-review' });
    await replica.inboxTriage.triage(['a'], { action: 'file', collectionId: 'c1' });
    await replica.inboxTriage.triage(['b'], { action: 'archive' });
    const claimed = await replica.claimOps();
    await replica.applyOpResults(claimed.map(e => rejected(e.opId, 'limit-exceeded')));
    expect(await replica.getItem('a')).toMatchObject({ collectionIds: [], inboxAt: '2026-12-13T10:00:00.000Z', inboxReason: 'capture', syncState: 'synced' });
    expect(await replica.getItem('b')).toMatchObject({ archived: false, inboxAt: '2026-12-13T10:00:00.000Z', inboxReason: 'needs-review' });
    expect(await ids(replica)).toEqual(['b', 'a']);
    expect(await replica.listOps(['rejected'])).toHaveLength(2);
  });

  it('rolls back a refused trash, and a refused conversion leaves the task as a failed create the owner can dismiss', async () => {
    const { replica } = await setup();
    await seed(replica, 'a');
    await seed(replica, 'n', { title: 'Convert me' });
    await replica.inboxTriage.triage(['a'], { action: 'trash' });
    const trash = await replica.claimOps();
    await replica.applyOpResults(trash.map(e => rejected(e.opId, 'not-found')));
    expect(await replica.getItem('a')).toMatchObject({ trashedAt: null, inboxAt: '2026-12-13T10:00:00.000Z' });
    const taskId = only((await replica.inboxTriage.triage(['n'], { action: 'convert-to-task' })).results).taskId as string;
    const claimed = await replica.claimOps();
    await replica.applyOpResults(claimed.map(e => (e.op.type === 'item.create' ? rejected(e.opId, 'invalid') : rejected(e.opId, 'not-found'))));
    expect(await replica.getItem(taskId)).toMatchObject({ type: 'task', syncState: 'failed' });
    expect(await replica.getItem('n')).toMatchObject({ inboxAt: '2026-12-13T10:00:00.000Z' });
    const failedCreate = (await replica.listOps(['rejected'])).find(o => o.type === 'item.create');
    await replica.dismissOp(failedCreate?.opId as string);
    expect(await replica.getItem(taskId)).toBeNull();
  });

  it('keeps a later Hub row from undoing an unsent triage, and a Hub re-entry (a duplicate capture) resurfaces a snoozed item', async () => {
    const rig = await setup();
    const { replica } = rig;
    await seed(replica, 'a');
    await replica.inboxTriage.triage(['a'], { action: 'done' });
    await seed(replica, 'a', { inboxAt: '2026-12-13T10:00:00.000Z' });
    expect((await replica.getItem('a'))?.inboxAt).toBeNull();
    const other = await setup();
    await seed(other.replica, 'z');
    await other.replica.inboxTriage.triage(['z'], { action: 'snooze', until: iso(other, 10 * HOUR) });
    const sent = await other.replica.claimOps();
    await other.replica.applyOpResults(sent.map(e => applied(e.opId)));
    expect(await ids(other.replica)).toEqual([]);
    await seed(other.replica, 'z', { revision: 2, inboxAt: iso(other, HOUR), inboxReason: 'duplicate', snoozedUntil: null });
    expect(await ids(other.replica)).toEqual(['z']);
    expect(await other.replica.inboxReads.count()).toMatchObject({ total: 1, duplicates: 1 });
  });
});
