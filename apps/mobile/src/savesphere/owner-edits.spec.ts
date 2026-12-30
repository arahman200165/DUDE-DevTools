import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { HubApiError } from '@dude-devtools/api-client';
import type {
  SaveSphereItem, SaveSphereLink, SaveSphereReplicaComment, SaveSphereReplicaCommentThread, SaveSphereReplicaMark, SaveSphereReplicaOpEnvelope, SaveSphereReplicaOpResult,
} from '@dude-devtools/contracts/hub';
import { MOBILE_MIGRATIONS, migrateMobileDatabase } from '../storage/migrations';
import type { SqlConnection, SqlDatabase, SqlValue } from '../storage/sql';
import type { MobileReplicaHubPort } from './hub-port';
import { createMobileReplica, type MobileReplica } from './replica';
import { createMobileReplicaEngine, type ReplicaEngineFiles } from './sync-engine';
import type { ReplicaEntities, ReplicaEntityRef, ReplicaFeedEntry } from './types';

/** Comments, marks, the offline owner operations and the linked-title index on the Android replica (32-SS6, Milestone 1080, schema 8): the twin of the Agent's `replica-owner-ops.spec.ts`. */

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
const opened: NodeSql[] = [];
afterEach(async () => { for (const db of opened.splice(0)) await db.close(); });

const hubItem = (id: string, over: Partial<SaveSphereItem> = {}): SaveSphereItem => ({
  id, type: 'note', title: `Item ${id}`, pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1,
  createdAt: T0, updatedAt: T0, collectionIds: [], tags: [], deletedEdit: false, conflictOf: null, createdByDevice: null, ...over,
});
const thread = (id: string, itemId: string): SaveSphereReplicaCommentThread => ({ id, itemId, anchor: { kind: 'item' }, quote: '', orphaned: false, resolved: null, revision: 1, createdAt: T0, updatedAt: T0 });
const comment = (id: string, threadId: string, itemId: string, over: Partial<SaveSphereReplicaComment> = {}): SaveSphereReplicaComment => ({
  id, threadId, itemId, author: { kind: 'guest', name: 'Gale' }, mine: false, body: 'Hello', revision: 1, createdAt: T0, editedAt: null, ...over,
});
const mark = (id: string): SaveSphereReplicaMark => ({ kind: 'item', id, people: true, link: false, via: ['item'], tasksOnly: false, guestCreated: false, guestWritten: true, guestName: 'Gale', lastGuestEditAt: T0, suggestionCount: 2 });
const link = (id: string, from: string, to: string, over: Partial<SaveSphereLink> = {}): SaveSphereLink => ({ id, kind: 'related', source: 'manual', fromItemId: from, fromBlockId: null, toItemId: to, toBlockId: null, targetText: null, label: null, createdAt: T0, ...over });

/** The replica routes, over maps: the feed, the entities, the operations and the document pushes. */
class FakeHub {
  private seq = 0;
  private readonly feed: ReplicaFeedEntry[] = [];
  private readonly rows = new Map<string, unknown>();
  readonly calls: string[] = [];
  readonly forced = new Map<string, SaveSphereReplicaOpResult>();
  outdated = false;
  down = false;

  private push(entityKind: ReplicaFeedEntry['entityKind'], entityId: string, op: 'upsert' | 'delete' = 'upsert'): void { this.feed.push({ seq: ++this.seq, entityKind, entityId, op, revision: 1 }); }
  put(kind: ReplicaFeedEntry['entityKind'], id: string, value: unknown): void { this.rows.set(`${kind}|${id}`, value); this.push(kind, id); }
  remove(kind: ReplicaFeedEntry['entityKind'], id: string): void { this.rows.delete(`${kind}|${id}`); this.push(kind, id, 'delete'); }

  readonly port = {
    readFeed: async (query: { afterSeq: number; limit: number }) => {
      if (this.outdated) throw new HubApiError(409, 'conflict', 'Update DUDE on this device to keep SaveSphere in sync.', 'replica-outdated');
      const entries = this.feed.filter((e) => e.seq > query.afterSeq).slice(0, query.limit);
      return { entries, nextSeq: entries.at(-1)?.seq ?? query.afterSeq, hasMore: false, headSeq: this.seq };
    },
    readEntities: async (refs: readonly ReplicaEntityRef[]): Promise<ReplicaEntities> => {
      const pick = <T,>(kind: string): T[] => refs.filter((r) => r.kind === kind).flatMap((r) => { const v = this.rows.get(`${kind}|${r.id}`); return v === undefined ? [] : [v as T]; });
      return { items: pick('item'), collections: pick('collection'), links: pick('link'), commentThreads: pick('comment-thread'), comments: pick('comment'), marks: pick('mark') };
    },
    pushOps: async (ops: readonly SaveSphereReplicaOpEnvelope[]) => {
      if (this.down) throw new HubApiError(503, 'unavailable', 'Down.', 'unavailable');
      this.calls.push('pushOps');
      return { results: ops.map((o) => this.forced.get(o.opId) ?? { opId: o.opId, status: 'applied', appliedSeq: this.seq, outcome: { type: o.op.type } } as SaveSphereReplicaOpResult), headSeq: this.seq };
    },
    pushDocUpdates: async () => { this.calls.push('pushDocUpdates'); return { results: [], lastSeq: 1 }; },
    pullDocUpdates: async () => ({ updates: [], lastSeq: 0, hasMore: false }),
    getDoc: async (itemId: string) => ({ itemId, state: '', seq: 0, bytes: 0 }),
    reportUsage: async () => ({}),
    enable: async () => ({ ownerKey: 'owner-test' }),
  } as unknown as MobileReplicaHubPort;
}

const NO_FILES: ReplicaEngineFiles = {
  async delete() { /* none */ }, async partialSize() { return 0; }, async append() { /* none */ }, async readPartial() { return new Uint8Array(0); }, async commit() { /* none */ }, async discardPartial() { /* none */ },
};

async function setup(): Promise<{ db: NodeSql; replica: MobileReplica; edits: MobileReplica['ownerEdits']; hub: FakeHub; sync: () => ReturnType<ReturnType<typeof createMobileReplicaEngine>['syncOnce']> }> {
  const db = new NodeSql(); opened.push(db); await migrateMobileDatabase(db);
  let n = 0;
  const replica = createMobileReplica({ db, now: () => new Date(T0), newId: () => `id-${String(++n).padStart(4, '0')}`, blobFiles: NO_FILES });
  await replica.markEnabled();
  await replica.markConfirmed();
  await replica.setOwnerKey('owner-test');
  const hub = new FakeHub();
  const engine = createMobileReplicaEngine({ replica, hub: hub.port, files: NO_FILES, consent: () => true, now: () => new Date(T0) });
  return { db, replica, edits: replica.ownerEdits, hub, sync: () => engine.syncOnce({ assertActive: () => undefined }) };
}
const rejected = (opId: string): SaveSphereReplicaOpResult => ({ opId, status: 'rejected', reason: 'invalid', message: 'Refused.' }) as SaveSphereReplicaOpResult;

describe('migration 8', () => {
  it('keeps the replica of schema 7, indexes its linked titles and resets the feed cursor', async () => {
    const db = new NodeSql(); opened.push(db);
    for (const sql of MOBILE_MIGRATIONS.slice(0, 7)) db.db.exec(sql);
    db.db.exec(`PRAGMA user_version=7; UPDATE replica_state SET feed_seq = 41;
      INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES('a', 'note', 'Source', 't', 't'), ('b', 'note', 'Zeppelin', 't', 't');
      INSERT INTO passages(item_id, block_id, kind, text) VALUES('a', 'b1', 'paragraph', 'see the');
      INSERT INTO links(link_id, kind, source, from_item_id, from_block_id, to_item_id, created_at) VALUES('l', 'wikilink', 'wikilink', 'a', 'b1', 'b', 't');`);
    await migrateMobileDatabase(db);
    expect(await db.first('SELECT feed_seq FROM replica_state')).toEqual({ feed_seq: 0 });
    expect(await db.all('SELECT item_id, titles FROM link_text')).toEqual([{ item_id: 'a', titles: 'Zeppelin' }]);
  });
});

describe('comments and marks from the feed', () => {
  it('applies threads, comments and marks, keeps a mark that arrives first, and removes them with deletes and purges', async () => {
    const { db, hub, replica, sync } = await setup();
    hub.put('mark', 'item:a', mark('a'));
    hub.put('item', 'a', hubItem('a', { pins: { title: true }, resurface: { never: true } }));
    hub.put('comment-thread', 't1', thread('t1', 'a'));
    hub.put('comment', 'c1', comment('c1', 't1', 'a'));
    await sync();
    expect(await replica.getItem('a')).toMatchObject({ pins: { title: true }, resurface: { never: true } });
    expect(await replica.listCommentThreads('a')).toMatchObject([{ id: 't1', pending: false, comments: [{ id: 'c1', author: { kind: 'guest', name: 'Gale' } }] }]);
    expect(await replica.listMarks('item', ['a'])).toMatchObject([{ id: 'a', suggestionCount: 2 }]);

    hub.remove('mark', 'item:a');
    hub.remove('item', 'a');
    await sync();
    expect(await replica.listMarks('item')).toEqual([]);
    expect(await db.first('SELECT (SELECT COUNT(*) FROM comments) + (SELECT COUNT(*) FROM comment_threads) AS n')).toEqual({ n: 0 });
  });

  it('stores no comment of an item it does not hold, a vault item among them', async () => {
    const { db, hub, sync } = await setup();
    hub.put('item', 'v', hubItem('v', { type: 'credential' as SaveSphereItem['type'] }));
    hub.put('comment-thread', 't1', thread('t1', 'v'));
    hub.put('comment', 'c1', comment('c1', 't1', 'v'));
    await sync();
    expect(await db.first('SELECT (SELECT COUNT(*) FROM items) + (SELECT COUNT(*) FROM comments) + (SELECT COUNT(*) FROM comment_threads) AS n')).toEqual({ n: 0 });
  });
});

describe('offline owner operations', () => {
  it('writes comments optimistically, sends them, and clears the pending state', async () => {
    const { hub, replica, edits, sync } = await setup();
    hub.put('item', 'a', hubItem('a'));
    await sync();
    const made = await edits.createCommentThread({ itemId: 'a', anchor: { kind: 'item' }, body: 'First' });
    await edits.replyToThread({ itemId: 'a', threadId: made.threadId, body: 'Second' });
    await edits.setThreadResolved({ itemId: 'a', threadId: made.threadId, resolved: true });
    expect(await replica.listCommentThreads('a')).toMatchObject([{ pending: true, resolved: { by: { kind: 'owner' } }, comments: [{ body: 'First', pending: true }, { body: 'Second', pending: true }] }]);
    await sync();
    expect(await replica.listCommentThreads('a')).toMatchObject([{ pending: false, comments: [{ pending: false }, { pending: false }] }]);
    expect((await replica.outbox()).ops).toMatchObject({ pending: 0, inflight: 0, rejected: 0 });
  });

  it('puts the confirmed state back when the Hub refuses', async () => {
    const { db, hub, replica, edits, sync } = await setup();
    hub.put('item', 'a', hubItem('a', { pins: { title: true, tags: true }, needsReview: true }));
    hub.put('item', 'b', hubItem('b'));
    hub.put('comment-thread', 't1', thread('t1', 'a'));
    hub.put('comment', 'c1', comment('c1', 't1', 'a', { author: { kind: 'owner', name: 'Ada' }, mine: true, body: 'Mine' }));
    hub.put('link', 'l1', link('l1', 'a', 'b', { label: 'old' }));
    hub.put('collection', 'k1', { id: 'k1', kind: 'notebook', name: 'Home', parentId: null, sort: 0, revision: 1, createdAt: T0, updatedAt: T0, trashedAt: null });
    await sync();

    await edits.editComment({ itemId: 'a', commentId: 'c1', body: 'Changed' });
    await edits.createCommentThread({ itemId: 'a', anchor: { kind: 'item' }, body: 'New' });
    await edits.setResurface('a', 'never');
    await edits.unsetPins('a', ['title']);
    await edits.resolveReview('a');
    await edits.updateLink('l1', 'new');
    await edits.createLink({ fromItemId: 'a', toItemId: 'b', kind: 'source' });
    await edits.renameCollection('k1', 'House');
    const notebook = await edits.createCollection({ name: 'Work' });
    expect(await replica.getItem('a')).toMatchObject({ pins: { tags: true }, resurface: { never: true }, needsReview: false });
    for (const op of await replica.listOps()) hub.forced.set(op.opId, rejected(op.opId));

    await sync();
    expect(await replica.getItem('a')).toMatchObject({ pins: { title: true, tags: true }, needsReview: true, syncState: 'synced' });
    expect((await replica.getItem('a'))?.resurface).toBeUndefined();
    expect(await replica.listCommentThreads('a')).toMatchObject([{ id: 't1', comments: [{ body: 'Mine', pending: false }] }]);
    expect(await db.all('SELECT link_id, label, sync_state FROM links ORDER BY link_id')).toEqual([{ link_id: 'l1', label: 'old', sync_state: 'synced' }]);
    expect(await db.all('SELECT collection_id, name, sync_state FROM collections')).toEqual([{ collection_id: 'k1', name: 'Home', sync_state: 'synced' }]);
    expect(await db.first('SELECT COUNT(*) AS n FROM collections WHERE collection_id = ?', notebook.id)).toEqual({ n: 0 });
  });

  it('keeps unsent changes through a feed page, and a removed link stays gone', async () => {
    const { db, hub, replica, edits, sync } = await setup();
    hub.put('item', 'a', hubItem('a'));
    hub.put('item', 'b', hubItem('b'));
    hub.put('link', 'l1', link('l1', 'a', 'b'));
    await sync();
    await edits.removeLink('l1');
    await edits.setResurface('a', 'dismiss');
    hub.down = true;
    hub.put('item', 'a', hubItem('a', { title: 'Renamed on the Hub', revision: 2 }));
    hub.put('link', 'l1', link('l1', 'a', 'b', { label: 'from the Hub' }));
    await sync();
    await db.run('UPDATE replica_state SET feed_seq = 0');
    await sync();
    expect(await db.first('SELECT COUNT(*) AS n FROM links')).toEqual({ n: 0 });
    expect(await replica.getItem('a')).toMatchObject({ title: 'Renamed on the Hub', resurface: { dismissedAt: T0 } });

    hub.down = false;
    await sync();
    expect((await replica.outbox()).ops).toMatchObject({ pending: 0, inflight: 0 });
    expect(await db.first('SELECT COUNT(*) AS n FROM removed_links')).toEqual({ n: 0 });
  });

  it('creates a canvas offline with an empty document and pushes its updates before a comment anchored on it', async () => {
    const { db, hub, replica, edits, sync } = await setup();
    await sync();
    const canvas = await replica.createItem({ type: 'canvas', title: 'Board' });
    expect(await db.first('SELECT doc_id, kind FROM docs WHERE item_id = ?', canvas.id)).toEqual({ doc_id: `canvas:${canvas.id}`, kind: 'canvas' });
    expect((await replica.listItems()).map((i) => i.id)).toEqual([canvas.id]);
    await replica.appendLocalUpdate({ itemId: canvas.id, docId: `canvas:${canvas.id}` }, Uint8Array.from([1, 2]));
    await edits.createCommentThread({ itemId: canvas.id, anchor: { kind: 'canvas', point: { x: 1, y: 2 } }, body: 'Here' });
    hub.calls.length = 0;
    expect(await sync()).toMatchObject({ outcome: 'ok', moreToDo: false, ops: { sent: 2, rejected: 0 } });
    expect(hub.calls).toEqual(['pushOps', 'pushDocUpdates', 'pushOps']);
  });

  it('finds a block by the title it links to, and follows a rename', async () => {
    const { db, hub, replica, sync } = await setup();
    hub.put('item', 'a', hubItem('a', { title: 'Source' }));
    hub.put('item', 'b', hubItem('b', { title: 'Zeppelin' }));
    await sync();
    const found = async (q: string) => (await replica.search(q)).results.map((r) => r.item.id);
    await db.run("INSERT INTO passages(item_id, block_id, kind, text) VALUES('a', 'b1', 'paragraph', 'see the')");
    await db.run("INSERT INTO links(link_id, kind, source, from_item_id, from_block_id, to_item_id, created_at) VALUES('l', 'wikilink', 'wikilink', 'a', 'b1', 'b', 't')");
    expect(await found('zeppelin')).toEqual(expect.arrayContaining(['a', 'b']));
    expect((await replica.search('zeppelin')).results.find((r) => r.item.id === 'a')?.snippet).toMatchObject({ blockId: 'b1', kind: 'paragraph', text: expect.stringContaining('Zeppelin') });
    await db.run("UPDATE items SET title = 'Dirigible' WHERE item_id = 'b'");
    expect(await found('zeppelin')).toEqual([]);
    expect(await found('see dirigible')).toEqual(['a']);
    await replica.reset({ discardPending: true });
    expect(await found('dirigible')).toEqual([]);
  });

  it('stops as outdated when the Hub refuses the feed version, keeping the unsent work', async () => {
    const { hub, replica, sync } = await setup();
    await replica.createItem({ type: 'note', title: 'Kept' });
    hub.outdated = true;
    expect(await sync()).toMatchObject({ outcome: 'blocked', error: { kind: 'outdated', reason: 'replica-outdated' } });
    expect((await replica.outbox()).ops).toMatchObject({ pending: 1 });
  });
});
