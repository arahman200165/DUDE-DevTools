import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { SaveSphereAttachment, SaveSphereItem, SaveSphereReplicaOpResult } from '@dude-devtools/contracts/hub';
import { OUTBOX_MAX_ROWS } from '@dude-devtools/sync/outbox/outbox-op.model';
import { DOC_STATE_CEILING_BYTES as AGENT_STATE, DOC_UPDATE_CEILING_BYTES as AGENT_UPDATE, DOC_PUSH_BATCH_BYTES as AGENT_PUSH } from '../../../device-agent/src/savesphere/ceilings';
import { MOBILE_SCHEMA_VERSION, migrateMobileDatabase } from '../storage/migrations';
import type { SqlConnection, SqlDatabase, SqlValue } from '../storage/sql';
import { MobileStore } from '../storage/store';
import { DOC_PUSH_BATCH_BYTES, DOC_STATE_CEILING_BYTES, DOC_UPDATE_CEILING_BYTES } from './constants';
import { createMobileReplica, type MobileReplica } from './replica';
import { ReplicaError } from './types';
import type { ReplicaFeedEntry } from './types';

class NodeSql implements SqlDatabase {
  readonly db: DatabaseSync;
  private queue = Promise.resolve();
  constructor(file = ':memory:') { this.db = new DatabaseSync(file); }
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
const deleted: string[] = [];
async function setup(): Promise<{ db: NodeSql; replica: MobileReplica; clock: { at: number } }> {
  const clock = { at: Date.parse(T0) };
  const db = new NodeSql(); opened.push(db); await migrateMobileDatabase(db);
  let n = 0;
  deleted.length = 0;
  const replica = createMobileReplica({ db, now: () => new Date(clock.at), newId: () => `id-${String(++n).padStart(4, '0')}`, blobFiles: { delete: async sha => { deleted.push(sha); }, partialSize: async () => 0 } });
  return { db, replica, clock };
}
const hubItem = (id: string, overrides: Partial<SaveSphereItem> = {}): SaveSphereItem => ({
  id, type: 'note', title: `Item ${id}`, pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1,
  createdAt: T0, updatedAt: T0, collectionIds: [], tags: [], deletedEdit: false, conflictOf: null, createdByDevice: null, ...overrides,
});
const sha = (n: number): string => n.toString(16).padStart(64, '0');
const hubAttachment = (id: string, itemId: string, n: number, size: number, overrides: Partial<SaveSphereAttachment> = {}): SaveSphereAttachment =>
  ({ id, itemId, sha256: sha(n), name: `${id}.bin`, mediaType: 'application/octet-stream', size, role: 'attachment', trashedAt: null, revision: 1, createdAt: T0, ...overrides });
const entry = (seq: number, entityKind: ReplicaFeedEntry['entityKind'], entityId: string, op: 'upsert' | 'delete' = 'upsert', revision = 1): ReplicaFeedEntry => ({ seq, entityKind, entityId, op, revision });
const page = (entries: ReplicaFeedEntry[]) => ({ entries, nextSeq: entries.at(-1)?.seq ?? 0, headSeq: entries.at(-1)?.seq ?? 0 });
const bytes = (...v: number[]): Uint8Array => Uint8Array.from(v);
const applied = (opId: string, type: string, status = 'applied', extra: object = {}): SaveSphereReplicaOpResult => ({ opId, status: 'applied', appliedSeq: 10, outcome: { type, status, ...extra } }) as SaveSphereReplicaOpResult;
const rejected = (opId: string): SaveSphereReplicaOpResult => ({ opId, status: 'rejected', reason: 'limit', message: 'Too many.' }) as SaveSphereReplicaOpResult;
async function seed(replica: MobileReplica, items: SaveSphereItem[]): Promise<void> {
  await replica.applyFeedPage(page(items.map((it, i) => entry(i + 1, 'item', it.id))), { items });
}

describe('migration 2 to 8', () => {
  it('applies on a fresh database, re-applies without change and refuses a downgrade', async () => {
    const { db } = await setup();
    expect(MOBILE_SCHEMA_VERSION).toBe(8);
    expect((await db.first<{ user_version: number }>('PRAGMA user_version'))?.user_version).toBe(MOBILE_SCHEMA_VERSION);
    await migrateMobileDatabase(db);
    expect((await db.first<{ user_version: number }>('PRAGMA user_version'))?.user_version).toBe(MOBILE_SCHEMA_VERSION);
    const names = "'bookmarks','replica_state','items','collections','item_collections','tags','item_tags','links','attachments','blobs','docs','doc_updates','doc_pending','outbox_ops','passages','passages_fts','items_fts','item_types','property_defs','item_properties','views','saved_searches'";
    expect(await db.all(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${names})`)).toHaveLength(22);
    expect(await db.first('SELECT budget_bytes FROM replica_state WHERE id = 1')).toEqual({ budget_bytes: 2 * 1024 * 1024 * 1024 });
    await db.exec('PRAGMA user_version=99');
    await expect(migrateMobileDatabase(db)).rejects.toThrow('downgrade');
  });
  it('upgrades a version 1 database that already holds workbench data and leaves it alone', async () => {
    const db = new NodeSql(); opened.push(db);
    const store = await MobileStore.open(db, { deviceId: 'phone', id: () => 'ctx-1', now: () => 1000 });
    const context = await store.activeContext();
    await store.favoriteRepository(context.id).upsert({ id: 'tool:json', kind: 'tool', targetId: 'json', order: 0 });
    for (const t of ['bookmarks', 'passages_fts', 'items_fts', 'passages', 'items', 'replica_state', 'collections', 'item_collections', 'tags', 'item_tags', 'links', 'attachments', 'blobs', 'docs', 'doc_updates', 'doc_pending', 'outbox_ops', 'item_types', 'property_defs', 'item_properties', 'views', 'saved_searches', 'task_completions', 'reminders', 'card_state', 'card_reviews', 'property_pending', 'comment_threads', 'comments', 'marks', 'removed_links', 'link_text_fts', 'link_text']) await db.exec(`DROP TABLE ${t}`);
    await db.exec('PRAGMA user_version=1');
    await migrateMobileDatabase(db);
    expect((await db.first<{ user_version: number }>('PRAGMA user_version'))?.user_version).toBe(MOBILE_SCHEMA_VERSION);
    expect(await store.favoriteRepository(context.id).list()).toHaveLength(1);
    expect(await db.first('SELECT COUNT(*) AS n FROM items')).toEqual({ n: 0 });
  });
  it('cannot store a vault type, even by direct SQL', async () => {
    const { db } = await setup();
    await expect(db.run("INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES('v', 'credential', 't', 'a', 'a')")).rejects.toThrow();
  });
  it('is not counted by the workbench outbox ceiling', async () => {
    const { db, replica } = await setup();
    await db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i <= ${OUTBOX_MAX_ROWS}) INSERT INTO outbox_ops(op_id, ord, op_type, envelope, state, created_at, updated_at) SELECT 'bulk-' || i, i, 'tag.create', '{}', 'acked', 'a', 'a' FROM n`);
    expect((await replica.outbox()).ops.acked).toBeGreaterThan(OUTBOX_MAX_ROWS);
    await replica.queueOp({ type: 'tag.create', name: 'still-works' } as never);
    const store = await MobileStore.open(db, { deviceId: 'phone', id: () => 'ctx-1', now: () => 1000 });
    const context = await store.activeContext();
    await store.favoriteRepository(context.id).upsert({ id: 'tool:json', kind: 'tool', targetId: 'json', order: 0 });
    expect((await store.pending(context.id)).length).toBe(1);
  });
  it('repeats the document ceilings of the Agent and the shared push batch', () => {
    expect([DOC_STATE_CEILING_BYTES, DOC_UPDATE_CEILING_BYTES, DOC_PUSH_BATCH_BYTES]).toEqual([AGENT_STATE, AGENT_UPDATE, AGENT_PUSH]);
  });
});

describe('state and budget', () => {
  it('starts off, needs enabling before confirmation, defaults to the 2 GiB Android budget and validates the owner budget', async () => {
    const { replica } = await setup();
    expect(await replica.state()).toMatchObject({ enabled: false, confirmed: false, budgetBytes: 2 * 1024 ** 3, feedSeq: 0 });
    await expect(replica.markConfirmed()).rejects.toMatchObject({ code: 'not-enabled' });
    await replica.markEnabled();
    await replica.markConfirmed(512 * 1024 ** 2);
    expect(await replica.state()).toMatchObject({ enabled: true, confirmed: true, budgetBytes: 512 * 1024 ** 2 });
    await expect(replica.setBudget(1000)).rejects.toMatchObject({ code: 'invalid' });
    await replica.markDisabled();
    expect(await replica.state()).toMatchObject({ enabled: false, confirmed: false });
  });
  it('resets everything but refuses while changes are unsynced unless they are discarded', async () => {
    const { replica } = await setup();
    await seed(replica, [hubItem('a')]);
    await replica.createItem({ type: 'note', title: 'local' });
    await expect(replica.reset()).rejects.toMatchObject({ code: 'pending-changes' });
    await replica.reset({ discardPending: true });
    expect(await replica.counts()).toEqual({ items: 0, notes: 0, files: 0, bookmarks: 0, trashed: 0 });
    expect(await replica.feedCursor()).toBe(0);
    expect(await replica.listOps()).toEqual([]);
  });
});

describe('feed apply', () => {
  it('stores upserts with the cursor, collapses entries and ignores a replay', async () => {
    const { replica } = await setup();
    const entities = {
      items: [hubItem('a', { title: 'Alpha', tags: ['x'], collectionIds: ['c1'] }), hubItem('f', { type: 'file', title: 'A file' })],
      collections: [{ id: 'c1', kind: 'notebook' as const, name: 'Work', parentId: null, sort: 0, revision: 1, createdAt: T0, updatedAt: T0, trashedAt: null }],
      tags: [{ id: 't1', name: 'x', createdAt: T0, itemCount: 1 }],
      links: [{ id: 'l1', kind: 'related' as const, source: 'manual' as const, fromItemId: 'a', fromBlockId: null, toItemId: 'f', toBlockId: null, targetText: null, label: 'see', createdAt: T0 }],
    };
    const entries = [entry(1, 'item', 'a'), entry(2, 'item', 'f'), entry(3, 'collection', 'c1'), entry(4, 'tag', 't1'), entry(5, 'link', 'l1'), entry(6, 'member', 'a:c1'), entry(7, 'item-tag', 'a:t1')];
    expect((await replica.feedRefs(entries)).map(r => `${r.kind}:${r.id}`).sort()).toEqual(['collection:c1', 'item:a', 'item:f', 'link:l1', 'tag:t1']);
    expect(await replica.applyFeedPage(page(entries), entities)).toMatchObject({ applied: 7, tombstones: 0, refusedVault: 0, cursor: 7 });
    expect(await replica.getItem('a')).toMatchObject({ title: 'Alpha', tags: ['x'], collectionIds: ['c1'], syncState: 'synced', type: 'note' });
    expect((await replica.getItem('f'))?.type).toBe('file');
    expect(await replica.listCollections()).toHaveLength(1);
    expect(await replica.listTags()).toEqual([{ name: 'x', id: 't1', itemCount: 1 }]);
    expect(await replica.backlinks('f')).toHaveLength(1);
    expect(await replica.feedRefs(entries)).toEqual([]);
    expect(await replica.applyFeedPage(page(entries), {})).toMatchObject({ applied: 0, cursor: 7 });
    expect((await replica.state()).headSeq).toBe(7);
  });
  it('rolls the cursor back with the page when the transaction fails', async () => {
    const { replica } = await setup();
    const bad = hubItem('a', { title: null as unknown as string });
    await expect(replica.applyFeedPage(page([entry(1, 'item', 'a')]), { items: [bad] })).rejects.toThrow();
    expect(await replica.feedCursor()).toBe(0);
    expect(await replica.getItem('a')).toBeNull();
  });
  it('removes every trace of a purged item, outbox records and blobs included, and refuses vault types', async () => {
    const { replica, db } = await setup();
    const att = hubAttachment('att1', 'a', 1, 4);
    await replica.applyFeedPage(page([entry(1, 'item', 'a'), entry(2, 'item', 'b'), entry(3, 'attachment', 'att1'), entry(4, 'collection', 'c1'), entry(5, 'link', 'l1')]), {
      items: [hubItem('a', { collectionIds: ['c1'], tags: ['t'] }), hubItem('b')], attachments: [att],
      collections: [{ id: 'c1', kind: 'collection', name: 'C', parentId: null, sort: 0, revision: 1, createdAt: T0, updatedAt: T0, trashedAt: null }],
      links: [{ id: 'l1', kind: 'related', source: 'manual', fromItemId: 'b', fromBlockId: null, toItemId: 'a', toBlockId: null, targetText: null, label: null, createdAt: T0 }],
    });
    await replica.appendLocalUpdate('a', bytes(9), { derived: { passages: [{ blockId: 'p1', kind: 'paragraph', text: 'unforgettable zebra' }], links: [] } });
    await replica.markBlobPresent(att.sha256);
    await replica.editItem('a', { title: 'Secret title' });
    const op = (await replica.listOps())[0];
    await replica.applyOpResults([applied(op.opId, 'item.update')]);
    expect((await replica.search('zebra')).results).toHaveLength(1);
    const result = await replica.applyFeedPage(page([entry(6, 'item', 'a', 'delete'), entry(7, 'collection', 'c1', 'delete'), entry(8, 'item', 'v1')]), { items: [hubItem('v1', { type: 'credential' as never })] });
    expect(result).toMatchObject({ tombstones: 2, refusedVault: 1 });
    expect(await replica.getItem('a')).toBeNull();
    expect(await replica.getItem('v1')).toBeNull();
    expect((await replica.search('zebra')).results).toEqual([]);
    expect((await replica.search('secret')).results).toEqual([]);
    expect(await replica.materializeDoc('a')).toBeNull();
    expect(await replica.listOps()).toEqual([]);
    expect(await replica.listCollections()).toEqual([]);
    expect(result.removedBlobs).toEqual([att.sha256]);
    expect(deleted).toEqual([att.sha256]);
    for (const table of ['passages', 'doc_updates', 'doc_pending', 'item_tags', 'item_collections', 'attachments', 'blobs', 'outbox_ops']) expect(await db.first(`SELECT COUNT(*) AS n FROM ${table}`)).toEqual({ n: 0 });
    expect((await replica.backlinks('a')).length).toBe(0);
    expect((await replica.listLinks('b'))[0]).toMatchObject({ toItemId: null });
  });
  it('keeps unconfirmed local edits when the Hub row arrives and takes its revision as the new base', async () => {
    const { replica } = await setup();
    await seed(replica, [hubItem('a', { title: 'Hub title' })]);
    await replica.editItem('a', { title: 'My title' });
    await replica.applyFeedPage({ entries: [entry(2, 'item', 'a', 'upsert', 5)], nextSeq: 2, headSeq: 2 }, { items: [hubItem('a', { title: 'Hub changed', revision: 5, needsReview: true })] });
    expect(await replica.getItem('a')).toMatchObject({ title: 'My title', revision: 5, needsReview: true, syncState: 'pending' });
  });
});

describe('optimistic edits and the outbox', () => {
  it('commits the row and its operation together, with basedOnRevision and the confirmed base', async () => {
    const { replica } = await setup();
    await seed(replica, [hubItem('a', { title: 'One', revision: 3, tags: ['t'] })]);
    const edited = await replica.editItem('a', { title: 'Two', tags: ['t', 'u'] });
    expect(edited).toMatchObject({ title: 'Two', tags: ['t', 'u'], syncState: 'pending' });
    const [op] = await replica.listOps();
    expect(op.envelope.op).toMatchObject({ type: 'item.update', id: 'a', basedOnRevision: 3, patch: { title: 'Two', tags: ['t', 'u'] }, base: { title: 'One', tags: ['t'] } });
    await replica.editItem('a', { pinned: true });
    const ops = await replica.listOps();
    expect(ops).toHaveLength(1);
    expect(ops[0].envelope.op).toMatchObject({ patch: { title: 'Two', pinned: true }, base: { title: 'One', pinned: false } });
    expect(await replica.editItem('a', { title: 'Two' })).toMatchObject({ title: 'Two' });
    expect(await replica.listOps()).toHaveLength(1);
  });
  it('creates a note optimistically, folds edits into the unsent create and refuses vault and file types', async () => {
    const { replica } = await setup();
    const created = await replica.createItem({ type: 'note', title: 'Draft', tags: ['b', 'a'] });
    expect(created).toMatchObject({ id: 'id-0001', type: 'note', syncState: 'pending', tags: ['a', 'b'] });
    await replica.editItem(created.id, { title: 'Final' });
    const ops = await replica.listOps();
    expect(ops).toHaveLength(1);
    expect(ops[0].envelope.op).toMatchObject({ type: 'item.create', title: 'Final', itemType: 'note' });
    await expect(replica.createItem({ type: 'credential' })).rejects.toMatchObject({ code: 'vault-type' });
    await expect(replica.createItem({ type: 'file' })).rejects.toMatchObject({ code: 'invalid' });
    await expect(replica.queueOp({ type: 'item.create', id: 'x', itemType: 'secure-note', title: '', pinned: false, archived: false, tags: [], collectionIds: [] } as never)).rejects.toMatchObject({ code: 'vault-type' });
    await expect(replica.listItems({ type: 'id-record' as never })).rejects.toBeInstanceOf(ReplicaError);
    await expect(replica.search('x', { type: 'secure-note' as never })).rejects.toMatchObject({ code: 'vault-type' });
  });
  it('trashes and restores with operations and claims, releases and recovers in order', async () => {
    const { replica } = await setup();
    await seed(replica, [hubItem('a'), hubItem('b')]);
    await replica.trashItem('a'); await replica.editItem('b', { pinned: true }); await replica.restoreItem('a');
    expect((await replica.listOps()).map(o => o.type)).toEqual(['item.trash', 'item.update', 'item.restore']);
    const claimed = await replica.claimOps(2);
    expect(claimed.map(c => c.op.type)).toEqual(['item.trash', 'item.update']);
    expect((await replica.outbox()).ops).toMatchObject({ pending: 1, inflight: 2 });
    await replica.releaseOps([claimed[0].opId]);
    expect(await replica.recoverInflight()).toBe(1);
    expect((await replica.outbox()).ops).toMatchObject({ pending: 3, inflight: 0 });
  });
  it('handles every outcome: applied, conflict-copied, deleted-edit and rejected', async () => {
    const { replica } = await setup();
    await seed(replica, [hubItem('a', { title: 'A' }), hubItem('b', { title: 'B' }), hubItem('c', { title: 'C' })]);
    await replica.editItem('a', { title: 'A2' }); await replica.editItem('b', { title: 'B2' }); await replica.editItem('c', { title: 'C2' });
    const created = await replica.createItem({ type: 'note', title: 'New' });
    const [a, b, c, n] = await replica.listOps();
    const summary = await replica.applyOpResults([
      applied(a.opId, 'item.update'),
      applied(b.opId, 'item.update', 'conflict-copied', { conflictCopyId: 'copy-1' }),
      applied(c.opId, 'item.update', 'applied', { deletedEdit: true }),
      rejected(n.opId),
      applied('ghost', 'item.update'),
    ]);
    expect(summary).toMatchObject({ applied: 1, conflicts: 2, rejected: 1, unknown: 1, conflictCopyIds: ['copy-1'] });
    const byId = new Map((await replica.listOps()).map(o => [o.opId, o]));
    expect(byId.get(a.opId)).toMatchObject({ state: 'acked' });
    expect(byId.get(b.opId)).toMatchObject({ state: 'conflict', conflictCopyId: 'copy-1', status: 'conflict-copied' });
    expect(byId.get(c.opId)).toMatchObject({ state: 'conflict', deletedEdit: true });
    expect(byId.get(n.opId)).toMatchObject({ state: 'rejected', reason: 'limit' });
    expect(await replica.getItem('a')).toMatchObject({ syncState: 'synced' });
    expect(await replica.getItem(created.id)).toMatchObject({ syncState: 'failed' });
    expect(await replica.itemSaveStates([created.id, 'a'])).toMatchObject([{ state: 'failed' }, { state: 'saved-to-hub' }]);
    expect(await replica.dismissOp(b.opId)).toBe(true);
    expect(await replica.dismissOp(n.opId)).toBe(true);
    expect(await replica.getItem(created.id)).toBeNull();
    expect(await replica.dismissOp('ghost')).toBe(false);
  });
  it('reverts a refused edit to its confirmed base', async () => {
    const { replica } = await setup();
    await seed(replica, [hubItem('a', { title: 'Hub', tags: ['x'] })]);
    await replica.editItem('a', { title: 'Mine', tags: [] });
    const [op] = await replica.listOps();
    await replica.applyOpResults([rejected(op.opId)]);
    expect(await replica.getItem('a')).toMatchObject({ title: 'Hub', tags: ['x'], syncState: 'synced' });
    expect(await replica.listOps(['rejected'])).toHaveLength(1);
  });
  it('queues ops without an optimistic row and refuses item operations through queueOp', async () => {
    const { replica } = await setup();
    const id = await replica.queueOp({ type: 'tag.create', name: 'x' } as never);
    expect((await replica.listOps())[0]).toMatchObject({ opId: id, type: 'tag.create' });
    await expect(replica.queueOp({ type: 'item.trash', id: 'a' } as never)).rejects.toMatchObject({ code: 'invalid' });
  });
});

describe('documents are opaque bytes', () => {
  it('keeps the log in order: snapshot, Hub-numbered updates, then local pending updates', async () => {
    const { replica } = await setup();
    await seed(replica, [hubItem('a')]);
    expect(await replica.materializeDoc('a')).toBeNull();
    expect(await replica.appendLocalUpdate('a', bytes(1), { opId: 'u1' })).toMatchObject({ opId: 'u1', localId: 1, duplicate: false });
    expect(await replica.appendLocalUpdate('a', bytes(1), { opId: 'u1' })).toMatchObject({ duplicate: true });
    await replica.appendLocalUpdate('a', bytes(2), { opId: 'u2' });
    expect(await replica.applyPulledUpdates('a', [{ seq: 2, bytes: bytes(20) }, { seq: 1, bytes: bytes(10) }, { seq: 4, bytes: bytes(40) }], 4)).toMatchObject({ appended: 2, gap: true, lastSeq: 2 });
    expect(await replica.applyPulledUpdates('a', [{ seq: 2, bytes: bytes(20) }])).toMatchObject({ appended: 0, duplicates: 1 });
    expect(await replica.staleDerivedDocs()).toEqual(['a']);
    await replica.replaceDerived('a', { passages: [{ blockId: 'p', kind: 'paragraph', text: 'ok' }], links: [] });
    expect(await replica.staleDerivedDocs()).toEqual([]);
    const m = (await replica.materializeDoc('a'))!;
    expect(m).toMatchObject({ snapshot: null, baseSeq: 0, lastSeq: 2 });
    expect(m.updates.map(u => [...u.bytes])).toEqual([[10], [20]]);
    expect(m.pending.map(p => [p.opId, [...p.bytes]])).toEqual([['u1', [1]], ['u2', [2]]]);
    expect((await replica.planDocPulls()).pull).toEqual([{ itemId: 'a', docId: 'note-body:a', kind: 'note-body', afterSeq: 2 }]);
  });
  it('rebases onto a snapshot, keeps later updates and pending edits, and refuses a stale or oversized snapshot', async () => {
    const { replica } = await setup();
    await seed(replica, [hubItem('a')]);
    await replica.applyPulledUpdates('a', [1, 2, 3, 4].map(seq => ({ seq, bytes: bytes(seq) })));
    await replica.appendLocalUpdate('a', bytes(99), { opId: 'u1' });
    await replica.applyDocSnapshot('a', bytes(7, 7), 2);
    let m = (await replica.materializeDoc('a'))!;
    expect(m).toMatchObject({ baseSeq: 2, lastSeq: 4 });
    expect([...m.snapshot!]).toEqual([7, 7]);
    expect(m.updates.map(u => u.seq)).toEqual([3, 4]);
    expect(m.pending).toHaveLength(1);
    await expect(replica.applyDocSnapshot('a', bytes(1), 1)).rejects.toMatchObject({ code: 'stale-snapshot' });
    await expect(replica.applyDocSnapshot('a', new Uint8Array(DOC_STATE_CEILING_BYTES + 1), 9)).rejects.toMatchObject({ code: 'doc-too-large' });
    await replica.applyDocSnapshot('a', bytes(8), 50);
    m = (await replica.materializeDoc('a'))!;
    expect(m).toMatchObject({ baseSeq: 50, lastSeq: 50, updates: [] });
  });
  it('bounds updates, requires a note, and claims, acknowledges and parks pending updates', async () => {
    const { replica } = await setup();
    await seed(replica, [hubItem('a'), hubItem('f', { type: 'file' })]);
    await expect(replica.appendLocalUpdate('a', new Uint8Array(DOC_UPDATE_CEILING_BYTES + 1))).rejects.toMatchObject({ code: 'update-too-large' });
    await expect(replica.appendLocalUpdate('a', new Uint8Array(0))).rejects.toMatchObject({ code: 'invalid' });
    await expect(replica.appendLocalUpdate('f', bytes(1))).rejects.toMatchObject({ code: 'not-a-note' });
    await expect(replica.appendLocalUpdate('nope', bytes(1))).rejects.toMatchObject({ code: 'unknown-item' });
    await replica.appendLocalUpdate('a', bytes(1), { opId: 'u1' }); await replica.appendLocalUpdate('a', bytes(2), { opId: 'u2' }); await replica.appendLocalUpdate('a', bytes(3), { opId: 'u3' });
    expect(await replica.docsWithPendingUpdates()).toEqual([{ itemId: 'a', docId: 'note-body:a', kind: 'note-body' }]);
    expect((await replica.claimDocUpdates('a')).map(b => b.opId)).toEqual(['u1', 'u2', 'u3']);
    expect((await replica.outbox()).docUpdates).toEqual({ pending: 0, inflight: 3, failed: 0 });
    await replica.releaseDocUpdates(['u3']);
    await replica.failDocUpdates('a', ['u2'], 'update-too-large');
    await replica.ackDocUpdates('a', ['u1'], 5);
    expect((await replica.outbox()).docUpdates).toEqual({ pending: 1, inflight: 0, failed: 1 });
    expect((await replica.materializeDoc('a'))!.pending.map(p => p.opId)).toEqual(['u2', 'u3']);
    expect(await replica.saveSummary()).toMatchObject({ state: 'failed', failed: 1 });
  });
  it('replaces derived passages and links for search and backlinks', async () => {
    const { replica } = await setup();
    await seed(replica, [hubItem('a'), hubItem('b')]);
    await replica.appendLocalUpdate('a', bytes(1), { derived: { passages: [{ blockId: 'p1', kind: 'paragraph', text: 'hello world' }], links: [{ blockId: 'p1', targetItemId: 'b' }] } });
    expect((await replica.backlinks('b')).map(l => l.fromItemId)).toEqual(['a']);
    await replica.replaceDerived('a', { passages: [{ blockId: 'p1', kind: 'paragraph', text: 'goodbye' }], links: [] });
    expect(await replica.backlinks('b')).toEqual([]);
    expect((await replica.search('hello')).results).toEqual([]);
    expect((await replica.search('goodbye')).results).toHaveLength(1);
  });
  it('lists the passages of a note in block order for the read-only view, and nothing for an item without a derived body', async () => {
    const { replica } = await setup();
    await seed(replica, [hubItem('a'), hubItem('b')]);
    await replica.appendLocalUpdate('a', bytes(1), { derived: { passages: [{ blockId: 'h', kind: 'heading', text: 'Plan' }, { blockId: 'p', kind: 'paragraph', text: 'First' }, { blockId: 'q', kind: 'paragraph', text: 'Second' }], links: [] } });
    expect(await replica.listPassages('a')).toEqual([{ blockId: 'h', kind: 'heading', text: 'Plan' }, { blockId: 'p', kind: 'paragraph', text: 'First' }, { blockId: 'q', kind: 'paragraph', text: 'Second' }]);
    expect(await replica.listPassages('b')).toEqual([]);
  });
  it('stores a handwriting (`ink`) passage, finds it by search with its block anchor, and stores none for a vault item (Milestone 973)', async () => {
    const { replica, db } = await setup();
    const vault = { ...hubItem('v1'), type: 'secure-note' } as unknown as SaveSphereItem;
    await replica.applyFeedPage(page([entry(1, 'item', 'a'), entry(2, 'item', 'v1')]), { items: [hubItem('a'), vault] });
    await replica.appendLocalUpdate('a', bytes(1), { derived: { passages: [{ blockId: 'p1', kind: 'paragraph', text: 'plain words' }, { blockId: 'ink1', kind: 'ink', text: 'quokka itinerary' }], links: [] } });
    expect(await replica.listPassages('a')).toEqual([{ blockId: 'p1', kind: 'paragraph', text: 'plain words' }, { blockId: 'ink1', kind: 'ink', text: 'quokka itinerary' }]);
    const found = (await replica.search('quokka')).results;
    expect(found.map(r => r.item.id)).toEqual(['a']);
    expect(found[0].snippet).toMatchObject({ blockId: 'ink1', kind: 'ink' });
    // the vault item never reached the replica, so there is nowhere to put (or find) a passage for it
    expect(await replica.getItem('v1')).toBeNull();
    await expect(replica.replaceDerived('v1', { passages: [{ blockId: 'ink1', kind: 'ink', text: 'zebracrossing' }], links: [] })).rejects.toMatchObject({ code: 'unknown-item' });
    expect((await replica.search('zebracrossing')).results).toEqual([]);
    expect(await db.first('SELECT COUNT(*) AS n FROM passages WHERE item_id = ?', 'v1')).toEqual({ n: 0 });
  });
});

describe('document kinds and doc_id (Milestone 967, PD-218)', () => {
  const sha64 = 'c'.repeat(64);
  const pdfDoc = (attachmentId: string): string => `pdf-annotations:${attachmentId}:${sha64}`;
  const canvasItem = (id: string): SaveSphereItem => hubItem(id, { type: 'canvas' });
  const docRows = async (db: NodeSql): Promise<unknown[]> => db.all('SELECT doc_id, item_id, kind, remote_seq FROM docs ORDER BY doc_id');

  it('addresses an item-keyed call as the note body and an explicit doc id as its own document', async () => {
    const { replica, db } = await setup();
    await seed(replica, [hubItem('a'), canvasItem('c1')]);
    await replica.appendLocalUpdate('a', bytes(1), { opId: 'n1' });
    await replica.appendLocalUpdate({ itemId: 'a', docId: 'note-body:a' }, bytes(2), { opId: 'n2' });
    await replica.appendLocalUpdate({ itemId: 'c1', docId: 'canvas:c1' }, bytes(9), { opId: 'k1' });
    expect(await db.all('SELECT doc_id, item_id, kind, local_id, op_id FROM doc_pending ORDER BY doc_id, local_id')).toEqual([
      { doc_id: 'canvas:c1', item_id: 'c1', kind: 'canvas', local_id: 1, op_id: 'k1' },
      { doc_id: 'note-body:a', item_id: 'a', kind: 'note-body', local_id: 1, op_id: 'n1' },
      { doc_id: 'note-body:a', item_id: 'a', kind: 'note-body', local_id: 2, op_id: 'n2' },
    ]);
    expect((await replica.materializeDoc('a'))).toMatchObject({ itemId: 'a', docId: 'note-body:a', kind: 'note-body', pending: [{ opId: 'n1' }, { opId: 'n2' }] });
    expect((await replica.materializeDoc({ itemId: 'c1', docId: 'canvas:c1' }))).toMatchObject({ itemId: 'c1', docId: 'canvas:c1', kind: 'canvas', pending: [{ opId: 'k1' }] });
    expect(await replica.docsWithPendingUpdates()).toEqual([
      { itemId: 'c1', docId: 'canvas:c1', kind: 'canvas' }, { itemId: 'a', docId: 'note-body:a', kind: 'note-body' },
    ]);
  });

  it('numbers, claims and acknowledges each document on its own, and a canvas never goes derived-stale', async () => {
    const { replica } = await setup();
    await seed(replica, [hubItem('a'), canvasItem('c1')]);
    const canvas = { itemId: 'c1', docId: 'canvas:c1' };
    await replica.applyPulledUpdates('a', [{ seq: 1, bytes: bytes(1) }]);
    await replica.applyPulledUpdates(canvas, [{ seq: 1, bytes: bytes(11) }, { seq: 2, bytes: bytes(12) }], 2);
    expect((await replica.materializeDoc('a'))).toMatchObject({ lastSeq: 1 });
    expect((await replica.materializeDoc(canvas))).toMatchObject({ lastSeq: 2, updates: [{ seq: 1 }, { seq: 2 }] });
    expect(await replica.staleDerivedDocs()).toEqual(['a']);
    await replica.applyDocSnapshot(canvas, bytes(7), 2);
    expect(await replica.staleDerivedDocs()).toEqual(['a']);
    await replica.appendLocalUpdate(canvas, bytes(5), { opId: 'k1' });
    await replica.appendLocalUpdate('a', bytes(6), { opId: 'n1' });
    expect((await replica.claimDocUpdates(canvas)).map(b => b.opId)).toEqual(['k1']);
    await replica.ackDocUpdates(canvas, ['k1'], 3);
    expect((await replica.materializeDoc(canvas))!.pending).toEqual([]);
    expect((await replica.materializeDoc('a'))!.pending.map(p => p.opId)).toEqual(['n1']);
    await expect(replica.appendLocalUpdate(canvas, bytes(1), { derived: { passages: [], links: [] } })).rejects.toMatchObject({ code: 'invalid' });
  });

  it('keeps the owner rules: a note body needs a note, a canvas needs a canvas, a doc id must match its item', async () => {
    const { replica } = await setup();
    await seed(replica, [hubItem('a'), canvasItem('c1')]);
    await expect(replica.appendLocalUpdate('c1', bytes(1))).rejects.toMatchObject({ code: 'not-a-note' });
    await expect(replica.appendLocalUpdate({ itemId: 'a', docId: 'canvas:a' }, bytes(1))).rejects.toMatchObject({ code: 'not-a-canvas' });
    await expect(replica.appendLocalUpdate({ itemId: 'a', docId: 'canvas:c1' }, bytes(1))).rejects.toMatchObject({ code: 'invalid' });
    await expect(replica.appendLocalUpdate({ itemId: 'a', docId: 'ink:a' }, bytes(1))).rejects.toMatchObject({ code: 'invalid' });
    await expect(replica.appendLocalUpdate({ itemId: 'nope', docId: 'canvas:nope' }, bytes(1))).rejects.toMatchObject({ code: 'unknown-item' });
  });

  it('stores a canvas item, plans its first snapshot and refuses a vault item, and purges every document of an item', async () => {
    const { replica, db } = await setup();
    await seed(replica, [hubItem('a'), canvasItem('c1')]);
    expect((await replica.getItem('c1'))?.type).toBe('canvas');
    expect((await replica.planDocPulls()).snapshot).toEqual([
      { itemId: 'a', docId: 'note-body:a', kind: 'note-body' }, { itemId: 'c1', docId: 'canvas:c1', kind: 'canvas' },
    ]);
    await replica.applyDocSnapshot({ itemId: 'c1', docId: 'canvas:c1' }, bytes(1), 1);
    await replica.applyDocSnapshot('a', bytes(2), 1);
    expect((await replica.planDocPulls()).snapshot).toEqual([]);
    await db.run("INSERT INTO docs(doc_id, item_id, kind, updated_at) VALUES(?, 'c1', 'pdf-annotations', ?)", pdfDoc('att1'), T0);
    await replica.applyFeedPage(page([entry(10, 'item', 'c1', 'delete')]), {});
    expect(await docRows(db)).toEqual([{ doc_id: 'note-body:a', item_id: 'a', kind: 'note-body', remote_seq: 1 }]);
  });

  it('handles feed doc rows: an item id is the note body, a doc id with colons is its own document, and a row it cannot place is dropped', async () => {
    const { replica, db } = await setup();
    const items = [hubItem('a'), canvasItem('c1'), hubItem('f', { type: 'file' })];
    const attachments = [hubAttachment('att1', 'f', 1, 10, { mediaType: 'application/pdf' })];
    await replica.applyFeedPage(page([
      ...items.map((it, i) => entry(i + 1, 'item', it.id)),
      entry(4, 'attachment', 'att1'),
      entry(5, 'doc', 'a', 'upsert', 3),
      entry(6, 'doc', 'canvas:c1', 'upsert', 4),
      entry(7, 'doc', pdfDoc('att1'), 'upsert', 5),
      entry(8, 'doc', pdfDoc('att1'), 'upsert', 6),
      entry(9, 'doc', 'canvas:a', 'upsert', 7), // a canvas doc of a note: not placeable
      entry(10, 'doc', pdfDoc('nope'), 'upsert', 8), // an attachment this replica does not hold
      entry(11, 'doc', 'ink:c1', 'upsert', 9), // not a kind
      entry(12, 'doc', 'note-body:f', 'upsert', 9), // a note body of a file
    ]), { items, attachments });
    expect(await docRows(db)).toEqual([
      { doc_id: 'canvas:c1', item_id: 'c1', kind: 'canvas', remote_seq: 4 },
      { doc_id: 'note-body:a', item_id: 'a', kind: 'note-body', remote_seq: 3 },
      { doc_id: pdfDoc('att1'), item_id: 'f', kind: 'pdf-annotations', remote_seq: 6 },
    ]);
    // The same document named both ways in one page is one row, and a later page raises the number only.
    await replica.applyFeedPage(page([entry(13, 'doc', 'note-body:a', 'upsert', 9), entry(14, 'doc', 'a', 'upsert', 2)]), {});
    expect(await docRows(db)).toContainEqual({ doc_id: 'note-body:a', item_id: 'a', kind: 'note-body', remote_seq: 9 });
    // A member row keeps its colon-split meaning (the item before the colon) and a doc row never refs an entity fetch.
    expect((await replica.feedRefs([entry(15, 'doc', 'canvas:c1'), entry(16, 'member', 'c1:col')])).map(r => `${r.kind}:${r.id}`)).toEqual(['item:c1']);
    // The pull plan names each document with its kind, so the engine passes docId only for a non-body document.
    const plan = await replica.planDocPulls();
    expect(plan.pull).toEqual(expect.arrayContaining([
      { itemId: 'c1', docId: 'canvas:c1', kind: 'canvas', afterSeq: 0 }, { itemId: 'f', docId: pdfDoc('att1'), kind: 'pdf-annotations', afterSeq: 0 }, { itemId: 'a', docId: 'note-body:a', kind: 'note-body', afterSeq: 0 },
    ]));
  });
});

describe('search (FTS5 unicode61, prefix 2 3) and lists', () => {
  it('folds case and diacritics, matches prefixes, ranks a title hit first and returns highlight ranges', async () => {
    const { replica } = await setup();
    await seed(replica, [hubItem('a', { title: 'Résumé of planning' }), hubItem('b', { title: 'Other' }), hubItem('c', { title: 'Plan B', trashedAt: T0 })]);
    await replica.replaceDerived('b', { passages: [{ blockId: 'p', kind: 'paragraph', text: 'A long plan that mentions the resume once.' }], links: [] });
    const resume = await replica.search('RESUME');
    expect(resume.results.map(r => r.item.id).sort()).toEqual(['a', 'b']);
    expect(resume.results[0].item.id).toBe('a');
    expect(resume.results[0].titleRanges).toEqual([{ start: 0, end: 6 }]);
    const prefix = await replica.search('plan', { trashed: 'any' });
    expect(prefix.results.map(r => r.item.id).sort()).toEqual(['a', 'b', 'c']);
    expect((await replica.search('pla', { trashed: 'any' })).results).toHaveLength(3);
    expect((await replica.search('pl', { trashed: 'any' })).results).toHaveLength(3);
    expect((await replica.search('plan')).results).toHaveLength(2);
    const hit = prefix.results.find(r => r.item.id === 'b')!;
    expect(hit.snippet?.text).toContain('plan');
    expect(hit.snippet?.ranges.length).toBeGreaterThan(0);
    expect((await replica.search('plan', { trashed: false })).results.map(r => r.item.id).sort()).toEqual(['a', 'b']);
    expect((await replica.search('AND OR NOT "unbalanced')).results).toEqual([]);
    expect((await replica.search('')).results).toEqual([]);
  });
  it('lists with filters, sort and needs-review', async () => {
    const { replica } = await setup();
    await seed(replica, [
      hubItem('a', { title: 'banana', tags: ['fruit'], updatedAt: '2026-12-06T10:00:01.000Z' }), hubItem('b', { title: 'Apple', pinned: true, needsReview: true, updatedAt: '2026-12-06T10:00:02.000Z' }),
      hubItem('c', { title: 'cherry', archived: true }), hubItem('d', { title: 'gone', trashedAt: T0 }),
    ]);
    expect((await replica.listItems()).map(i => i.id)).toEqual(['b', 'a']);
    expect((await replica.listItems({ sort: 'title' })).map(i => i.id)).toEqual(['b', 'a']);
    expect((await replica.listItems({ tag: 'Fruit' })).map(i => i.id)).toEqual(['a']);
    expect((await replica.listItems({ pinned: true })).map(i => i.id)).toEqual(['b']);
    expect((await replica.listItems({ trashed: true })).map(i => i.id)).toEqual(['d']);
    expect(await replica.listItems({ archived: 'any', trashed: 'any' })).toHaveLength(4);
    expect((await replica.needsReview()).map(i => i.id)).toEqual(['b']);
    expect(await replica.counts()).toEqual({ items: 4, notes: 4, files: 0, bookmarks: 0, trashed: 1 });
  });
});

describe('budget and the pinned LRU rule', () => {
  it('evicts unpinned blobs least recently used first, never a pinned item attachment or a live original', async () => {
    const { replica, clock, db } = await setup();
    await seed(replica, [hubItem('pinned', { pinned: true }), hubItem('file', { type: 'file' }), hubItem('plain')]);
    const MIB = 1024 * 1024;
    await replica.applyFeedPage({ entries: [1, 2, 3, 4].map(n => entry(10 + n, 'attachment', `at${n}`)), nextSeq: 14, headSeq: 14 }, {
      attachments: [
        hubAttachment('at1', 'pinned', 1, 100 * MIB), hubAttachment('at2', 'file', 2, 100 * MIB, { role: 'original' }),
        hubAttachment('at3', 'plain', 3, 100 * MIB), hubAttachment('at4', 'plain', 4, 100 * MIB),
      ],
    });
    for (const [n, at] of [[1, 100], [2, 200], [3, 300], [4, 400]] as const) { clock.at = at; await replica.markBlobPresent(sha(n)); }
    clock.at = 1000;
    expect(await replica.touchBlob(sha(3))).toBe(true);
    expect(await replica.touchBlob(sha(99))).toBe(false);
    await replica.setBudget(256 * MIB);
    const plan = await replica.enforceBudget();
    expect(plan.evict).toEqual([sha(4), sha(3)]);
    expect(plan.overBudget).toBe(false);
    expect(deleted).toEqual([sha(4), sha(3)]);
    const states = await db.all<{ sha256: string; state: string }>('SELECT sha256, state FROM blobs ORDER BY sha256');
    expect(states.map(s => [s.sha256, s.state])).toEqual([[sha(1), 'present'], [sha(2), 'present'], [sha(3), 'absent'], [sha(4), 'absent']]);
    expect((await replica.usage()).blobBytes).toBe(200 * MIB);
    await replica.setBudget(300 * MIB);
    const fetchPlan = await replica.planBlobFetches();
    expect(fetchPlan.fetch).toEqual([]);
    expect(fetchPlan.skippedForBudget).toBe(2);
    await replica.setBudget(2 * 1024 ** 3);
    expect((await replica.planBlobFetches()).fetch.map(f => f.sha256).sort()).toEqual([sha(3), sha(4)]);
  });
});

describe('bookmarks and the inbox (Milestone 898)', () => {
  const T1 = '2026-12-06T11:00:00.000Z';
  const T2 = '2026-12-06T12:00:00.000Z';
  const bookmark = (itemId: string, overrides: Partial<import('@dude-devtools/contracts/hub').SaveSphereBookmark> = {}): import('@dude-devtools/contracts/hub').SaveSphereBookmark => ({
    itemId, url: 'https://example.com/a?utm_source=x', normalizedUrl: 'https://example.com/a', finalUrl: null, siteName: null, description: null, iconSha256: null, imageSha256: null,
    fetchState: 'pending', fetchError: null, fetchedAt: null, archiveState: 'none', archiveError: null, ...overrides,
  });

  it('asks for a bookmark reference, stores the bookmark item with its row and updates the row on a later feed entry', async () => {
    const { replica } = await setup();
    const entries = [entry(1, 'item', 'b1'), entry(2, 'bookmark', 'b1')];
    expect((await replica.feedRefs(entries)).map(r => `${r.kind}:${r.id}`).sort()).toEqual(['bookmark:b1', 'item:b1']);
    const result = await replica.applyFeedPage(page(entries), { items: [hubItem('b1', { type: 'bookmark', title: 'Example' })], bookmarks: [bookmark('b1')] });
    expect(result).toMatchObject({ applied: 2, refusedVault: 0, cursor: 2 });
    expect(await replica.getItem('b1')).toMatchObject({ type: 'bookmark', title: 'Example' });
    expect(await replica.getBookmark('b1')).toEqual(bookmark('b1'));
    // A Hub job (a link fetch) changed the row: only a bookmark entry arrives, at the item's unchanged revision.
    const fetched = bookmark('b1', { siteName: 'Example', fetchState: 'done', fetchedAt: T1, iconSha256: sha(7), finalUrl: 'https://example.com/a' });
    await replica.applyFeedPage({ entries: [entry(3, 'bookmark', 'b1')], nextSeq: 3, headSeq: 3 }, { bookmarks: [fetched] });
    expect(await replica.getBookmark('b1')).toEqual(fetched);
    expect(await replica.counts()).toEqual({ items: 1, notes: 0, files: 0, bookmarks: 1, trashed: 0 });
    expect((await replica.listItems({ type: 'bookmark' })).map(i => i.id)).toEqual(['b1']);
    expect((await replica.search('example')).results.map(h => h.item.id)).toEqual(['b1']);
  });

  it('drops a bookmark row for an item this replica does not hold, ignores one that is not a bookmark, and a purge removes the row', async () => {
    const { replica, db } = await setup();
    await replica.applyFeedPage(page([entry(1, 'item', 'n1'), entry(2, 'bookmark', 'n1'), entry(3, 'bookmark', 'ghost')]), { items: [hubItem('n1')], bookmarks: [bookmark('n1'), bookmark('ghost')] });
    expect(await db.first('SELECT COUNT(*) AS n FROM bookmarks')).toEqual({ n: 0 });
    await replica.applyFeedPage({ entries: [entry(4, 'item', 'b1'), entry(5, 'bookmark', 'b1')], nextSeq: 5, headSeq: 5 }, { items: [hubItem('b1', { type: 'bookmark' })], bookmarks: [bookmark('b1')] });
    expect(await replica.getBookmark('b1')).not.toBeNull();
    await replica.applyFeedPage({ entries: [entry(6, 'item', 'b1', 'delete')], nextSeq: 6, headSeq: 6 }, {});
    expect(await replica.getBookmark('b1')).toBeNull();
    expect(await db.first('SELECT COUNT(*) AS n FROM bookmarks')).toEqual({ n: 0 });
  });

  it('stores the inbox fields of an item, replaces them on a later upsert and keeps a reason only with its entry', async () => {
    const { replica } = await setup();
    await seed(replica, [hubItem('a', { inboxAt: T1, inboxReason: 'capture', snoozedUntil: T2 }), hubItem('b'), hubItem('c', { inboxAt: null, inboxReason: 'capture', snoozedUntil: T2 })]);
    expect(await replica.getItem('a')).toMatchObject({ inboxAt: T1, inboxReason: 'capture', snoozedUntil: T2 });
    expect(await replica.getItem('b')).toMatchObject({ inboxAt: null, inboxReason: null, snoozedUntil: null });
    expect(await replica.getItem('c')).toMatchObject({ inboxAt: null, inboxReason: null, snoozedUntil: null }); // malformed row is coerced, the page still applies
    await replica.applyFeedPage({ entries: [entry(4, 'item', 'a', 'upsert', 2)], nextSeq: 4, headSeq: 4 }, { items: [hubItem('a', { revision: 2, inboxAt: null, inboxReason: null, snoozedUntil: null })] });
    expect(await replica.getItem('a')).toMatchObject({ inboxAt: null, inboxReason: null, snoozedUntil: null, revision: 2 });
  });

  it('applies the inbox patch fields offline: leave, re-enter with a reason, snooze, and the wire rules', async () => {
    const { replica, clock } = await setup();
    await seed(replica, [hubItem('a', { inboxAt: T1, inboxReason: 'capture' })]);
    clock.at = Date.parse(T2);
    // snooze: the item stays in the inbox
    await replica.editItem('a', { snoozedUntil: '2026-12-09T08:00:00.000Z' });
    expect(await replica.getItem('a')).toMatchObject({ inboxAt: T1, inboxReason: 'capture', snoozedUntil: '2026-12-09T08:00:00.000Z', syncState: 'pending' });
    // leave: the snooze goes with it, and the folded operation carries only `inboxAt: null`
    await replica.editItem('a', { inboxAt: null });
    expect(await replica.getItem('a')).toMatchObject({ inboxAt: null, inboxReason: null, snoozedUntil: null });
    let ops = await replica.listOps();
    expect(ops).toHaveLength(1);
    expect(ops[0].envelope.at).toBe(T2);
    expect(ops[0].envelope.op).toMatchObject({ type: 'item.update', basedOnRevision: 1, patch: { inboxAt: null } });
    expect((ops[0].envelope.op as { patch: object }).patch).not.toHaveProperty('inboxReason');
    expect((ops[0].envelope.op as { patch: object }).patch).not.toHaveProperty('snoozedUntil');
    // a snooze of an item that is not in the inbox changes nothing
    await replica.editItem('a', { snoozedUntil: '2026-12-10T08:00:00.000Z' });
    expect(await replica.listOps()).toHaveLength(1);
    // re-enter (reason required), then snooze on top of it keeps the entry
    await replica.editItem('a', { inboxAt: '2026-12-06T13:00:00.000Z', inboxReason: 'duplicate' });
    await replica.editItem('a', { snoozedUntil: '2026-12-11T08:00:00.000Z' });
    expect(await replica.getItem('a')).toMatchObject({ inboxAt: '2026-12-06T13:00:00.000Z', inboxReason: 'duplicate', snoozedUntil: '2026-12-11T08:00:00.000Z' });
    ops = await replica.listOps();
    expect(ops).toHaveLength(1);
    expect((ops[0].envelope.op as { patch: object }).patch).toEqual({ inboxAt: '2026-12-06T13:00:00.000Z', inboxReason: 'duplicate', snoozedUntil: '2026-12-11T08:00:00.000Z' });
    // invalid combinations
    await expect(replica.editItem('a', { inboxAt: '2026-12-06T14:00:00.000Z' })).rejects.toMatchObject({ code: 'invalid' });
    await expect(replica.editItem('a', { inboxReason: 'capture' })).rejects.toMatchObject({ code: 'invalid' });
    await expect(replica.editItem('a', { inboxAt: null, inboxReason: 'capture' })).rejects.toMatchObject({ code: 'invalid' });
    await expect(replica.editItem('a', { inboxAt: null, snoozedUntil: T2 })).rejects.toMatchObject({ code: 'invalid' });
    await expect(replica.editItem('a', { inboxAt: 'not a date', inboxReason: 'capture' })).rejects.toMatchObject({ code: 'invalid' });
    await expect(replica.editItem('a', { inboxAt: T2, inboxReason: 'bogus' as never })).rejects.toMatchObject({ code: 'invalid' });
    // an entry older than the current one changes nothing
    const before = await replica.listOps();
    await replica.editItem('a', { inboxAt: T1, inboxReason: 'capture' });
    expect(await replica.listOps()).toEqual(before);
  });

  it('leaves the inbox implicitly when a tag or collection is added or the item is archived, and not for a removal or an item in the trash', async () => {
    const { replica } = await setup();
    await seed(replica, [
      hubItem('t', { inboxAt: T1, inboxReason: 'capture', tags: ['old'] }), hubItem('c', { inboxAt: T1, inboxReason: 'capture' }), hubItem('r', { inboxAt: T1, inboxReason: 'capture', tags: ['old'] }),
      hubItem('x', { inboxAt: T1, inboxReason: 'capture' }), hubItem('z', { inboxAt: T1, inboxReason: 'needs-review', trashedAt: T1, deletedEdit: true }),
    ]);
    await replica.editItem('t', { tags: ['old', 'new'] });
    await replica.editItem('c', { collectionIds: ['c1'] });
    await replica.editItem('r', { tags: [] });
    await replica.editItem('x', { archived: true });
    await replica.editItem('z', { inboxAt: null }); // ignored for an item in the trash
    for (const id of ['t', 'c', 'x']) expect(await replica.getItem(id), id).toMatchObject({ inboxAt: null, inboxReason: null });
    expect(await replica.getItem('r')).toMatchObject({ inboxAt: T1 });
    expect(await replica.getItem('z')).toMatchObject({ inboxAt: T1, inboxReason: 'needs-review' });
    expect((await replica.listOps()).map(o => o.itemId).sort()).toEqual(['c', 'r', 't', 'x']);
  });

  it('keeps an unconfirmed local inbox edit when the Hub row arrives, and takes the Hub value once it is acknowledged', async () => {
    const { replica } = await setup();
    await seed(replica, [hubItem('a', { inboxAt: T1, inboxReason: 'capture' })]);
    await replica.editItem('a', { inboxAt: null });
    await replica.applyFeedPage({ entries: [entry(2, 'item', 'a', 'upsert', 2)], nextSeq: 2, headSeq: 2 }, { items: [hubItem('a', { revision: 2, inboxAt: T1, inboxReason: 'capture' })] });
    expect(await replica.getItem('a')).toMatchObject({ inboxAt: null, syncState: 'pending', revision: 2 });
    await replica.applyOpResults([applied((await replica.listOps())[0].opId, 'item.update')]);
    await replica.applyFeedPage({ entries: [entry(3, 'item', 'a', 'upsert', 3)], nextSeq: 3, headSeq: 3 }, { items: [hubItem('a', { revision: 3, inboxAt: null, inboxReason: null })] });
    expect(await replica.getItem('a')).toMatchObject({ inboxAt: null, syncState: 'synced', revision: 3 });
  });

  it('refuses an inbox change on a note that is not on the Hub yet and reset clears the bookmarks', async () => {
    const { replica, db } = await setup();
    const note = await replica.createItem({ type: 'note', title: 'local' });
    await expect(replica.editItem(note.id, { inboxAt: T1, inboxReason: 'capture' })).rejects.toMatchObject({ code: 'invalid' });
    expect(await replica.listOps()).toHaveLength(1);
    await replica.applyFeedPage(page([entry(1, 'item', 'b1'), entry(2, 'bookmark', 'b1')]), { items: [hubItem('b1', { type: 'bookmark' })], bookmarks: [bookmark('b1')] });
    await replica.reset({ discardPending: true });
    expect(await db.first('SELECT COUNT(*) AS n FROM bookmarks')).toEqual({ n: 0 });
  });
});

describe('derived passages in the feed (Milestone 988, PD-232)', () => {
  const passage = (kind: 'ocr' | 'annotation', blockId: string, text: string, page: number, attachmentId: string | null = 'att1') => ({ kind, blockId, text, page, attachmentId });
  const fed = (itemId: string, ...passages: ReturnType<typeof passage>[]) => ({ itemId, passages, truncated: false });

  it('asks for the passages of an item, applies them wholesale and finds scan and annotation text offline with kind, page anchor and attachment', async () => {
    const { replica } = await setup();
    await seed(replica, [hubItem('f1', { type: 'file', title: 'Folder' })]);
    const p = page([entry(2, 'passages', 'f1')]);
    expect(await replica.feedRefs(p.entries, 1)).toEqual([{ kind: 'passages', id: 'f1' }]);
    await replica.applyFeedPage(p, { passages: [fed('f1', passage('annotation', 'p1.c9', 'pelican nest', 2), passage('ocr', 'p4.art1', 'osprey tally', 4))] });
    const ocr = (await replica.search('osprey')).results[0];
    expect(ocr?.item.id).toBe('f1');
    expect(ocr?.snippet).toMatchObject({ blockId: 'p4.art1', kind: 'ocr', attachmentId: 'att1' });
    expect((await replica.search('pelican')).results[0]?.snippet).toMatchObject({ kind: 'annotation', blockId: 'p1.c9' });
    // A later answer replaces the whole set, and a delete row removes it.
    await replica.applyFeedPage(page([entry(3, 'passages', 'f1', 'upsert', 2)]), { passages: [fed('f1', passage('ocr', 'p4.art1', 'heron count', 4))] });
    expect((await replica.search('osprey')).results).toEqual([]);
    expect((await replica.search('heron')).results).toHaveLength(1);
    await replica.applyFeedPage(page([entry(4, 'passages', 'f1', 'delete', 3)]), {});
    expect((await replica.search('heron')).results).toEqual([]);
  });

  it('keeps passages the note derive wrote, drops an unknown item, an unmatched kind and anything over the bounds, and removes them with the item', async () => {
    const { replica, db } = await setup();
    await seed(replica, [hubItem('n1', { title: 'Note' })]);
    await replica.applyFeedPage(page([entry(2, 'passages', 'n1'), entry(3, 'passages', 'ghost')]), {
      passages: [fed('n1', passage('ocr', 'p1.art1', 'scanned words', 1), passage('ocr', 'bogus', 'bad anchor', 1)), fed('ghost', passage('ocr', 'p1.art1', 'ghost words', 1))],
    });
    expect((await replica.search('scanned')).results).toHaveLength(1);
    expect((await replica.search('ghost')).results).toEqual([]);
    expect((await replica.search('bad')).results).toEqual([]);
    expect(await db.first("SELECT COUNT(*) AS n FROM passages WHERE origin = 'feed'")).toEqual({ n: 1 });
    // The doc-derived rows are a separate origin: a feed replace never removes them.
    await db.run("INSERT INTO passages(item_id, block_id, kind, text) VALUES('n1', 'b1', 'paragraph', 'body text')");
    await replica.applyFeedPage(page([entry(4, 'passages', 'n1', 'upsert', 2)]), { passages: [fed('n1', passage('ocr', 'p2.art1', 'second scan', 2))] });
    expect(await db.all("SELECT block_id, origin FROM passages ORDER BY block_id")).toEqual([{ block_id: 'b1', origin: 'doc' }, { block_id: 'p2.art1', origin: 'feed' }]);
    // Hostile bounds: a passage over the per-passage cap is dropped whole, and no more than the passage cap is kept.
    const many = [passage('ocr', 'p1.huge', 'x'.repeat(5000), 1), ...Array.from({ length: 450 }, (_, i) => passage('ocr', `p${i + 1}.art1`, `w${i}`, i + 1))];
    await replica.applyFeedPage(page([entry(5, 'passages', 'n1', 'upsert', 3)]), { passages: [fed('n1', ...many)] });
    expect(await db.first("SELECT COUNT(*) AS n FROM passages WHERE origin = 'feed'")).toEqual({ n: 400 });
    expect(await db.first("SELECT COUNT(*) AS n FROM passages WHERE block_id = 'p1.huge'")).toEqual({ n: 0 });
    // A purge removes everything.
    await replica.applyFeedPage(page([entry(6, 'item', 'n1', 'delete')]), {});
    expect(await db.first('SELECT COUNT(*) AS n FROM passages')).toEqual({ n: 0 });
  });
});
