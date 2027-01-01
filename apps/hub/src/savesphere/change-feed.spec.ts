import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hubPaths } from '../config/data-dir.js';
import { openHubDb } from '../db/open-hub-db.js';
import { audit, listAudit } from '../security/audit.js';
import { drainAuditOutbox } from '../savesphere-db/audit-outbox.js';
import { openSaveSphereDb } from '../savesphere-db/open.js';
import { compactFeed, feedFloor } from './change-feed.js';
import { SaveSphereError, appendFeed, createNotesServices, readFeed } from './index.js';
import type { MetadataOpEnvelope } from './index.js';
import { DEVICE_A, OWNER, openNotesFixture } from './notes-fixture.js';

let fx: ReturnType<typeof openNotesFixture>;
afterEach(() => fx?.close());

const envelope = (opId: string, op: MetadataOpEnvelope['op'], at = '2026-10-31T00:00:00.000Z'): MetadataOpEnvelope => ({ opId, at, op });

describe('change feed', () => {
  it('orders every metadata change by seq, in one place, with its entity kind and revision', () => {
    fx = openNotesFixture();
    const nb = fx.collections.create({ name: 'Nb' }, OWNER);
    const item = fx.items.create({ type: 'note', title: 'T', tags: ['x'], collectionIds: [nb.id] }, DEVICE_A);
    fx.items.trash(item.id, OWNER);
    const page = readFeed(fx.db, 0);
    expect(page.hasMore).toBe(false);
    expect(page.entries.map((e) => e.seq)).toEqual([...page.entries.map((e) => e.seq)].sort((a, b) => a - b));
    expect(page.entries.map((e) => [e.entityKind, e.op, e.revision])).toEqual([
      ['collection', 'upsert', 1],
      ['tag', 'upsert', 0],
      ['item-tag', 'upsert', 1],
      ['member', 'upsert', 1],
      ['item', 'upsert', 1],
      ['item', 'upsert', 2],
    ]);
    expect(page.entries[4]).toMatchObject({ entityId: item.id, deviceId: 'device-a' });
    expect(page.entries[5]).toMatchObject({ deviceId: null });
    expect(page.nextSeq).toBe(page.entries[5]!.seq);
  });

  it('pages after a cursor, reports more, and answers an empty page with the same cursor', () => {
    fx = openNotesFixture();
    for (let i = 0; i < 5; i += 1) fx.items.create({ type: 'note' }, OWNER);
    const first = readFeed(fx.db, 0, 2);
    expect(first).toMatchObject({ hasMore: true });
    expect(first.entries).toHaveLength(2);
    const second = readFeed(fx.db, first.nextSeq, 2);
    expect(second.entries[0]!.seq).toBe(first.nextSeq + 1);
    const rest = readFeed(fx.db, second.nextSeq, 10);
    expect(rest).toMatchObject({ hasMore: false, entries: [{ seq: 5 }] });
    expect(readFeed(fx.db, rest.nextSeq)).toEqual({ entries: [], nextSeq: rest.nextSeq, hasMore: false });
  });

  it('never writes a failed change: the feed, the audit row and the content roll back together', () => {
    fx = openNotesFixture();
    expect(() => fx.items.create({ type: 'note', tags: ['ok', 'bad,tag'] }, OWNER)).toThrow(SaveSphereError);
    expect(fx.db.prepare('SELECT COUNT(*) AS n FROM change_feed').get()).toEqual({ n: 0 });
    expect(fx.db.prepare('SELECT COUNT(*) AS n FROM tags').get()).toEqual({ n: 0 });
    expect(fx.outbox()).toEqual([]);
  });

  it('refuses a feed write outside a transaction', () => {
    fx = openNotesFixture();
    expect(() => appendFeed(fx.db, { kind: 'item', id: 'x', op: 'upsert', revision: 1, at: fx.now(), deviceId: null })).toThrow(/inside the transaction/);
  });
});

describe('idempotent metadata operations', () => {
  it('applies an operation once per (device, op id) and answers a replay with the first feed position', () => {
    fx = openNotesFixture();
    const id = fx.ctx.newId();
    const create = envelope('op-1', { type: 'item.create', id, itemType: 'note', title: 'From the phone', tags: ['a'] });
    const first = fx.ops.apply('device-a', create);
    expect(first).toMatchObject({ replayed: false, value: { type: 'item.create' } });
    const seqAfter = readFeed(fx.db, 0).nextSeq;
    expect(first.appliedSeq).toBe(seqAfter);
    const second = fx.ops.apply('device-a', create);
    expect(second).toEqual({ replayed: true, appliedSeq: seqAfter });
    expect(readFeed(fx.db, 0).nextSeq).toBe(seqAfter);
    expect(fx.items.get(id)).toMatchObject({ title: 'From the phone', createdByDevice: 'device-a', revision: 1 });
    expect(fx.outbox().filter((row) => row.event === 'savesphere.item-created')).toHaveLength(1);
    // The same op id from another device is a different operation.
    expect(() => fx.ops.apply('device-b', create)).toThrow(/already exists/);
  });

  it('records an operation that changed nothing with a null position, and replays it the same', () => {
    fx = openNotesFixture();
    const item = fx.items.create({ type: 'note', title: 'Same' }, OWNER);
    const noop = envelope('op-noop', { type: 'item.update', id: item.id, basedOnRevision: 1, patch: { title: 'Same' } });
    expect(fx.ops.apply('device-a', noop)).toMatchObject({ replayed: false, appliedSeq: null, value: { status: 'unchanged' } });
    expect(fx.ops.apply('device-a', noop)).toEqual({ replayed: true, appliedSeq: null });
  });

  it('leaves no memory of a refused operation, so the replica can send it again', () => {
    fx = openNotesFixture();
    const bad = envelope('op-bad', { type: 'item.update', id: '00000000-0000-7000-8000-000000000000', basedOnRevision: 1, patch: { title: 'x' } });
    expect(() => fx.ops.apply('device-a', bad)).toThrow(SaveSphereError);
    expect(fx.db.prepare('SELECT COUNT(*) AS n FROM applied_ops').get()).toEqual({ n: 0 });
    const id = '00000000-0000-7000-8000-000000000000';
    fx.ops.apply('device-a', envelope('op-make', { type: 'item.create', id, itemType: 'note' }));
    expect(fx.ops.apply('device-a', bad)).toMatchObject({ replayed: false, value: { status: 'applied' } });
    expect(() => fx.ops.apply('', envelope('x', { type: 'item.trash', id }))).toThrow(SaveSphereError);
  });

  it('applies the whole operation vocabulary', () => {
    fx = openNotesFixture();
    const note = fx.ctx.newId();
    const other = fx.ctx.newId();
    const col = fx.ctx.newId();
    const run = (n: number, op: MetadataOpEnvelope['op']) => fx.ops.apply('device-a', envelope(`op-${n}`, op));
    run(1, { type: 'item.create', id: note, itemType: 'note', title: 'N' });
    run(2, { type: 'item.create', id: other, itemType: 'file', title: 'O' });
    run(3, { type: 'collection.create', id: col, name: 'C' });
    run(4, { type: 'member.add', itemId: note, collectionId: col });
    run(5, { type: 'tag.add', itemId: note, name: 'Hot' });
    run(6, { type: 'link.create', fromItemId: note, toItemId: other, kind: 'related' });
    run(7, { type: 'collection.rename', id: col, name: 'C2' });
    run(8, { type: 'item.update', id: note, basedOnRevision: 3, patch: { pinned: true } });
    expect(fx.items.get(note)).toMatchObject({ pinned: true, tags: ['hot'], collectionIds: [col], revision: 4 });
    run(9, { type: 'tag.remove', itemId: note, name: 'hot' });
    run(10, { type: 'member.remove', itemId: note, collectionId: col });
    run(11, { type: 'item.trash', id: note });
    run(12, { type: 'item.restore', id: note });
    run(13, { type: 'collection.trash', id: col });
    run(14, { type: 'collection.restore', id: col });
    run(15, { type: 'collection.move', id: col, parentId: null });
    const link = fx.links.listFrom(note)[0]!;
    run(16, { type: 'link.remove', id: link.id });
    expect(fx.items.get(note)).toMatchObject({ tags: [], collectionIds: [], trashedAt: null });
    expect(fx.links.listFrom(note)).toEqual([]);
  });
});

describe('audit hand-over', () => {
  it('drains into the Hub audit log with ids and counts only, never a title, name, tag or content', () => {
    const paths = hubPaths(mkdtempSync(path.join(os.tmpdir(), 'ss-notes-audit-')));
    const hub = openHubDb({ dbFile: paths.dbFile, preMigrationDir: paths.preMigrationDir });
    const store = openSaveSphereDb(paths);
    if (hub.status !== 'ready' || store.status !== 'ready') throw new Error('expected ready');
    try {
      const sdb = store.store.db;
      const services = createNotesServices({ db: sdb, drainAudit: () => drainAuditOutbox(sdb, hub.hub.db, (input) => audit(hub.hub.db, input)) });
      const nb = services.collections.create({ name: 'Confidential notebook' }, OWNER);
      const item = services.items.create({ type: 'note', title: 'Confidential title', tags: ['confidential-tag'], collectionIds: [nb.id] }, OWNER);
      services.items.update(item.id, { basedOnRevision: 1, patch: { title: 'Confidential rename' } }, OWNER);
      services.items.trash(item.id, OWNER);
      services.items.restore(item.id, OWNER);
      services.collections.rename(nb.id, 'Confidential again', OWNER);
      services.collections.trash(nb.id, OWNER);

      const rows = listAudit(hub.hub.db).filter((row) => row.event.startsWith('savesphere.'));
      expect(rows.map((row) => row.event).sort()).toEqual([
        'savesphere.collection-created', 'savesphere.collection-trashed', 'savesphere.collection-updated',
        'savesphere.item-created', 'savesphere.item-restored', 'savesphere.item-trashed', 'savesphere.item-updated',
      ]);
      expect(JSON.stringify(rows)).not.toMatch(/confidential/i);
      expect(sdb.prepare('SELECT COUNT(*) AS n FROM audit_outbox WHERE drained_at IS NULL').get()).toEqual({ n: 0 });
    } finally {
      store.store.close();
      hub.hub.close();
    }
  });
});

describe('feed compaction', () => {
  it('never removes the delete row of an item: a Markdown mirror deletes its copies on that proof alone (Milestone 1116)', () => {
    fx = openNotesFixture();
    const collection = fx.collections.create({ name: 'Nb' }, OWNER);
    const at = Date.parse('2026-10-31T00:00:00.000Z');
    fx.db.exec('BEGIN');
    appendFeed(fx.db, { kind: 'item', id: 'item-removed-1', op: 'delete', revision: 2, at, deviceId: null });
    appendFeed(fx.db, { kind: 'tag', id: 'tag-removed-1', op: 'delete', revision: 0, at, deviceId: null });
    fx.db.exec('COMMIT');
    const head = readFeed(fx.db, 0).nextSeq;
    const result = compactFeed(fx.db, '2099-01-01T00:00:00.000Z');
    expect(result.floor).toBe(head);
    expect(feedFloor(fx.db)).toBe(head);
    expect(readFeed(fx.db, 0).entries.map((e) => `${e.entityKind}:${e.entityId}:${e.op}`)).toEqual([`collection:${collection.id}:upsert`, 'item:item-removed-1:delete']);
  });
});
