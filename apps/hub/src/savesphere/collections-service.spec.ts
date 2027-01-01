import { afterEach, describe, expect, it } from 'vitest';
import { COLLECTION_DEPTH_MAX } from '@dude-devtools/savesphere';
import { SaveSphereError } from './index.js';
import { DEVICE_A, OWNER, openNotesFixture } from './notes-fixture.js';

let fx: ReturnType<typeof openNotesFixture>;
afterEach(() => fx?.close());

const fail = (fn: () => unknown): SaveSphereError => {
  try { fn(); } catch (error) { if (error instanceof SaveSphereError) return error; throw error; }
  throw new Error('expected a SaveSphereError');
};

describe('collections service: the tree', () => {
  it('derives the kind from the parent, orders siblings and nests the tree', () => {
    fx = openNotesFixture();
    const nb = fx.collections.create({ name: ' Work ' }, OWNER);
    const a = fx.collections.create({ name: 'A', parentId: nb.id }, OWNER);
    const b = fx.collections.create({ name: 'B', parentId: nb.id }, OWNER);
    const c = fx.collections.create({ name: 'C', parentId: a.id }, OWNER);
    expect(nb).toMatchObject({ kind: 'notebook', name: 'Work', parentId: null, revision: 1 });
    expect(a.kind).toBe('collection');
    const tree = fx.collections.tree();
    expect(tree).toHaveLength(1);
    expect(tree[0]!.children.map((child) => child.id)).toEqual([a.id, b.id]);
    expect(tree[0]!.children[0]!.children.map((child) => child.id)).toEqual([c.id]);
    expect(fail(() => fx.collections.create({ name: '  ' }, OWNER)).code).toBe('invalid');
    expect(fail(() => fx.collections.create({ name: 'x', parentId: 'missing' }, OWNER)).code).toBe('not-found');
  });

  it('renames, moves and reorders; a no-op writes nothing', () => {
    fx = openNotesFixture();
    const nb = fx.collections.create({ name: 'Nb' }, OWNER);
    const a = fx.collections.create({ name: 'A', parentId: nb.id }, OWNER);
    const b = fx.collections.create({ name: 'B', parentId: nb.id }, OWNER);
    const other = fx.collections.create({ name: 'Other' }, OWNER);
    expect(fx.collections.rename(a.id, 'A2', OWNER)).toMatchObject({ name: 'A2', revision: 2 });
    expect(fx.collections.rename(a.id, 'A2', OWNER).revision).toBe(2);
    expect(fx.collections.move(b.id, other.id, OWNER)).toMatchObject({ parentId: other.id, revision: 2 });
    expect(fx.collections.move(b.id, other.id, OWNER).revision).toBe(2);
    expect(fx.collections.move(b.id, null, OWNER)).toMatchObject({ parentId: null, kind: 'notebook' });
    const c = fx.collections.create({ name: 'C', parentId: nb.id }, OWNER);
    expect(fx.collections.reorder(nb.id, [c.id], OWNER).map((x) => x.id)).toEqual([c.id, a.id]);
    expect(fx.collections.list().filter((x) => x.parentId === nb.id).map((x) => x.id)).toEqual([c.id, a.id]);
    expect(fail(() => fx.collections.reorder(nb.id, [other.id], OWNER)).code).toBe('invalid');
  });

  it('refuses a cycle and a subtree that would nest too deep', () => {
    fx = openNotesFixture();
    const a = fx.collections.create({ name: 'A' }, OWNER);
    const b = fx.collections.create({ name: 'B', parentId: a.id }, OWNER);
    const c = fx.collections.create({ name: 'C', parentId: b.id }, OWNER);
    expect(fail(() => fx.collections.move(a.id, a.id, OWNER)).code).toBe('cycle');
    expect(fail(() => fx.collections.move(a.id, c.id, OWNER)).code).toBe('cycle');
    expect(fail(() => fx.collections.move(b.id, c.id, OWNER)).code).toBe('cycle');
    expect(fx.collections.get(a.id)!.parentId).toBeNull();

    let parent = c.id;
    for (let depth = 4; depth <= COLLECTION_DEPTH_MAX; depth += 1) parent = fx.collections.create({ name: `d${depth}`, parentId: parent }, OWNER).id;
    expect(fail(() => fx.collections.create({ name: 'too deep', parentId: parent }, OWNER)).code).toBe('depth-exceeded');
    const loose = fx.collections.create({ name: 'Loose' }, OWNER);
    const looseChild = fx.collections.create({ name: 'Loose child', parentId: loose.id }, OWNER);
    expect(fail(() => fx.collections.move(loose.id, parent, OWNER)).code).toBe('depth-exceeded');
    expect(fx.collections.get(looseChild.id)!.parentId).toBe(loose.id);
  });

  it('trashes a subtree under one stamp and restores exactly what went with it', () => {
    fx = openNotesFixture();
    const nb = fx.collections.create({ name: 'Nb' }, OWNER);
    const a = fx.collections.create({ name: 'A', parentId: nb.id }, OWNER);
    const a1 = fx.collections.create({ name: 'A1', parentId: a.id }, OWNER);
    const early = fx.collections.create({ name: 'Early', parentId: nb.id }, OWNER);
    const item = fx.items.create({ type: 'note', collectionIds: [a.id] }, OWNER);
    fx.advance();
    fx.collections.trash(early.id, OWNER);
    fx.advance();
    expect(fx.collections.trash(nb.id, OWNER).trashedAt).not.toBeNull();
    expect(fx.collections.list()).toEqual([]);
    expect(fx.collections.get(a1.id)!.trashedAt).not.toBeNull();
    expect(fx.items.get(item.id)).toMatchObject({ trashedAt: null, collectionIds: [a.id] });
    expect(fx.collections.trash(nb.id, OWNER).revision).toBe(fx.collections.get(nb.id)!.revision);

    fx.collections.restore(nb.id, OWNER);
    expect(fx.collections.list().map((x) => x.id).sort()).toEqual([nb.id, a.id, a1.id].sort());
    expect(fx.collections.get(early.id)!.trashedAt).not.toBeNull();
    const events = fx.outbox().map((row) => row.event);
    expect(events).toContain('savesphere.collection-trashed');
    expect(events).toContain('savesphere.collection-restored');
  });

  it('restores a collection whose parent is still trashed to the root', () => {
    fx = openNotesFixture();
    const nb = fx.collections.create({ name: 'Nb' }, OWNER);
    const a = fx.collections.create({ name: 'A', parentId: nb.id }, OWNER);
    fx.collections.trash(a.id, OWNER);
    fx.advance();
    fx.collections.trash(nb.id, OWNER);
    const restored = fx.collections.restore(a.id, OWNER);
    expect(restored).toMatchObject({ trashedAt: null, parentId: null, kind: 'notebook' });
    expect(fail(() => fx.collections.create({ name: 'x', parentId: nb.id }, OWNER)).code).toBe('invalid');
  });

  it('keeps names out of the audit rows', () => {
    fx = openNotesFixture();
    const nb = fx.collections.create({ name: 'Private notebook name' }, OWNER);
    fx.collections.rename(nb.id, 'Another private name', OWNER);
    fx.collections.trash(nb.id, OWNER);
    const rows = fx.outbox();
    expect(rows.map((row) => row.event)).toEqual(['savesphere.collection-created', 'savesphere.collection-updated', 'savesphere.collection-trashed']);
    expect(JSON.stringify(rows)).not.toMatch(/private/i);
    expect(JSON.parse(rows[2]!.payload_json)).toEqual({ collectionId: nb.id, revision: 3, descendants: 0 });
  });
});

describe('collections service: membership', () => {
  it('adds and removes by reference, add-wins and idempotent, moving the item revision', () => {
    fx = openNotesFixture();
    const one = fx.collections.create({ name: 'One' }, OWNER);
    const two = fx.collections.create({ name: 'Two' }, OWNER);
    const item = fx.items.create({ type: 'note' }, OWNER);
    expect(fx.collections.addItem(one.id, item.id, DEVICE_A)).toEqual({ added: true });
    expect(fx.collections.addItem(one.id, item.id, DEVICE_A)).toEqual({ added: false });
    expect(fx.collections.addItem(two.id, item.id, DEVICE_A)).toEqual({ added: true });
    expect(fx.items.get(item.id)).toMatchObject({ collectionIds: [one.id, two.id].sort(), revision: 3 });
    expect(fx.collections.removeItem(one.id, item.id, DEVICE_A)).toEqual({ removed: true });
    expect(fx.collections.removeItem(one.id, item.id, DEVICE_A)).toEqual({ removed: false });
    expect(fx.collections.listItems(two.id).items.map((i) => i.id)).toEqual([item.id]);
    expect(fx.collections.listItems(one.id).items).toEqual([]);
    expect(fail(() => fx.collections.addItem('missing', item.id, OWNER)).code).toBe('not-found');
    fx.collections.trash(two.id, OWNER);
    expect(fail(() => fx.collections.addItem(two.id, item.id, OWNER)).code).toBe('invalid');
  });

  it('writes member feed rows and a tombstone for a removal, and re-adding clears it', () => {
    fx = openNotesFixture();
    const nb = fx.collections.create({ name: 'Nb' }, OWNER);
    const item = fx.items.create({ type: 'note' }, OWNER);
    const key = `${item.id}:${nb.id}`;
    fx.collections.addItem(nb.id, item.id, OWNER);
    fx.collections.removeItem(nb.id, item.id, OWNER);
    expect(fx.db.prepare("SELECT revision FROM tombstones WHERE entity_kind = 'member' AND entity_id = ?").get(key)).toEqual({ revision: 3 });
    fx.collections.addItem(nb.id, item.id, OWNER);
    expect(fx.db.prepare("SELECT COUNT(*) AS n FROM tombstones WHERE entity_kind = 'member'").get()).toEqual({ n: 0 });
    expect((fx.db.prepare("SELECT op FROM change_feed WHERE entity_kind = 'member' ORDER BY seq").all() as { op: string }[]).map((r) => r.op)).toEqual(['upsert', 'delete', 'upsert']);
  });
});

describe('collections service: item counts and the title filter', () => {
  it('counts what each list shows (subtree, distinct, no archived or trashed) and filters titles literally', () => {
    fx = openNotesFixture();
    const nb = fx.collections.create({ name: 'Nb' }, OWNER);
    const child = fx.collections.create({ name: 'C', parentId: nb.id }, OWNER);
    fx.items.create({ type: 'note', title: '100% sure', collectionIds: [nb.id, child.id] }, OWNER);
    fx.advance();
    fx.items.create({ type: 'note', title: '100 sure', collectionIds: [child.id] }, OWNER);
    const gone = fx.items.create({ type: 'note', title: 'gone', collectionIds: [nb.id] }, OWNER);
    fx.items.trash(gone.id, OWNER);
    const old = fx.items.create({ type: 'note', title: 'old', collectionIds: [nb.id] }, OWNER);
    fx.items.setArchived(old.id, true, OWNER);
    expect(fx.collections.list({ counts: true }).map((c) => c.itemCount)).toEqual([2, 2]);
    expect(fx.collections.tree()[0]!.itemCount).toBeUndefined();

    expect(fx.items.list({ title: '100%' }).items.map((i) => i.title)).toEqual(['100% sure']);
    const first = fx.items.list({ title: 'SURE', limit: 1 });
    const second = fx.items.list({ title: 'SURE', limit: 1, cursor: first.nextCursor! });
    expect([...first.items, ...second.items].map((i) => i.title)).toEqual(['100 sure', '100% sure']);
    expect(second.nextCursor).toBeNull();
  });
});
