import { afterEach, describe, expect, it } from 'vitest';
import { HubApiError } from '@dude-devtools/api-client';
import type { SaveSphereLink, SaveSphereReplicaComment, SaveSphereReplicaCommentThread, SaveSphereReplicaMark, SaveSphereReplicaOpResult } from '@dude-devtools/contracts/hub';
import { FakeHub, T0, bytesOf, hubItem, makeReplica } from './replica-fixtures.js';
import { createReplicaSyncDriver } from './replica-sync.js';

const closers: Array<() => void> = [];
afterEach(() => { while (closers.length > 0) closers.pop()?.(); });

function setup() {
  const made = makeReplica();
  closers.push(made.close);
  const hub = new FakeHub();
  made.replica.markEnabled();
  made.replica.markConfirmed();
  const driver = createReplicaSyncDriver({ replica: made.replica, hub, now: () => new Date(T0) });
  return { replica: made.replica, edits: made.replica.ownerEdits, hub, driver };
}

const thread = (id: string, itemId: string, over: Partial<SaveSphereReplicaCommentThread> = {}): SaveSphereReplicaCommentThread => ({
  id, itemId, anchor: { kind: 'item' }, quote: '', orphaned: false, resolved: null, revision: 1, createdAt: T0, updatedAt: T0, ...over,
});
const comment = (id: string, threadId: string, itemId: string, over: Partial<SaveSphereReplicaComment> = {}): SaveSphereReplicaComment => ({
  id, threadId, itemId, author: { kind: 'guest', name: 'Gale' }, mine: false, body: 'Hello', revision: 1, createdAt: T0, editedAt: null, ...over,
});
const mark = (kind: SaveSphereReplicaMark['kind'], id: string): SaveSphereReplicaMark => ({
  kind, id, people: true, link: false, via: ['item'], tasksOnly: false, guestCreated: false, guestWritten: true, guestName: 'Gale', lastGuestEditAt: T0, suggestionCount: 2,
});
const link = (id: string, from: string, to: string, over: Partial<SaveSphereLink> = {}): SaveSphereLink => ({
  id, kind: 'related', source: 'manual', fromItemId: from, fromBlockId: null, toItemId: to, toBlockId: null, targetText: null, label: null, createdAt: T0, ...over,
});
const rejected = (opId: string, reason = 'invalid'): SaveSphereReplicaOpResult => ({ opId, status: 'rejected', reason, message: 'Refused.' } as SaveSphereReplicaOpResult);

describe('comments and marks from the feed', () => {
  it('applies threads, comments and marks, keeps a mark that arrives first, and removes them with deletes and purges', async () => {
    const { driver, hub, replica } = setup();
    hub.setMark('item:a', mark('item', 'a'));
    hub.addItem(hubItem('a', { pins: { title: true }, resurface: { never: true } }));
    hub.addThread(thread('t1', 'a'), [comment('c1', 't1', 'a'), comment('c2', 't1', 'a', { body: 'Second' })]);
    await driver.syncOnce();
    expect(replica.getItem('a')).toMatchObject({ pins: { title: true }, resurface: { never: true } });
    expect(replica.listCommentThreads('a')).toMatchObject([{ id: 't1', pending: false, comments: [{ id: 'c1', author: { kind: 'guest', name: 'Gale' } }, { id: 'c2', body: 'Second' }] }]);
    expect(replica.listMarks('item', ['a'])).toMatchObject([{ id: 'a', suggestionCount: 2, guestName: 'Gale' }]);

    hub.setMark('item:a', null);
    hub.purgeItem('a');
    await driver.syncOnce();
    expect(replica.listMarks('item')).toEqual([]);
    expect(replica.db.prepare('SELECT (SELECT COUNT(*) FROM comments) + (SELECT COUNT(*) FROM comment_threads) AS n').get()).toEqual({ n: 0 });
  });
});

describe('offline owner operations', () => {
  it('writes comments optimistically, sends them, and clears the pending state', async () => {
    const { driver, hub, replica, edits } = setup();
    hub.addItem(hubItem('a'));
    await driver.syncOnce();
    const made = edits.createCommentThread({ itemId: 'a', anchor: { kind: 'item' }, body: 'First' });
    edits.replyToThread({ itemId: 'a', threadId: made.threadId, body: 'Second' });
    edits.setThreadResolved({ itemId: 'a', threadId: made.threadId, resolved: true });
    expect(replica.listCommentThreads('a')).toMatchObject([{ pending: true, resolved: { by: { kind: 'owner' } }, comments: [{ body: 'First', pending: true }, { body: 'Second', pending: true }] }]);

    await driver.syncOnce();
    expect(replica.listCommentThreads('a')).toMatchObject([{ pending: false, comments: [{ pending: false }, { pending: false }] }]);
    expect(replica.outbox().ops).toMatchObject({ pending: 0, inflight: 0, rejected: 0 });
  });

  it('puts the confirmed state back when the Hub refuses', async () => {
    const { driver, hub, replica, edits } = setup();
    hub.addItem(hubItem('a', { pins: { title: true, tags: true }, needsReview: true }));
    hub.addItem(hubItem('b'));
    hub.addThread(thread('t1', 'a'), [comment('c1', 't1', 'a', { author: { kind: 'owner', name: 'Ada' }, mine: true, body: 'Mine' })]);
    hub.addLink(link('l1', 'a', 'b', { label: 'old' }));
    hub.addCollection({ id: 'k1', kind: 'notebook', name: 'Home', parentId: null, sort: 0, revision: 1, createdAt: T0, updatedAt: T0, trashedAt: null });
    await driver.syncOnce();

    edits.editComment({ itemId: 'a', commentId: 'c1', body: 'Changed' });
    edits.createCommentThread({ itemId: 'a', anchor: { kind: 'item' }, body: 'New' });
    edits.setResurface('a', 'never');
    edits.unsetPins('a', ['title']);
    edits.resolveReview('a');
    edits.updateLink('l1', 'new');
    edits.createLink({ fromItemId: 'a', toItemId: 'b', kind: 'source' });
    edits.renameCollection('k1', 'House');
    const notebook = edits.createCollection({ name: 'Work' });
    expect(replica.getItem('a')).toMatchObject({ pins: { tags: true }, resurface: { never: true }, needsReview: false });
    for (const op of replica.listOps()) hub.forced.set(op.opId, rejected(op.opId));

    await driver.syncOnce();
    expect(replica.getItem('a')).toMatchObject({ pins: { title: true, tags: true }, needsReview: true });
    expect(replica.getItem('a')?.resurface).toBeUndefined();
    expect(replica.listCommentThreads('a')).toMatchObject([{ id: 't1', comments: [{ body: 'Mine', pending: false }] }]);
    expect(replica.db.prepare('SELECT link_id, label, sync_state FROM links ORDER BY link_id').all()).toEqual([{ link_id: 'l1', label: 'old', sync_state: 'synced' }]);
    expect(replica.db.prepare('SELECT collection_id, name, sync_state FROM collections').all()).toEqual([{ collection_id: 'k1', name: 'Home', sync_state: 'synced' }]);
    expect(replica.db.prepare('SELECT COUNT(*) AS n FROM collections WHERE collection_id = ?').get(notebook.id)).toEqual({ n: 0 });
  });

  it('keeps unsent changes through a feed page, and a removed link stays gone', async () => {
    const { driver, hub, replica, edits } = setup();
    hub.addItem(hubItem('a'));
    hub.addItem(hubItem('b'));
    hub.addLink(link('l1', 'a', 'b'));
    await driver.syncOnce();
    edits.removeLink('l1');
    edits.setResurface('a', 'dismiss');
    hub.failNext('pushOps', new HubApiError(503, 'unavailable', 'Down.', 'unavailable'));
    await driver.syncOnce();
    hub.updateItem('a', { title: 'Renamed on the Hub' });
    hub.addLink(link('l1', 'a', 'b', { label: 'from the Hub' }));
    hub.failNext('pushOps', new HubApiError(503, 'unavailable', 'Down.', 'unavailable'));
    await driver.syncOnce();
    replica.db.prepare('UPDATE replica_state SET feed_seq = 0').run();
    hub.failNext('pushOps', new HubApiError(503, 'unavailable', 'Down.', 'unavailable'));
    await driver.syncOnce();
    expect(replica.db.prepare('SELECT COUNT(*) AS n FROM links').get()).toEqual({ n: 0 });
    expect(replica.getItem('a')?.resurface).toEqual({ dismissedAt: T0 });

    await driver.syncOnce();
    expect(replica.outbox().ops).toMatchObject({ pending: 0, inflight: 0 });
    expect(replica.db.prepare('SELECT COUNT(*) AS n FROM removed_links').get()).toEqual({ n: 0 });
  });

  it('creates a canvas offline with an empty document and pushes its updates before a comment anchored on it', async () => {
    const { driver, hub, replica, edits } = setup();
    await driver.syncOnce();
    const canvas = replica.createItem({ type: 'canvas', title: 'Board' });
    expect(replica.db.prepare('SELECT doc_id, kind FROM docs WHERE item_id = ?').get(canvas.id)).toEqual({ doc_id: `canvas:${canvas.id}`, kind: 'canvas' });
    replica.appendLocalUpdate(`canvas:${canvas.id}`, bytesOf(1, 2));
    edits.createCommentThread({ itemId: canvas.id, anchor: { kind: 'canvas', point: { x: 1, y: 2 } }, body: 'Here' });
    hub.calls.length = 0;

    const status = await driver.syncOnce();
    expect(status).toMatchObject({ outcome: 'ok', moreToDo: false, ops: { sent: 2, rejected: 0 } });
    const order = hub.calls.filter((c) => c === 'pushOps' || c === 'pushDocUpdates');
    expect(order).toEqual(['pushOps', 'pushDocUpdates', 'pushOps']);
    expect(replica.outbox().ops).toMatchObject({ pending: 0, inflight: 0 });
  });

  it('finds a block by the title it links to, and follows a rename', async () => {
    const { driver, hub, replica } = setup();
    hub.addItem(hubItem('a', { title: 'Source' }));
    hub.addItem(hubItem('b', { title: 'Zeppelin' }));
    await driver.syncOnce();
    const found = (q: string) => replica.search(q).results.map((r) => r.item.id);
    replica.db.prepare("INSERT INTO passages(item_id, block_id, kind, text) VALUES('a', 'b1', 'paragraph', 'see the')").run();
    replica.db.prepare("INSERT INTO links(link_id, kind, source, from_item_id, from_block_id, to_item_id, created_at) VALUES('l', 'wikilink', 'wikilink', 'a', 'b1', 'b', 't')").run();
    expect(found('zeppelin')).toEqual(expect.arrayContaining(['a', 'b']));
    expect(replica.search('zeppelin').results.find((r) => r.item.id === 'a')?.snippet).toMatchObject({ blockId: 'b1', kind: 'paragraph', text: expect.stringContaining('Zeppelin') });
    replica.db.prepare("UPDATE items SET title = 'Dirigible' WHERE item_id = 'b'").run();
    expect(found('zeppelin')).toEqual([]);
    expect(found('see dirigible')).toEqual(['a']);
  });

  it('stops as outdated when the Hub refuses the feed version, keeping the unsent work', async () => {
    const { driver, hub, replica } = setup();
    replica.createItem({ type: 'note', title: 'Kept' });
    hub.failNext('readFeed', new HubApiError(409, 'conflict', 'Update DUDE on this device to keep SaveSphere in sync.', 'replica-outdated'));
    expect(await driver.syncOnce()).toMatchObject({ outcome: 'blocked', error: { kind: 'outdated', reason: 'replica-outdated' } });
    expect(replica.outbox().ops).toMatchObject({ pending: 1 });
  });
});
