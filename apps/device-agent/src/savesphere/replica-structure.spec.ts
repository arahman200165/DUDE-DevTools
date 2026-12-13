import { afterEach, describe, expect, it } from 'vitest';
import type { SaveSphereItemProperty, SaveSphereItemTypeDef, SaveSpherePropertyDef, SaveSphereSavedSearch, SaveSphereView } from '@dude-devtools/contracts/hub';
import { BUILTIN_ITEM_TYPES, itemPropertyKey, noteBodyDocId } from '@dude-devtools/savesphere';
import { allRows } from '@dude-devtools/sqlite-store';
import { T0, bytesOf, feedEntry, hubItem, makeReplica } from './replica-fixtures.js';
import type { SaveSphereReplica } from './replica.js';
import type { ReplicaEntities } from './replica-types.js';

/** The structure entities in the desktop replica (32-SS5, Milestone 1006, PD-243 to PD-246): the feed kinds, the seed, the five note-like item kinds and the vault exclusion. */

const closers: Array<() => void> = [];
afterEach(() => { while (closers.length > 0) closers.pop()?.(); });
function setup(): ReturnType<typeof makeReplica> {
  const made = makeReplica();
  closers.push(made.close);
  return made;
}
let seq = 0;
let ids = 0;
/** A deterministic UUIDv7-shaped id (the structure ids are checked with `isUuidV7`). */
const uuidv7 = (): string => `018f0000-0000-7000-8000-${(++ids).toString(16).padStart(12, '0')}`;
const E = (kind: Parameters<typeof feedEntry>[1], id: string, op: 'upsert' | 'delete' = 'upsert'): ReturnType<typeof feedEntry> => feedEntry(++seq, kind, id, op);
const page = (entries: ReturnType<typeof feedEntry>[]) => ({ entries, nextSeq: entries[entries.length - 1]?.seq ?? 0, headSeq: entries[entries.length - 1]?.seq ?? 0 });
const apply = (replica: SaveSphereReplica, entries: ReturnType<typeof feedEntry>[], entities: ReplicaEntities = {}) => replica.applyFeedPage(page(entries), entities);

const version = { revision: 1, createdAt: T0, updatedAt: T0, deletedAt: null, needsReview: false, conflictOf: null };
const typeDef = (id: string, over: Partial<SaveSphereItemTypeDef> = {}): SaveSphereItemTypeDef => ({ id, name: `Type ${id.slice(-4)}`, icon: 'star', baseKind: 'note', bodyTemplate: null, defaultNotebookId: null, builtin: false, position: 0, ...version, ...over });
const propDef = (id: string, typeId: string, over: Partial<SaveSpherePropertyDef> = {}): SaveSpherePropertyDef => ({ id, typeId, name: `Prop ${id.slice(-4)}`, kind: 'text', config: {}, builtin: false, position: 0, ...version, ...over });
const value = (itemId: string, propertyId: string, v: SaveSphereItemProperty['value'], over: Partial<SaveSphereItemProperty> = {}): SaveSphereItemProperty => ({ itemId, propertyId, value: v, base: null, revision: 1, updatedAt: T0, ...over });
const view = (id: string, over: Partial<SaveSphereView> = {}): SaveSphereView => ({ id, name: 'All tasks', kind: 'table', source: { kind: 'all' }, query: {}, visibleProperties: [], pageSize: 50, position: 0, ...version, ...over });
const search = (id: string, over: Partial<SaveSphereSavedSearch> = {}): SaveSphereSavedSearch => ({ id, name: 'Open', query: { text: 'open' }, smartCollectionOf: null, position: 0, ...version, ...over });

describe('the seed and the readers', () => {
  it('holds the nine builtin types from the first open, in position order', () => {
    const { replica } = setup();
    const types = replica.listItemTypes();
    expect(types.map((t) => [t.id, t.name, t.position, t.baseKind, t.builtin, t.revision])).toEqual(BUILTIN_ITEM_TYPES.map((t) => [t.id, t.name, t.position, t.baseKind, true, 1]));
    expect(replica.listPropertyDefs('builtin:task')).toEqual([]);
    expect(replica.listViews()).toEqual([]);
    expect(replica.listSavedSearches()).toEqual([]);
    expect(replica.itemProperties(['nothing'])).toEqual([]);
  });

  it('reads back every stored value kind through its typed column', () => {
    const { replica } = setup();
    const item = uuidv7(); const type = uuidv7(); const other = uuidv7();
    const ids = Object.fromEntries(['text', 'url', 'number', 'checkbox', 'date', 'select', 'multi-select', 'relation'].map((k) => [k, uuidv7()]));
    const defs = [
      propDef(ids['text'], type), propDef(ids['url'], type, { kind: 'url' }), propDef(ids['number'], type, { kind: 'number' }), propDef(ids['checkbox'], type, { kind: 'checkbox' }),
      propDef(ids['date'], type, { kind: 'date', config: { includeTime: false, timeZone: 'owner' } }),
      propDef(ids['select'], type, { kind: 'select', config: { options: [{ id: 'a', name: 'A', color: null }] } }),
      propDef(ids['multi-select'], type, { kind: 'multi-select', config: { options: [{ id: 'a', name: 'A', color: null }, { id: 'b', name: 'B', color: 'red' }] } }),
      propDef(ids['relation'], type, { kind: 'relation', config: { targetTypeId: null } }),
    ];
    const values = [
      value(item, ids['text'], 'hello'), value(item, ids['url'], 'https://example.com/x'), value(item, ids['number'], 3.5), value(item, ids['checkbox'], false),
      value(item, ids['date'], '2026-12-13'), value(item, ids['select'], 'a'), value(item, ids['multi-select'], ['a', 'b']), value(item, ids['relation'], [other]),
    ];
    apply(replica, [E('item', item), E('item-type', type), ...defs.map((d) => E('property-def', d.id)), ...values.map((v) => E('item-property', itemPropertyKey(v.itemId, v.propertyId)))],
      { items: [hubItem(item, { type: 'note', typeId: type })], itemTypes: [typeDef(type)], propertyDefs: defs, itemProperties: values });
    const read = replica.itemProperties([item]);
    expect(read).toHaveLength(8);
    for (const v of values) expect(read.find((r) => r.propertyId === v.propertyId)).toMatchObject({ itemId: item, value: v.value, base: v.value, revision: 1 });
    expect(replica.getItem(item)).toMatchObject({ type: 'note', typeId: type });
    expect(replica.listPropertyDefs(type).map((d) => d.kind).sort()).toEqual(defs.map((d) => d.kind).sort());
  });
});

describe('the feed: refs and collapsing', () => {
  it('asks for each structure entity once, drops a malformed id, and skips a value whose item is purged on the same page', () => {
    const { replica } = setup();
    const type = uuidv7(); const prop = uuidv7(); const gone = uuidv7(); const kept = uuidv7(); const v1 = uuidv7(); const s1 = uuidv7();
    const entries = [
      E('item-type', type), E('item-type', type), E('property-def', prop), E('view', v1), E('saved-search', s1),
      E('item-property', itemPropertyKey(kept, prop)), E('item-property', itemPropertyKey(gone, prop)), E('item', gone, 'delete'),
      E('item-type', 'not-an-id'), E('view', 'x'), E('item-property', 'no-colon'), E('item-property', 'x:y'),
    ];
    expect(replica.feedRefs(entries)).toEqual([
      { kind: 'item-type', id: type }, { kind: 'property-def', id: prop }, { kind: 'view', id: v1 }, { kind: 'saved-search', id: s1 }, { kind: 'item-property', id: itemPropertyKey(kept, prop) },
    ]);
  });

  it('collapses the last row per entity: a delete after an upsert needs no read, an upsert after a delete does', () => {
    const { replica } = setup();
    const a = uuidv7(); const b = uuidv7();
    const refs = replica.feedRefs([E('view', a), E('view', a, 'delete'), E('view', b, 'delete'), E('view', b)]);
    expect(refs).toEqual([{ kind: 'view', id: b }]);
  });

  it('counts a structure row as an applied entry and moves the cursor even when the body never comes', () => {
    const { replica } = setup();
    const a = uuidv7();
    const entries = [E('view', a)];
    const result = apply(replica, entries, {});
    expect(result.applied).toBe(1);
    expect(replica.feedCursor()).toBe(entries[0].seq);
    expect(replica.listViews()).toEqual([]);
  });
});

describe('item types', () => {
  it('upserts an owner type, never regresses a newer revision, and hides a soft-deleted one', () => {
    const { replica } = setup();
    const id = uuidv7();
    apply(replica, [E('item-type', id)], { itemTypes: [typeDef(id, { name: 'Recipe', revision: 3, updatedAt: '2026-12-14T00:00:00.000Z' })] });
    expect(replica.listItemTypes().find((t) => t.id === id)).toMatchObject({ name: 'Recipe', revision: 3, builtin: false });
    apply(replica, [E('item-type', id)], { itemTypes: [typeDef(id, { name: 'Old', revision: 2 })] });
    expect(replica.listItemTypes().find((t) => t.id === id)?.name).toBe('Recipe');
    apply(replica, [E('item-type', id)], { itemTypes: [typeDef(id, { name: 'Recipe', revision: 4, deletedAt: '2026-12-15T00:00:00.000Z' })] });
    expect(replica.listItemTypes().find((t) => t.id === id)).toBeUndefined();
    expect(replica.listItemTypes({ includeDeleted: true }).find((t) => t.id === id)).toMatchObject({ revision: 4, deletedAt: '2026-12-15T00:00:00.000Z' });
  });

  it('accepts the owner editing a builtin row (at its seeded id and kind), refuses a made-up builtin, and ignores a tombstone for one', () => {
    const { replica } = setup();
    apply(replica, [E('item-type', 'builtin:task')], { itemTypes: [typeDef('builtin:task', { name: 'To-do', icon: 'task', baseKind: 'task', builtin: true, revision: 2, bodyTemplate: '- [ ] ' })] });
    expect(replica.listItemTypes().find((t) => t.id === 'builtin:task')).toMatchObject({ name: 'To-do', revision: 2, bodyTemplate: '- [ ] ' });
    apply(replica, [E('item-type', 'builtin:task')], { itemTypes: [typeDef('builtin:task', { baseKind: 'event', builtin: true, revision: 9 })] });
    expect(replica.listItemTypes().find((t) => t.id === 'builtin:task')?.revision).toBe(2);
    apply(replica, [E('item-type', 'builtin:secure-note')], { itemTypes: [typeDef('builtin:secure-note', { baseKind: 'note', builtin: true })] });
    expect(replica.listItemTypes().map((t) => t.id)).not.toContain('builtin:secure-note');
    expect(apply(replica, [E('item-type', 'builtin:task', 'delete')]).tombstones).toBe(1);
    expect(replica.listItemTypes()).toHaveLength(9);
  });

  it('removes an owner type on its tombstone together with its definitions and their values, but keeps the other types', () => {
    const { replica } = setup();
    const type = uuidv7(); const keep = uuidv7(); const p1 = uuidv7(); const p2 = uuidv7(); const item = uuidv7();
    apply(replica, [E('item', item), E('item-type', type), E('item-type', keep), E('property-def', p1), E('property-def', p2), E('item-property', itemPropertyKey(item, p1)), E('item-property', itemPropertyKey(item, p2))], {
      items: [hubItem(item)], itemTypes: [typeDef(type), typeDef(keep)], propertyDefs: [propDef(p1, type), propDef(p2, keep)], itemProperties: [value(item, p1, 'x'), value(item, p2, 'y')],
    });
    expect(apply(replica, [E('item-type', type, 'delete')]).tombstones).toBe(1);
    expect(replica.listItemTypes().map((t) => t.id)).toEqual([...BUILTIN_ITEM_TYPES.map((t) => t.id), keep]);
    expect(replica.listPropertyDefs(type)).toEqual([]);
    expect(replica.itemProperties([item]).map((v) => v.propertyId)).toEqual([p2]);
  });

  it('ignores a malformed type body without stopping the page', () => {
    const { replica } = setup();
    const bad = uuidv7(); const good = uuidv7();
    const result = apply(replica, [E('item-type', bad), E('item-type', good)], {
      itemTypes: [{ ...typeDef(bad), name: '   ' }, { ...typeDef(good), baseKind: 'file' as const }, typeDef(good, { name: 'Fine' })],
    });
    expect(result.applied).toBe(2);
    expect(replica.listItemTypes().map((t) => t.name)).toContain('Fine');
    expect(replica.listItemTypes().find((t) => t.id === bad)).toBeUndefined();
  });
});

describe('property definitions and values', () => {
  it('lists a type\'s definitions in display order, normalizes the config and refuses a config of the wrong shape', () => {
    const { replica } = setup();
    const type = uuidv7(); const a = uuidv7(); const b = uuidv7(); const c = uuidv7();
    apply(replica, [E('item-type', type), E('property-def', a), E('property-def', b), E('property-def', c)], {
      itemTypes: [typeDef(type)],
      propertyDefs: [
        propDef(a, type, { name: 'Second', position: 1 }), propDef(b, type, { name: 'First', position: 0, kind: 'select', config: { options: [{ id: 'x', name: 'X', color: null }, { id: 'x', name: 'Dup', color: null }] } }),
        propDef(c, type, { name: 'Third', position: 2, kind: 'date', config: { includeTime: true, timeZone: 'utc' }, builtin: false }),
      ],
    });
    expect(replica.listPropertyDefs(type).map((d) => d.name)).toEqual(['Second', 'Third']); // the select with duplicate option ids is refused
    expect(replica.listPropertyDefs(type)[1].config).toEqual({ includeTime: true, timeZone: 'utc' });
  });

  it('refuses a definition on a vault or unknown builtin type, and a builtin definition that is deleted', () => {
    const { replica } = setup();
    const a = uuidv7(); const b = uuidv7();
    apply(replica, [E('property-def', a), E('property-def', b)], { propertyDefs: [propDef(a, 'builtin:secure-note'), propDef(b, 'builtin:task', { builtin: true, deletedAt: T0 })] });
    expect(replica.listPropertyDefs('builtin:secure-note', { includeDeleted: true })).toEqual([]);
    expect(replica.listPropertyDefs('builtin:task', { includeDeleted: true })).toEqual([]);
    const ok = uuidv7();
    apply(replica, [E('property-def', ok)], { propertyDefs: [propDef(ok, 'builtin:task', { builtin: true })] });
    // A builtin definition ignores a purge tombstone, like a builtin type.
    apply(replica, [E('property-def', ok, 'delete')]);
    expect(replica.listPropertyDefs('builtin:task').map((d) => d.id)).toEqual([ok]);
  });

  it('keeps a value only for a held item and a stored kind, with a value of the right shape, and never regresses it', () => {
    const { replica } = setup();
    const item = uuidv7(); const stranger = uuidv7(); const type = uuidv7(); const text = uuidv7(); const num = uuidv7(); const formula = uuidv7();
    apply(replica, [E('item', item), E('item-type', type), E('property-def', text), E('property-def', num), E('property-def', formula)], {
      items: [hubItem(item)], itemTypes: [typeDef(type)],
      propertyDefs: [propDef(text, type), propDef(num, type, { kind: 'number' }), propDef(formula, type, { kind: 'formula', config: { source: '1 + 1' } })],
    });
    apply(replica, [
      E('item-property', itemPropertyKey(item, text)), E('item-property', itemPropertyKey(item, num)), E('item-property', itemPropertyKey(item, formula)), E('item-property', itemPropertyKey(stranger, text)),
    ], { itemProperties: [value(item, text, 'v', { revision: 4 }), value(item, num, 'not a number' as never), value(item, formula, 2), value(stranger, text, 'orphan')] });
    expect(replica.itemProperties([item, stranger]).map((v) => [v.itemId, v.propertyId, v.value])).toEqual([[item, text, 'v']]);
    apply(replica, [E('item-property', itemPropertyKey(item, text))], { itemProperties: [value(item, text, 'older', { revision: 3 })] });
    expect(replica.itemProperties([item])[0]).toMatchObject({ value: 'v', revision: 4 });
    apply(replica, [E('item-property', itemPropertyKey(item, text))], { itemProperties: [value(item, text, 'newer', { revision: 5, updatedAt: '2026-12-14T00:00:00.000Z' })] });
    expect(replica.itemProperties([item])[0]).toMatchObject({ value: 'newer', revision: 5, base: 'newer', updatedAt: '2026-12-14T00:00:00.000Z' });
    // The table itself refuses a stored formula value, whatever the apply does.
    expect(() => replica.db.prepare("INSERT INTO item_properties(item_id, property_id, value_number, updated_at) VALUES(?, ?, 2, 't')").run(item, formula)).toThrow(/computed, never stored/);
  });

  it('clears a value on a delete row, and a definition tombstone removes the values under it', () => {
    const { replica } = setup();
    const item = uuidv7(); const type = uuidv7(); const a = uuidv7(); const b = uuidv7();
    apply(replica, [E('item', item), E('item-type', type), E('property-def', a), E('property-def', b), E('item-property', itemPropertyKey(item, a)), E('item-property', itemPropertyKey(item, b))], {
      items: [hubItem(item)], itemTypes: [typeDef(type)], propertyDefs: [propDef(a, type), propDef(b, type)], itemProperties: [value(item, a, 'x'), value(item, b, 'y')],
    });
    expect(apply(replica, [E('item-property', itemPropertyKey(item, a), 'delete')]).tombstones).toBe(1);
    expect(replica.itemProperties([item]).map((v) => v.propertyId)).toEqual([b]);
    apply(replica, [E('property-def', b, 'delete')]);
    expect(replica.itemProperties([item])).toEqual([]);
    expect(replica.listPropertyDefs(type).map((d) => d.id)).toEqual([a]);
  });

  it('removes an item\'s values with the item (a purge)', () => {
    const { replica } = setup();
    const item = uuidv7(); const type = uuidv7(); const a = uuidv7();
    apply(replica, [E('item', item), E('item-type', type), E('property-def', a), E('item-property', itemPropertyKey(item, a))], {
      items: [hubItem(item)], itemTypes: [typeDef(type)], propertyDefs: [propDef(a, type)], itemProperties: [value(item, a, 'x')],
    });
    apply(replica, [E('item', item, 'delete')]);
    expect(allRows(replica.db.prepare('SELECT * FROM item_properties'))).toEqual([]);
  });
});

describe('views and saved searches', () => {
  it('stores them with their JSON fields, orders by position, never regresses, hides the soft-deleted and tombstones', () => {
    const { replica } = setup();
    const v1 = uuidv7(); const v2 = uuidv7(); const s1 = uuidv7(); const p = uuidv7();
    apply(replica, [E('view', v1), E('view', v2), E('saved-search', s1)], {
      views: [view(v1, { name: 'Second', position: 1, visibleProperties: [p], query: { filters: [{ op: 'eq' }], sorts: [{ by: 'x' }], groupBy: p }, pageSize: 25, source: { kind: 'type', id: 'builtin:task' } }), view(v2, { name: 'First', position: 0 })],
      savedSearches: [search(s1)],
    });
    expect(replica.listViews().map((v) => v.name)).toEqual(['First', 'Second']);
    expect(replica.listViews()[1]).toMatchObject({ source: { kind: 'type', id: 'builtin:task' }, visibleProperties: [p], pageSize: 25, query: { filters: [{ op: 'eq' }], sorts: [{ by: 'x' }], groupBy: p } });
    expect(replica.listSavedSearches()).toMatchObject([{ id: s1, name: 'Open', query: { text: 'open' }, smartCollectionOf: null }]);
    apply(replica, [E('view', v1)], { views: [view(v1, { name: 'Stale', revision: 0 as never })] });
    apply(replica, [E('view', v2)], { views: [view(v2, { name: 'First', revision: 2, deletedAt: T0 })] });
    expect(replica.listViews().map((v) => v.name)).toEqual(['Second']);
    expect(replica.listViews({ includeDeleted: true })).toHaveLength(2);
    apply(replica, [E('view', v1, 'delete'), E('saved-search', s1, 'delete')]);
    expect(replica.listViews({ includeDeleted: true }).map((v) => v.id)).toEqual([v2]);
    expect(replica.listSavedSearches({ includeDeleted: true })).toEqual([]);
  });

  it('follows a collection tombstone: its smart search goes, a type default notebook is cleared', () => {
    const { replica } = setup();
    const col = uuidv7(); const s1 = uuidv7(); const s2 = uuidv7(); const type = uuidv7();
    apply(replica, [E('collection', col), E('saved-search', s1), E('saved-search', s2), E('item-type', type)], {
      collections: [{ id: col, kind: 'notebook', name: 'Work', parentId: null, sort: 0, revision: 1, createdAt: T0, updatedAt: T0, trashedAt: null }],
      savedSearches: [search(s1, { smartCollectionOf: col }), search(s2)], itemTypes: [typeDef(type, { defaultNotebookId: col })],
    });
    apply(replica, [E('collection', col, 'delete')]);
    expect(replica.listSavedSearches().map((s) => s.id)).toEqual([s2]);
    expect(replica.listItemTypes().find((t) => t.id === type)?.defaultNotebookId).toBeNull();
  });
});

describe('the five note-like item kinds and type_id', () => {
  const KINDS = ['task', 'journal', 'flashcard', 'person', 'event'] as const;

  it('stores each kind, lists and counts it, searches its title and passages, and gives it a note body document', () => {
    const { replica } = setup();
    const items = KINDS.map((type) => hubItem(uuidv7(), { type, title: `Pelican ${type}` }));
    apply(replica, items.map((i) => E('item', i.id)), { items });
    for (const item of items) {
      expect(replica.getItem(item.id)).toMatchObject({ type: item.type, typeId: null });
      expect(replica.listItems({ type: item.type as (typeof KINDS)[number] }).map((i) => i.id)).toEqual([item.id]);
    }
    expect(replica.counts()).toMatchObject({ items: 5, notes: 5, files: 0 });
    expect(replica.search('pelican').results.map((r) => r.item.type).sort()).toEqual([...KINDS].sort());
    // A note body: the snapshot plan names it, a local update is accepted, a feed doc row records it and derived passages are searchable.
    const task = items[0];
    expect(replica.planDocPulls().snapshot.map((s) => s.docId).sort()).toEqual(items.map((i) => noteBodyDocId(i.id)).sort());
    expect(() => replica.appendLocalUpdate(task.id, bytesOf(1), { derived: { passages: [{ blockId: 'b1', kind: 'paragraph', text: 'quokka roundup' }], links: [] } })).not.toThrow();
    expect(replica.search('quokka').results.map((r) => r.item.id)).toEqual([task.id]);
    apply(replica, [feedEntry(++seq, 'doc', items[1].id, 'upsert', 3)]);
    expect(replica.planDocPulls().pull).toEqual([{ itemId: items[1].id, docId: noteBodyDocId(items[1].id), kind: 'note-body', afterSeq: 0 }]);
  });

  it('carries typeId on a note, drops it from any other kind, and updates it', () => {
    const { replica } = setup();
    const type = uuidv7(); const note = uuidv7(); const task = uuidv7(); const other = uuidv7();
    apply(replica, [E('item', note), E('item', task)], { items: [hubItem(note, { typeId: type }), hubItem(task, { type: 'task', typeId: type })] });
    expect(replica.getItem(note)?.typeId).toBe(type);
    expect(replica.getItem(task)).toMatchObject({ type: 'task', typeId: null });
    apply(replica, [E('item', note)], { items: [hubItem(note, { typeId: other, revision: 2, title: 'Moved' })] });
    expect(replica.getItem(note)).toMatchObject({ typeId: other, title: 'Moved' });
    apply(replica, [E('item', note)], { items: [hubItem(note, { typeId: null, revision: 3 })] });
    expect(replica.getItem(note)?.typeId).toBeNull();
    expect(() => replica.db.prepare("INSERT INTO items(item_id, type, type_id, title, created_at, updated_at) VALUES('x', 'file', 't', 'x', 't', 't')").run()).toThrow(/CHECK/);
  });
});

describe('the vault stays out (PD-176, PD-264)', () => {
  it('refuses a vault item, so no value, definition or document of the structure can reference one', () => {
    const { replica } = setup();
    const vault = uuidv7(); const held = uuidv7(); const type = uuidv7(); const prop = uuidv7(); const orphanProp = uuidv7();
    const vaultItem = { ...hubItem(vault), type: 'credential' } as unknown as ReturnType<typeof hubItem>;
    const result = apply(replica, [E('item', vault), E('item', held), E('item-type', type), E('item-type', 'builtin:credential'), E('property-def', prop), E('property-def', orphanProp), E('item-property', itemPropertyKey(vault, prop)), E('item-property', itemPropertyKey(held, prop)), E('doc', vault)], {
      items: [vaultItem, hubItem(held)], itemTypes: [typeDef(type), typeDef('builtin:credential', { builtin: true })],
      propertyDefs: [propDef(prop, type), propDef(orphanProp, 'builtin:credential')], itemProperties: [value(vault, prop, 'secret'), value(held, prop, 'fine')],
    });
    expect(result.refusedVault).toBe(1);
    expect(replica.getItem(vault)).toBeNull();
    expect(replica.itemProperties([vault, held]).map((v) => v.itemId)).toEqual([held]);
    expect(replica.listItemTypes().map((t) => t.id)).not.toContain('builtin:credential');
    // The invariant, as the database sees it: every value, document and link row names an item the replica holds, and none names a vault type.
    expect(allRows(replica.db.prepare('SELECT item_id FROM item_properties WHERE item_id NOT IN (SELECT item_id FROM items)'))).toEqual([]);
    expect(allRows(replica.db.prepare('SELECT 1 FROM property_defs WHERE type_id LIKE ?'), 'builtin:%').filter(() => true)).toEqual([]);
    expect(allRows(replica.db.prepare("SELECT 1 FROM docs WHERE item_id = ?"), vault)).toEqual([]);
    expect(() => replica.db.prepare("INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES('v', 'secure-note', 'x', 't', 't')").run()).toThrow(/CHECK/);
  });
});

describe('reset', () => {
  it('clears every structure row and re-seeds the nine builtin types as migrated', () => {
    const { replica } = setup();
    const type = uuidv7(); const v1 = uuidv7();
    apply(replica, [E('item-type', 'builtin:task'), E('item-type', type), E('view', v1)], {
      itemTypes: [typeDef('builtin:task', { name: 'To-do', baseKind: 'task', builtin: true, revision: 5 }), typeDef(type)], views: [view(v1)],
    });
    replica.reset();
    expect(replica.listViews()).toEqual([]);
    expect(replica.listItemTypes().map((t) => [t.id, t.name, t.revision])).toEqual(BUILTIN_ITEM_TYPES.map((t) => [t.id, t.name, 1]));
    expect(replica.feedCursor()).toBe(0);
  });
});
