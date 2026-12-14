import { afterEach, describe, expect, it } from 'vitest';
import { SAVESPHERE_SMART_COLLECTION_MEMBERS_MAX } from '@dude-devtools/contracts/hub';
import { fail, openStructureFixture } from './structure-fixture.js';

/**
 * Smart collections and the freeze (32-SS5, Milestone 1013, PD-246) on the real Hub migrations: the storage (a collection row plus the saved search that points at it), the read-only membership rule on every add path,
 * members evaluated at read time and cut at 5,000, the freeze (one transaction, one undoable revision, the digest that must still match) and its undo.
 */
let fx: ReturnType<typeof openStructureFixture>;
afterEach(() => fx?.close());

const OPTIONS = { options: [{ id: 'todo', name: 'To do', color: null }, { id: 'done', name: 'Done', color: null }] };
const is = (propertyId: string, value: string) => ({ conditions: [{ field: 'property', propertyId, op: 'is', value }] });
const members = (collectionId: string): string[] => (fx.db.prepare('SELECT item_id FROM collection_members WHERE collection_id = ? ORDER BY item_id').all(collectionId) as unknown as Array<{ item_id: string }>).map((r) => r.item_id);
const count = (table: string): number => (fx.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

function setup(todo = 4, done = 2) {
  fx = openStructureFixture();
  const type = fx.type('Project');
  const status = fx.property(type.id, 'Status', 'select', OPTIONS);
  const open: string[] = [];
  const closed: string[] = [];
  for (let i = 0; i < todo + done; i++) {
    const item = fx.typed(type.id, `P${i}`);
    const state = i < todo ? 'todo' : 'done';
    fx.structure.itemProperties.write(item.id, [{ propertyId: status.id, value: state, basedOnRevision: 0 }], fx.owner);
    (state === 'todo' ? open : closed).push(item.id);
  }
  const search = fx.structure.savedSearches.create({ name: 'Open', query: { filters: [is(status.id, 'todo')] } }, fx.owner);
  const smart = fx.structure.smartCollections.create(search.id, {}, fx.owner);
  return { type, status, open, closed, search, smart };
}

describe('making a smart collection', () => {
  it('creates an empty collection named like the search and links the search, with feed and audit rows (ids and counts only)', () => {
    fx = openStructureFixture();
    const search = fx.structure.savedSearches.create({ name: 'Secret name' }, fx.owner);
    const parent = fx.collections.create({ name: 'Parent' }, fx.owner);
    const feedBefore = fx.feed().length;
    const { collection, savedSearch } = fx.structure.smartCollections.create(search.id, { parentId: parent.id }, fx.owner);
    expect(collection).toMatchObject({ name: 'Secret name', parentId: parent.id, kind: 'collection' });
    expect(savedSearch).toMatchObject({ id: search.id, smartCollectionOf: collection.id, revision: 2 });
    expect(fx.feed().slice(feedBefore)).toEqual([
      { entity_kind: 'collection', entity_id: collection.id, op: 'upsert', revision: 1 },
      { entity_kind: 'saved-search', entity_id: search.id, op: 'upsert', revision: 2 },
    ]);
    expect(fx.structure.smartCollections.isSmart(collection.id)).toBe(true);
    expect(fx.structure.smartCollections.isSmart(parent.id)).toBe(false);
    expect(fx.structure.savedSearches.ofCollection(collection.id)?.id).toBe(search.id);
    expect(members(collection.id)).toEqual([]);
    for (const row of fx.outbox().filter((r) => r.event === 'savesphere.saved-search-updated' || r.event === 'savesphere.collection-created')) expect(row.payload_json).not.toContain('Secret name');
  });

  it('refuses a second collection for the same search, a missing or deleted search, and replays a minted collection id', () => {
    const { search, smart } = setup();
    expect(fail(() => fx.structure.smartCollections.create(search.id, {}, fx.owner)).code).toBe('saved-search-in-use');
    expect(fail(() => fx.structure.smartCollections.create('0198f8a0-0000-7000-8000-000000000000', {}, fx.owner)).code).toBe('not-found');
    // A replay with the id the first request minted answers the collection that exists and writes nothing.
    const feed = fx.feed().length;
    expect(fx.structure.smartCollections.create(search.id, { id: smart.collection.id }, fx.owner).collection.id).toBe(smart.collection.id);
    expect(fx.feed()).toHaveLength(feed);
    const other = fx.structure.savedSearches.create({ name: 'Other' }, fx.owner);
    fx.structure.savedSearches.delete(other.id, fx.owner);
    expect(fail(() => fx.structure.smartCollections.create(other.id, {}, fx.owner)).code).toBe('not-found');
  });

  it('keeps a search that backs a smart collection from being deleted', () => {
    const { search } = setup();
    expect(fail(() => fx.structure.savedSearches.delete(search.id, fx.owner)).code).toBe('saved-search-in-use');
    expect(fx.structure.savedSearches.get(search.id)!.deletedAt).toBeNull();
  });
});

describe('a smart collection is read-only as a membership list', () => {
  it('refuses an add from the collection route, an item create, an item update and a replica operation, writing nothing', () => {
    const { smart, open } = setup();
    const id = smart.collection.id;
    const before = [count('collection_members'), count('change_feed')];
    expect(fail(() => fx.collections.addItem(id, open[0]!, fx.owner)).code).toBe('smart-collection-readonly');
    expect(fail(() => fx.items.create({ type: 'note', title: 'N', collectionIds: [id] }, fx.owner)).code).toBe('smart-collection-readonly');
    const note = fx.note('plain');
    const feedAfterNote = count('change_feed');
    expect(fail(() => fx.items.update(note.id, { basedOnRevision: note.revision, patch: { collectionIds: [id] } }, fx.owner)).code).toBe('smart-collection-readonly');
    expect(count('change_feed')).toBe(feedAfterNote);
    // A replica's queued operation is refused like any other add, and the refusal writes no applied-op row (the replica may fix and resend).
    const applied = count('applied_ops');
    expect(fail(() => fx.ops.apply('device-a', { opId: 'op-1', at: '2026-12-13T00:00:00.000Z', op: { type: 'member.add', itemId: open[0]!, collectionId: id } })).code).toBe('smart-collection-readonly');
    expect(count('applied_ops')).toBe(applied);
    expect(count('collection_members')).toBe(before[0]);
    expect(fx.items.get(open[0]!)!.collectionIds).toEqual([]);
    // Removing is a no-op (there is nothing stored to remove).
    expect(fx.collections.removeItem(id, open[0]!, fx.owner)).toEqual({ removed: false });
  });

  it('takes members again once the search no longer backs it (a freeze)', () => {
    const { smart, open } = setup();
    const plan = fx.structure.smartCollections.planFreeze(smart.collection.id);
    fx.structure.smartCollections.applyFreeze(smart.collection.id, plan.digest, fx.owner);
    const extra = fx.note('later');
    expect(fx.collections.addItem(smart.collection.id, extra.id, fx.owner)).toEqual({ added: true });
    expect(members(smart.collection.id)).toEqual([...open, extra.id].sort());
  });
});

describe('members at read time', () => {
  it('evaluates the saved search now, pages with a cursor that carries the running count, and follows edits', () => {
    const { smart, open, closed, status } = setup(5, 2);
    const id = smart.collection.id;
    const first = fx.structure.smartCollections.members(id, { pageSize: 2 });
    expect(first.rows).toHaveLength(2);
    expect(first.nextCursor).toMatch(/^2\./);
    const second = fx.structure.smartCollections.members(id, { pageSize: 2, cursor: first.nextCursor });
    expect(second.nextCursor).toMatch(/^4\./);
    const third = fx.structure.smartCollections.members(id, { pageSize: 2, cursor: second.nextCursor });
    expect([...first.rows, ...second.rows, ...third.rows].map((r) => r.item.id).sort()).toEqual([...open].sort());
    expect(third.nextCursor).toBeNull();
    expect(third.truncated).toBe(false);
    // Read time: closing one item removes it, with nothing stored.
    fx.structure.itemProperties.write(open[0]!, [{ propertyId: status.id, value: 'done', basedOnRevision: 1 }], fx.owner);
    expect(fx.structure.smartCollections.members(id, {}).rows.map((r) => r.item.id).sort()).toEqual(open.slice(1).sort());
    expect(closed).toHaveLength(2);
    expect(fail(() => fx.structure.smartCollections.members(id, { cursor: 'abc' })).code).toBe('invalid');
    expect(fail(() => fx.structure.smartCollections.members(id, { cursor: '9999.abc' })).code).toBe('invalid');
  });

  it('answers not-found for an unknown collection and not-smart-collection for a plain one', () => {
    setup();
    const plain = fx.collections.create({ name: 'Plain' }, fx.owner);
    expect(fail(() => fx.structure.smartCollections.members(plain.id, {})).code).toBe('not-smart-collection');
    expect(fail(() => fx.structure.smartCollections.members('0198f8a0-0000-7000-8000-000000000000', {})).code).toBe('not-found');
    expect(fail(() => fx.structure.smartCollections.planFreeze(plain.id)).code).toBe('not-smart-collection');
  });

  it('shows at most 5,000 members and says so (members and the freeze plan agree)', () => {
    fx = openStructureFixture();
    const stamp = '2026-12-13T00:00:00.000Z';
    const insert = fx.db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, 'note', ?, ?, ?)");
    fx.db.exec('BEGIN');
    for (let i = 0; i < SAVESPHERE_SMART_COLLECTION_MEMBERS_MAX + 30; i++) insert.run(`bulk-${String(i).padStart(5, '0')}`, `N${i}`, stamp, stamp);
    fx.db.exec('COMMIT');
    const search = fx.structure.savedSearches.create({ name: 'Every note', query: { filters: [{ conditions: [{ field: 'type', op: 'kind-is', values: ['note'] }] }] } }, fx.owner);
    const { collection } = fx.structure.smartCollections.create(search.id, {}, fx.owner);
    let cursor: string | null = null;
    let total = 0;
    let last = fx.structure.smartCollections.members(collection.id, { pageSize: 200 });
    for (let pages = 0; pages < 40; pages++) {
      const page = fx.structure.smartCollections.members(collection.id, cursor === null ? { pageSize: 200 } : { pageSize: 200, cursor });
      total += page.rows.length;
      last = page;
      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }
    expect(total).toBe(SAVESPHERE_SMART_COLLECTION_MEMBERS_MAX);
    expect(last.nextCursor).toBeNull();
    expect(last.truncated).toBe(true);
    const plan = fx.structure.smartCollections.planFreeze(collection.id);
    expect(plan.memberIds).toHaveLength(SAVESPHERE_SMART_COLLECTION_MEMBERS_MAX);
    expect(plan.truncated).toBe(true);
  }, 60_000);

  it('evaluates a smart collection over a computed property by candidate scan, then by the materialized column', () => {
    fx = openStructureFixture();
    const type = fx.type('Costed');
    const est = fx.property(type.id, 'Est', 'number');
    const dbl = fx.property(type.id, 'Dbl', 'formula', { source: `prop("${est.id}") * 2` });
    const ids = [1, 5, 9].map((value) => {
      const item = fx.typed(type.id, `E${value}`);
      fx.structure.itemProperties.write(item.id, [{ propertyId: est.id, value, basedOnRevision: 0 }], fx.owner);
      return item.id;
    });
    const search = fx.structure.savedSearches.create({ name: 'Big', query: { filters: [{ conditions: [{ field: 'property', propertyId: dbl.id, op: 'gt', value: 6 }] }] } }, fx.owner);
    const { collection } = fx.structure.smartCollections.create(search.id, {}, fx.owner);
    const scanned = fx.structure.smartCollections.members(collection.id, {});
    expect(scanned.plan).toBe('candidate-scan');
    expect(scanned.rows.map((r) => r.item.id).sort()).toEqual([ids[1]!, ids[2]!].sort());
    while (!fx.structure.computed.recomputeStep().done) { /* backfill */ }
    const materialized = fx.structure.smartCollections.members(collection.id, {});
    expect(materialized.plan).toBe('sql');
    expect(materialized.rows.map((r) => r.item.id).sort()).toEqual([ids[1]!, ids[2]!].sort());
  });
});

describe('the freeze', () => {
  it('plans without changing anything, and the plan is the members the collection shows now', () => {
    const { smart, open } = setup();
    const before = [count('collection_members'), count('change_feed'), count('structure_revisions'), count('audit_outbox')];
    const plan = fx.structure.smartCollections.planFreeze(smart.collection.id);
    expect(plan).toMatchObject({ collectionId: smart.collection.id, savedSearchId: smart.savedSearch.id, skippedTrashed: 0, truncated: false });
    expect([...plan.memberIds].sort()).toEqual([...open].sort());
    expect(plan.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(fx.structure.smartCollections.planFreeze(smart.collection.id).digest).toBe(plan.digest);
    expect([count('collection_members'), count('change_feed'), count('structure_revisions'), count('audit_outbox')]).toEqual(before);
  });

  it('materializes the members in one transaction as ONE revision: normal membership rows, feed rows, the search retired, one audit row of counts', () => {
    const { smart, open, closed } = setup();
    const id = smart.collection.id;
    const plan = fx.structure.smartCollections.planFreeze(id);
    const feedBefore = fx.feed().length;
    fx.advance();
    const result = fx.structure.smartCollections.applyFreeze(id, plan.digest, fx.owner);
    expect(result).toMatchObject({ frozen: open.length, skippedTrashed: 0, truncated: false, collection: { id, revision: 2 } });
    expect(members(id)).toEqual([...open].sort());
    for (const itemId of open) expect(fx.items.get(itemId)!.collectionIds).toEqual([id]);
    for (const itemId of closed) expect(fx.items.get(itemId)!.collectionIds).toEqual([]);
    expect(fx.structure.smartCollections.isSmart(id)).toBe(false);
    expect(fail(() => fx.structure.smartCollections.members(id, {})).code).toBe('not-smart-collection');
    const retired = fx.structure.savedSearches.get(smart.savedSearch.id)!;
    expect(retired.deletedAt).not.toBeNull();
    expect(retired.smartCollectionOf).toBe(id);
    const feed = fx.feed().slice(feedBefore);
    expect(feed.filter((row) => row.entity_kind === 'member')).toHaveLength(open.length);
    expect(feed.filter((row) => row.entity_kind === 'member').every((row) => row.op === 'upsert')).toBe(true);
    expect(feed.filter((row) => row.entity_kind === 'saved-search')).toEqual([{ entity_kind: 'saved-search', entity_id: smart.savedSearch.id, op: 'upsert', revision: 3 }]);
    expect(feed.filter((row) => row.entity_kind === 'collection')).toEqual([{ entity_kind: 'collection', entity_id: id, op: 'upsert', revision: 2 }]);
    expect(fx.db.prepare('SELECT kind, entity_id, affected FROM structure_revisions').all()).toEqual([{ kind: 'smart-collection-freeze', entity_id: id, affected: open.length }]);
    const audit = fx.outbox().filter((row) => row.event === 'savesphere.smart-collection-frozen');
    expect(audit).toHaveLength(1);
    expect(audit[0]!.payload_json).toContain(id);
    expect(audit[0]!.payload_json).not.toContain('Open');
  });

  it('refuses a digest that moved (a member added or edited since the preview) and changes nothing', () => {
    const { smart, type, status } = setup();
    const id = smart.collection.id;
    const plan = fx.structure.smartCollections.planFreeze(id);
    const extra = fx.typed(type.id, 'Late');
    fx.structure.itemProperties.write(extra.id, [{ propertyId: status.id, value: 'todo', basedOnRevision: 0 }], fx.owner);
    const before = [count('collection_members'), count('change_feed'), count('structure_revisions'), count('audit_outbox')];
    expect(fail(() => fx.structure.smartCollections.applyFreeze(id, plan.digest, fx.owner)).code).toBe('stale-plan');
    expect(fail(() => fx.structure.smartCollections.applyFreeze(id, 'f'.repeat(64), fx.owner)).code).toBe('stale-plan');
    expect([count('collection_members'), count('change_feed'), count('structure_revisions'), count('audit_outbox')]).toEqual(before);
    expect(fx.structure.smartCollections.isSmart(id)).toBe(true);
  });

  it('does not freeze a trashed member the query reached, and counts it', () => {
    fx = openStructureFixture();
    const live = fx.note('live');
    const trashed = fx.note('trashed');
    fx.items.trash(trashed.id, fx.owner);
    const search = fx.structure.savedSearches.create({
      name: 'Notes and trash', query: { filters: [{ mode: 'or', conditions: [{ field: 'flag', flag: 'trashed', value: true }, { field: 'type', op: 'kind-is', values: ['note'] }] }] },
    }, fx.owner);
    const { collection } = fx.structure.smartCollections.create(search.id, {}, fx.owner);
    expect(fx.structure.smartCollections.members(collection.id, {}).rows.map((r) => r.item.id).sort()).toEqual([live.id, trashed.id].sort());
    const plan = fx.structure.smartCollections.planFreeze(collection.id);
    expect(plan).toMatchObject({ memberIds: [live.id], skippedTrashed: 1 });
    expect(fx.structure.smartCollections.applyFreeze(collection.id, plan.digest, fx.owner)).toMatchObject({ frozen: 1, skippedTrashed: 1 });
    expect(members(collection.id)).toEqual([live.id]);
    expect(fx.items.get(trashed.id)!.needsReview).toBe(false);
  });

  it('freezes a cut-at-5,000 membership as it is and says so', () => {
    fx = openStructureFixture();
    const stamp = '2026-12-13T00:00:00.000Z';
    const insert = fx.db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, 'note', ?, ?, ?)");
    fx.db.exec('BEGIN');
    for (let i = 0; i < SAVESPHERE_SMART_COLLECTION_MEMBERS_MAX + 5; i++) insert.run(`bulk-${String(i).padStart(5, '0')}`, `N${i}`, stamp, stamp);
    fx.db.exec('COMMIT');
    const search = fx.structure.savedSearches.create({ name: 'Every note', query: { filters: [{ conditions: [{ field: 'type', op: 'kind-is', values: ['note'] }] }] } }, fx.owner);
    const { collection } = fx.structure.smartCollections.create(search.id, {}, fx.owner);
    const plan = fx.structure.smartCollections.planFreeze(collection.id);
    const result = fx.structure.smartCollections.applyFreeze(collection.id, plan.digest, fx.owner);
    expect(result).toMatchObject({ frozen: SAVESPHERE_SMART_COLLECTION_MEMBERS_MAX, truncated: true });
    expect(members(collection.id)).toHaveLength(SAVESPHERE_SMART_COLLECTION_MEMBERS_MAX);
  }, 120_000);
});

describe('undoing a freeze', () => {
  it('removes exactly the frozen rows and restores the smart collection', () => {
    const { smart, open, search } = setup();
    const id = smart.collection.id;
    const plan = fx.structure.smartCollections.planFreeze(id);
    const frozen = fx.structure.smartCollections.applyFreeze(id, plan.digest, fx.owner);
    fx.advance();
    const undone = fx.structure.smartCollections.undoFreeze(id, frozen.revisionId, fx.owner);
    expect(undone.removed).toBe(open.length);
    expect(undone.savedSearch).toMatchObject({ id: search.id, deletedAt: null, smartCollectionOf: id });
    expect(members(id)).toEqual([]);
    expect(fx.structure.smartCollections.isSmart(id)).toBe(true);
    for (const itemId of open) expect(fx.items.get(itemId)!.collectionIds).toEqual([]);
    expect(fx.structure.smartCollections.members(id, {}).rows).toHaveLength(open.length);
    expect(fx.db.prepare('SELECT undone_at IS NOT NULL AS u FROM structure_revisions').all()).toEqual([{ u: 1 }]);
    expect(fx.feed().filter((row) => row.entity_kind === 'member' && row.op === 'delete')).toHaveLength(open.length);
    expect(fail(() => fx.structure.smartCollections.undoFreeze(id, frozen.revisionId, fx.owner)).code).toBe('invalid');
  });

  it('refuses once the collection took another member, once the search changed, for another collection and for an unknown revision', () => {
    const { smart } = setup();
    const id = smart.collection.id;
    const frozen = fx.structure.smartCollections.applyFreeze(id, fx.structure.smartCollections.planFreeze(id).digest, fx.owner);
    const extra = fx.note('extra');
    fx.collections.addItem(id, extra.id, fx.owner);
    expect(fail(() => fx.structure.smartCollections.undoFreeze(id, frozen.revisionId, fx.owner)).code).toBe('stale-plan');
    fx.collections.removeItem(id, extra.id, fx.owner);
    const other = fx.collections.create({ name: 'Other' }, fx.owner);
    expect(fail(() => fx.structure.smartCollections.undoFreeze(other.id, frozen.revisionId, fx.owner)).code).toBe('not-found');
    expect(fail(() => fx.structure.smartCollections.undoFreeze(id, 'nope', fx.owner)).code).toBe('not-found');
    // Another smart search took the collection over in the meantime.
    const second = fx.structure.savedSearches.create({ name: 'Again' }, fx.owner);
    fx.db.prepare('UPDATE saved_searches SET smart_collection_of = ? WHERE id = ?').run(id, second.id);
    expect(fail(() => fx.structure.smartCollections.undoFreeze(id, frozen.revisionId, fx.owner)).code).toBe('stale-plan');
  });
});
