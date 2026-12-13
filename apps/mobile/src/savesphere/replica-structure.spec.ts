import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { SaveSphereItem, SaveSphereItemProperty, SaveSphereItemTypeDef, SaveSpherePropertyDef, SaveSphereSavedSearch, SaveSphereView } from '@dude-devtools/contracts/hub';
import { BUILTIN_ITEM_TYPES, itemPropertyKey } from '@dude-devtools/savesphere/structure';
import { migrateMobileDatabase } from '../storage/migrations';
import type { SqlConnection, SqlDatabase, SqlValue } from '../storage/sql';
import { loadCardPreview } from './editor-host/card-previews';
import { editorAccess } from './editor-host/access';
import { createMobileReplica, type MobileReplica } from './replica';
import { TYPE_LABELS } from './item-model';
import { createMobileReplicaHubPort } from './hub-port';
import type { HubClient } from '@dude-devtools/api-client';
import type { ReplicaFeedEntry } from './types';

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

const T0 = '2026-12-13T10:00:00.000Z';
const opened: NodeSql[] = [];
afterEach(async () => { for (const db of opened.splice(0)) { try { await db.close(); } catch { /* closed */ } } });
async function setup(): Promise<{ db: NodeSql; replica: MobileReplica }> {
  const db = new NodeSql(); opened.push(db); await migrateMobileDatabase(db);
  return { db, replica: createMobileReplica({ db, now: () => new Date(T0), newId: () => 'unused' }) };
}

/** Item and structure ids are UUIDv7-shaped on the wire; the feed layer ignores anything else. */
const uid = (n: number): string => `01890a5d-ac96-774b-bcce-b302099a80${n.toString(16).padStart(2, '0')}`;
const NOTE_ID = uid(1);
const TYPE_ID = uid(2);
const DEF_TEXT = uid(3);
const DEF_SELECT = uid(4);
const VIEW_ID = uid(5);
const SEARCH_ID = uid(6);
const DEF_FORMULA = uid(7);

const entry = (seq: number, entityKind: ReplicaFeedEntry['entityKind'], entityId: string, op: 'upsert' | 'delete' = 'upsert', revision = 1): ReplicaFeedEntry => ({ seq, entityKind, entityId, op, revision });
const page = (entries: ReplicaFeedEntry[]) => ({ entries, nextSeq: entries.at(-1)?.seq ?? 0, headSeq: entries.at(-1)?.seq ?? 0 });

const hubItem = (id: string, over: Partial<SaveSphereItem> = {}): SaveSphereItem => ({
  id, type: 'note', title: `Item ${id.slice(-2)}`, pinned: false, archived: false, needsReview: false, trashedAt: null, purgeEligible: false, revision: 1,
  createdAt: T0, updatedAt: T0, collectionIds: [], tags: [], deletedEdit: false, conflictOf: null, createdByDevice: null, ...over,
});
const version = { revision: 1, createdAt: T0, updatedAt: T0, deletedAt: null, needsReview: false, conflictOf: null };
const hubType = (over: Partial<SaveSphereItemTypeDef> = {}): SaveSphereItemTypeDef => ({
  id: TYPE_ID, name: 'Recipe', icon: 'note', baseKind: 'note', bodyTemplate: null, defaultNotebookId: null, builtin: false, position: 9, ...version, ...over,
});
const hubDef = (over: Partial<SaveSpherePropertyDef> = {}): SaveSpherePropertyDef => ({
  id: DEF_TEXT, typeId: TYPE_ID, name: 'Source', kind: 'text', config: {}, builtin: false, position: 0, ...version, ...over,
});
const hubValue = (over: Partial<SaveSphereItemProperty> = {}): SaveSphereItemProperty => ({ itemId: NOTE_ID, propertyId: DEF_TEXT, value: 'Grandma', base: null, revision: 1, updatedAt: T0, ...over });
const hubView = (over: Partial<SaveSphereView> = {}): SaveSphereView => ({
  id: VIEW_ID, name: 'Open tasks', kind: 'table', source: { kind: 'type', id: 'builtin:task' }, query: { text: 'x', sorts: [{ by: 'title' }] }, visibleProperties: [DEF_TEXT], pageSize: 25, position: 0, ...version, ...over,
});
const hubSearch = (over: Partial<SaveSphereSavedSearch> = {}): SaveSphereSavedSearch => ({ id: SEARCH_ID, name: 'Recent', query: { text: 'recent' }, smartCollectionOf: null, position: 0, ...version, ...over });

async function seed(replica: MobileReplica): Promise<void> {
  await replica.applyFeedPage(page([entry(1, 'item', NOTE_ID), entry(2, 'item-type', TYPE_ID), entry(3, 'property-def', DEF_TEXT)]), { items: [hubItem(NOTE_ID, { typeId: TYPE_ID })], itemTypes: [hubType()], propertyDefs: [hubDef()] });
}

describe('structure on the Android replica: the feed (Milestone 1006)', () => {
  it('names the structure entities a page needs fetched, the last row per entity deciding, and ignores a malformed id', async () => {
    const { replica } = await setup();
    const refs = await replica.feedRefs([
      entry(1, 'item-type', TYPE_ID), entry(2, 'property-def', DEF_TEXT), entry(3, 'view', VIEW_ID), entry(4, 'saved-search', SEARCH_ID),
      entry(5, 'item-property', itemPropertyKey(NOTE_ID, DEF_TEXT)), entry(6, 'item-property', itemPropertyKey(uid(9), DEF_TEXT)), entry(7, 'item-property', itemPropertyKey(uid(9), DEF_TEXT), 'delete'),
      entry(8, 'item-type', 'not an id'), entry(9, 'item-property', 'no-colon'), entry(10, 'view', 'x'),
    ]);
    expect(refs).toEqual([
      { kind: 'item-type', id: TYPE_ID }, { kind: 'property-def', id: DEF_TEXT }, { kind: 'view', id: VIEW_ID }, { kind: 'saved-search', id: SEARCH_ID }, { kind: 'item-property', id: itemPropertyKey(NOTE_ID, DEF_TEXT) },
    ]);
  });

  it('stores the five kinds, the item type id and the nine builtin types, and reads them back through the accessors', async () => {
    const { replica } = await setup();
    await seed(replica);
    await replica.applyFeedPage(
      page([entry(4, 'item-property', itemPropertyKey(NOTE_ID, DEF_TEXT)), entry(5, 'view', VIEW_ID), entry(6, 'saved-search', SEARCH_ID)]),
      { itemProperties: [hubValue({ base: 'Mum' })], views: [hubView()], savedSearches: [hubSearch({ smartCollectionOf: uid(20) })] },
    );
    expect((await replica.getItem(NOTE_ID))?.typeId).toBe(TYPE_ID);
    const types = await replica.listItemTypes();
    expect(types.map((t) => t.id)).toEqual([...BUILTIN_ITEM_TYPES.map((t) => t.id), TYPE_ID]);
    expect(types.at(-1)).toEqual(hubType());
    expect(await replica.listPropertyDefs(TYPE_ID)).toEqual([hubDef()]);
    expect(await replica.listPropertyDefs('builtin:task')).toEqual([]);
    expect(await replica.listItemProperties([NOTE_ID, uid(30)])).toEqual([{ itemId: NOTE_ID, propertyId: DEF_TEXT, value: 'Grandma', base: 'Mum', revision: 1, updatedAt: T0 }]);
    expect(await replica.listViews()).toEqual([hubView()]);
    expect(await replica.listSavedSearches()).toEqual([hubSearch({ smartCollectionOf: uid(20) })]);
  });

  it('round-trips every stored value kind through its typed column', async () => {
    const { replica, db } = await setup();
    await seed(replica);
    const defs: SaveSpherePropertyDef[] = [
      hubDef({ id: uid(40), name: 'N', kind: 'number' }), hubDef({ id: uid(41), name: 'C', kind: 'checkbox' }), hubDef({ id: uid(42), name: 'D', kind: 'date', config: { includeTime: false, timeZone: 'owner' } }),
      hubDef({ id: uid(43), name: 'S', kind: 'select', config: { options: [{ id: 'a', name: 'A', color: null }] } }), hubDef({ id: uid(44), name: 'M', kind: 'multi-select', config: { options: [{ id: 'a', name: 'A', color: null }] } }),
      hubDef({ id: uid(45), name: 'R', kind: 'relation', config: { targetTypeId: null } }), hubDef({ id: uid(46), name: 'U', kind: 'url' }),
    ];
    const values: SaveSphereItemProperty[] = [
      hubValue({ propertyId: uid(40), value: 4.5 }), hubValue({ propertyId: uid(41), value: false }), hubValue({ propertyId: uid(42), value: '2026-12-13' }), hubValue({ propertyId: uid(43), value: 'a' }),
      hubValue({ propertyId: uid(44), value: ['a'] }), hubValue({ propertyId: uid(45), value: [uid(1)] }), hubValue({ propertyId: uid(46), value: 'https://example.org' }),
    ];
    await replica.applyFeedPage(page([...defs.map((d, i) => entry(10 + i, 'property-def', d.id)), ...values.map((v, i) => entry(20 + i, 'item-property', itemPropertyKey(v.itemId, v.propertyId)))]), { propertyDefs: defs, itemProperties: values });
    const read = await replica.listItemProperties([NOTE_ID]);
    expect(read.map((r) => [r.propertyId, r.value])).toEqual(expect.arrayContaining(values.map((v) => [v.propertyId, v.value])));
    expect(read).toHaveLength(7);
    // exactly one typed column is set per row, and a checkbox false is a value, not an absence
    expect(await db.all('SELECT (value_text IS NOT NULL) + (value_number IS NOT NULL) + (value_bool IS NOT NULL) + (value_date IS NOT NULL) + (value_json IS NOT NULL) AS n FROM item_properties')).toEqual(Array.from({ length: 7 }, () => ({ n: 1 })));
  });

  it('never regresses a newer revision, for a definition, a view, a saved search, a type and a value', async () => {
    const { replica } = await setup();
    await seed(replica);
    await replica.applyFeedPage(page([entry(4, 'item-type', TYPE_ID, 'upsert', 3), entry(5, 'property-def', DEF_TEXT, 'upsert', 3), entry(6, 'item-property', itemPropertyKey(NOTE_ID, DEF_TEXT), 'upsert', 3), entry(7, 'view', VIEW_ID, 'upsert', 3), entry(8, 'saved-search', SEARCH_ID, 'upsert', 3)]), {
      itemTypes: [hubType({ name: 'Recipe v3', revision: 3 })], propertyDefs: [hubDef({ name: 'Source v3', revision: 3 })], itemProperties: [hubValue({ value: 'v3', revision: 3 })],
      views: [hubView({ name: 'v3', revision: 3 })], savedSearches: [hubSearch({ name: 'v3', revision: 3 })],
    });
    await replica.applyFeedPage(page([entry(9, 'item-type', TYPE_ID), entry(10, 'property-def', DEF_TEXT), entry(11, 'item-property', itemPropertyKey(NOTE_ID, DEF_TEXT)), entry(12, 'view', VIEW_ID), entry(13, 'saved-search', SEARCH_ID)]), {
      itemTypes: [hubType({ name: 'old' })], propertyDefs: [hubDef({ name: 'old' })], itemProperties: [hubValue({ value: 'old' })], views: [hubView({ name: 'old' })], savedSearches: [hubSearch({ name: 'old' })],
    });
    expect((await replica.listItemTypes()).at(-1)?.name).toBe('Recipe v3');
    expect((await replica.listPropertyDefs(TYPE_ID))[0].name).toBe('Source v3');
    expect((await replica.listItemProperties([NOTE_ID]))[0].value).toBe('v3');
    expect((await replica.listViews())[0].name).toBe('v3');
    expect((await replica.listSavedSearches())[0].name).toBe('v3');
    // a newer one still replaces
    await replica.applyFeedPage(page([entry(14, 'view', VIEW_ID, 'upsert', 4)]), { views: [hubView({ name: 'v4', revision: 4 })] });
    expect((await replica.listViews())[0].name).toBe('v4');
  });

  it('keeps a soft-deleted record (hidden by default), and a purge removes it with what hangs off it', async () => {
    const { replica } = await setup();
    await seed(replica);
    await replica.applyFeedPage(page([entry(4, 'item-property', itemPropertyKey(NOTE_ID, DEF_TEXT)), entry(5, 'view', VIEW_ID)]), { itemProperties: [hubValue()], views: [hubView()] });
    await replica.applyFeedPage(page([entry(6, 'view', VIEW_ID, 'upsert', 2)]), { views: [hubView({ revision: 2, deletedAt: T0 })] });
    expect(await replica.listViews()).toEqual([]);
    expect((await replica.listViews({ includeDeleted: true }))[0].deletedAt).toBe(T0);
    await replica.applyFeedPage(page([entry(7, 'view', VIEW_ID, 'delete', 2)]), {});
    expect(await replica.listViews({ includeDeleted: true })).toEqual([]);
    // a value cleared on the Hub
    await replica.applyFeedPage(page([entry(8, 'item-property', itemPropertyKey(NOTE_ID, DEF_TEXT), 'delete', 2)]), {});
    expect(await replica.listItemProperties([NOTE_ID])).toEqual([]);
    // a purge of a definition removes its values; a purge of the type removes its definitions; an item's purge removes its values
    await replica.applyFeedPage(page([entry(9, 'item-property', itemPropertyKey(NOTE_ID, DEF_TEXT), 'upsert', 3)]), { itemProperties: [hubValue({ revision: 3 })] });
    await replica.applyFeedPage(page([entry(10, 'item', NOTE_ID, 'delete')]), {});
    expect(await replica.listItemProperties([NOTE_ID])).toEqual([]);
    await seed2(replica);
    await replica.applyFeedPage(page([entry(30, 'property-def', DEF_TEXT, 'delete')]), {});
    expect(await replica.listItemProperties([NOTE_ID])).toEqual([]);
    expect(await replica.listPropertyDefs(TYPE_ID)).toEqual([]);
    await replica.applyFeedPage(page([entry(31, 'property-def', DEF_TEXT, 'upsert', 5)]), { propertyDefs: [hubDef({ revision: 5 })] });
    expect(await replica.listPropertyDefs(TYPE_ID)).toHaveLength(1);
    await replica.applyFeedPage(page([entry(32, 'item-type', TYPE_ID, 'delete')]), {});
    expect(await replica.listPropertyDefs(TYPE_ID)).toEqual([]);
    expect((await replica.listItemTypes()).map((t) => t.id)).toEqual(BUILTIN_ITEM_TYPES.map((t) => t.id));
  });

  async function seed2(replica: MobileReplica): Promise<void> {
    await replica.applyFeedPage(page([entry(20, 'item', NOTE_ID, 'upsert', 4), entry(21, 'property-def', DEF_TEXT, 'upsert', 4), entry(22, 'item-property', itemPropertyKey(NOTE_ID, DEF_TEXT), 'upsert', 4)]), {
      items: [hubItem(NOTE_ID, { revision: 4 })], propertyDefs: [hubDef({ revision: 4 })], itemProperties: [hubValue({ revision: 4 })],
    });
    expect(await replica.listItemProperties([NOTE_ID])).toHaveLength(1);
  }

  it('never removes a seeded builtin type or a builtin definition, and applies an owner edit of a builtin type', async () => {
    const { replica } = await setup();
    await replica.applyFeedPage(page([entry(1, 'item-type', 'builtin:task', 'delete'), entry(2, 'property-def', 'builtin:task:status', 'upsert', 1)]), {
      propertyDefs: [hubDef({ id: 'builtin:task:status', typeId: 'builtin:task', name: 'Status', builtin: true, kind: 'select', config: { options: [{ id: 'todo', name: 'To do', color: null }] } })],
    });
    expect((await replica.listItemTypes()).map((t) => t.id)).toEqual(BUILTIN_ITEM_TYPES.map((t) => t.id));
    await replica.applyFeedPage(page([entry(3, 'property-def', 'builtin:task:status', 'delete')]), {});
    expect(await replica.listPropertyDefs('builtin:task')).toHaveLength(1);
    await replica.applyFeedPage(page([entry(4, 'item-type', 'builtin:task', 'upsert', 2)]), { itemTypes: [hubType({ id: 'builtin:task', name: 'Task', baseKind: 'task', builtin: true, bodyTemplate: '- [ ] ', revision: 2 })] });
    expect((await replica.listItemTypes()).find((t) => t.id === 'builtin:task')).toMatchObject({ revision: 2, bodyTemplate: '- [ ] ', builtin: true });
  });

  it('ignores malformed entities safely: the page, its cursor and the other entities still apply', async () => {
    const { replica, db } = await setup();
    const bad = [
      hubType({ id: uid(50), baseKind: 'task' }), // an owner type is base kind note
      hubType({ id: uid(51), name: '' }), hubType({ id: uid(52), builtin: true }), hubType({ id: uid(53), revision: 0 }), hubType({ id: 'not an id' }),
    ];
    const good = hubType({ id: uid(54), name: 'Good' });
    await replica.applyFeedPage(page([...[...bad, good].map((t, i) => entry(i + 1, 'item-type', t.id))]), { itemTypes: [...bad, good] });
    expect((await replica.listItemTypes()).filter((t) => !t.builtin).map((t) => t.id)).toEqual([good.id]);
    await replica.applyFeedPage(page([entry(10, 'property-def', uid(60)), entry(11, 'property-def', uid(61)), entry(12, 'property-def', uid(62)), entry(13, 'property-def', uid(63))]), {
      propertyDefs: [
        hubDef({ id: uid(60), kind: 'select', config: { options: [{ id: 'a', name: 'A', color: null }, { id: 'a', name: 'B', color: null }] } as never }), // duplicate option ids
        hubDef({ id: uid(61), kind: 'bogus' as never }), hubDef({ id: uid(62), config: { extra: 1 } as never }), hubDef({ id: uid(63), name: 'Fine' }),
      ],
    });
    expect((await replica.listPropertyDefs(TYPE_ID)).map((d) => d.id)).toEqual([uid(63)]);
    await replica.applyFeedPage(page([entry(20, 'view', uid(70)), entry(21, 'view', uid(71)), entry(22, 'saved-search', uid(72))]), {
      views: [hubView({ id: uid(70), pageSize: 999 }), hubView({ id: uid(71), kind: 'map' as never })], savedSearches: [hubSearch({ id: uid(72), name: '   ' })],
    });
    expect(await replica.listViews()).toEqual([]);
    expect(await replica.listSavedSearches()).toEqual([]);
    expect(await replica.feedCursor()).toBe(22);
    expect(await db.first('SELECT COUNT(*) AS n FROM item_types')).toEqual({ n: 10 });
  });

  it('refuses a value with no definition here, for a computed kind, for an item this replica does not hold, or of the wrong shape, and stores a valid one', async () => {
    const { replica } = await setup();
    await seed(replica);
    await replica.applyFeedPage(page([entry(4, 'property-def', DEF_FORMULA)]), { propertyDefs: [hubDef({ id: DEF_FORMULA, name: 'F', kind: 'formula', config: { source: '1+1' } })] });
    expect(await replica.listPropertyDefs(TYPE_ID)).toHaveLength(2);
    const keys = [
      hubValue({ propertyId: DEF_FORMULA, value: 'x' }), hubValue({ propertyId: uid(80), value: 'x' }), hubValue({ itemId: uid(81), value: 'x' }), hubValue({ value: 12 as never }), hubValue({ value: 'ok', revision: 1 }),
    ];
    await replica.applyFeedPage(page(keys.map((v, i) => entry(10 + i, 'item-property', itemPropertyKey(v.itemId, v.propertyId)))), { itemProperties: keys });
    expect((await replica.listItemProperties([NOTE_ID, uid(81)])).map((r) => [r.propertyId, r.value])).toEqual([[DEF_TEXT, 'ok']]);
  });

  it('drops the values of a definition whose kind changed (their typed column would be unreadable)', async () => {
    const { replica } = await setup();
    await seed(replica);
    await replica.applyFeedPage(page([entry(4, 'item-property', itemPropertyKey(NOTE_ID, DEF_TEXT))]), { itemProperties: [hubValue()] });
    await replica.applyFeedPage(page([entry(5, 'property-def', DEF_TEXT, 'upsert', 2)]), { propertyDefs: [hubDef({ kind: 'number', revision: 2 })] });
    expect(await replica.listItemProperties([NOTE_ID])).toEqual([]);
  });

  it('replays harmlessly: entries at or below the cursor are skipped and a repeated page changes nothing', async () => {
    const { replica } = await setup();
    await seed(replica);
    const again = await replica.applyFeedPage(page([entry(2, 'item-type', TYPE_ID)]), { itemTypes: [hubType({ name: 'Replay' })] });
    expect(again.applied).toBe(0);
    expect((await replica.listItemTypes()).at(-1)?.name).toBe('Recipe');
  });

  it('reset wipes every structure row and re-seeds exactly the nine builtin types', async () => {
    const { replica, db } = await setup();
    await seed(replica);
    await replica.applyFeedPage(page([entry(4, 'view', VIEW_ID), entry(5, 'saved-search', SEARCH_ID)]), { views: [hubView()], savedSearches: [hubSearch()] });
    await replica.reset({ discardPending: true });
    expect((await replica.listItemTypes()).map((t) => t.id)).toEqual(BUILTIN_ITEM_TYPES.map((t) => t.id));
    for (const table of ['property_defs', 'item_properties', 'views', 'saved_searches']) expect(await db.first(`SELECT COUNT(*) AS n FROM ${table}`)).toEqual({ n: 0 });
  });
});

describe('the five new item kinds on the Android replica behave like a note', () => {
  const KINDS = ['task', 'journal', 'flashcard', 'person', 'event'] as const;

  it('stores them with a title index, lists and filters them by type, counts them as notes and labels them', async () => {
    const { replica } = await setup();
    const items = KINDS.map((type, i) => hubItem(uid(100 + i), { type, title: `Findable ${type}` }));
    await replica.applyFeedPage(page(items.map((it, i) => entry(i + 1, 'item', it.id))), { items });
    for (const [i, type] of KINDS.entries()) {
      expect((await replica.getItem(uid(100 + i)))?.type).toBe(type);
      expect((await replica.listItems({ type })).map((it) => it.id)).toEqual([uid(100 + i)]);
      expect(TYPE_LABELS[type]).toBe(type[0].toUpperCase() + type.slice(1));
    }
    expect((await replica.search('findable')).results).toHaveLength(5);
    expect((await replica.counts()).notes).toBe(5);
    await expect(replica.listItems({ type: 'credential' as never })).rejects.toThrow(/exist on a replica/);
  });

  it('keeps their note body: a document row, the pull plan, and the editor and card access a note has', async () => {
    const { replica } = await setup();
    const items = KINDS.map((type, i) => hubItem(uid(100 + i), { type }));
    await replica.applyFeedPage(page([...items.map((it, i) => entry(i + 1, 'item', it.id)), ...items.map((it, i) => entry(10 + i, 'doc', it.id, 'upsert', 2))]), { items });
    const plan = await replica.planDocPulls();
    expect(plan.pull.map((p) => [p.itemId, p.kind])).toEqual(items.map((it) => [it.id, 'note-body']));
    for (const it of items) {
      expect(await replica.materializeDoc(it.id)).toMatchObject({ itemId: it.id, kind: 'note-body' });
      expect(editorAccess({ type: it.type as never, trashedAt: null, syncState: 'synced' }, { snapshot: null })).toEqual({ editable: true, reason: null });
      expect(editorAccess({ type: it.type as never, trashedAt: null, syncState: 'synced' }, { snapshot: null }, 'canvas')).toEqual({ editable: false, reason: 'not-a-canvas' });
    }
    const unseen = await setup();
    const t = hubItem(uid(120), { type: 'task' });
    await unseen.replica.applyFeedPage(page([entry(1, 'item', t.id)]), { items: [t] });
    expect((await unseen.replica.planDocPulls()).snapshot).toEqual([{ itemId: t.id, docId: `note-body:${t.id}`, kind: 'note-body' }]);
  });

  it('answers a card preview as a note: the bridge knows four types, so the five read as note', async () => {
    const { replica } = await setup();
    const t = hubItem(uid(121), { type: 'person', title: 'Ada' });
    await replica.applyFeedPage(page([entry(1, 'item', t.id)]), { items: [t] });
    const answer = await loadCardPreview({ replica: { getItem: (id) => replica.getItem(id), listPassages: (id) => replica.listPassages(id), onChange: (l) => replica.onChange(l) } }, t.id);
    expect(answer).toMatchObject({ state: 'ready', itemType: 'note', title: 'Ada' });
  });

  it('removes the structure values of a purged item, and removes nothing of another', async () => {
    const { replica } = await setup();
    await seed(replica);
    const other = hubItem(uid(122));
    await replica.applyFeedPage(page([entry(4, 'item', other.id), entry(5, 'item-property', itemPropertyKey(NOTE_ID, DEF_TEXT)), entry(6, 'item-property', itemPropertyKey(other.id, DEF_TEXT))]), {
      items: [other], itemProperties: [hubValue(), hubValue({ itemId: other.id, value: 'kept' })],
    });
    await replica.applyFeedPage(page([entry(7, 'item', NOTE_ID, 'delete')]), {});
    expect((await replica.listItemProperties([NOTE_ID, other.id])).map((r) => [r.itemId, r.value])).toEqual([[other.id, 'kept']]);
  });
});

describe('the vault is never in the Android replica structure (PD-176, PD-264)', () => {
  it('refuses a vault-typed item, with or without a type id, and stores no value for it', async () => {
    const { replica, db } = await setup();
    await seed(replica);
    for (const [i, type] of (['secure-note', 'credential', 'id-record'] as const).entries()) {
      const vaultId = uid(130 + i);
      const out = await replica.applyFeedPage(page([entry(10 + i * 2, 'item', vaultId), entry(11 + i * 2, 'item-property', itemPropertyKey(vaultId, DEF_TEXT))]), {
        items: [hubItem(vaultId, { type, typeId: TYPE_ID })], itemProperties: [hubValue({ itemId: vaultId, value: 'secret' })],
      });
      expect(out.refusedVault).toBe(1);
      expect(await replica.getItem(vaultId)).toBeNull();
    }
    expect(await db.first('SELECT COUNT(*) AS n FROM item_properties')).toEqual({ n: 0 });
    expect(await db.first("SELECT COUNT(*) AS n FROM items WHERE type NOT IN ('note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event')")).toEqual({ n: 0 });
    // the table itself cannot hold one either
    await expect(db.run("INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES('v', 'credential', 't', 'a', 'a')")).rejects.toThrow(/CHECK/);
    // and a vault type is never a built-in type row
    expect((await replica.listItemTypes()).some((t) => ['secure-note', 'credential', 'id-record'].includes(t.baseKind))).toBe(false);
  });

  it('keeps a type id only on a note: a typed item of another kind is stored as the built-in type, a malformed id as none', async () => {
    const { replica } = await setup();
    const task = hubItem(uid(140), { type: 'task', typeId: TYPE_ID });
    const junk = hubItem(uid(141), { typeId: 'junk id' });
    const typed = hubItem(uid(142), { typeId: TYPE_ID });
    const builtin = hubItem(uid(143), { typeId: null });
    await replica.applyFeedPage(page([task, junk, typed, builtin].map((it, i) => entry(i + 1, 'item', it.id))), { items: [task, junk, typed, builtin] });
    expect(await Promise.all([task, junk, typed, builtin].map(async (it) => (await replica.getItem(it.id))?.typeId))).toEqual([null, null, TYPE_ID, null]);
  });
});

describe('the Hub port and the structure kinds', () => {
  const portWith = (calls: unknown[][]) => createMobileReplicaHubPort({
    withToken: (fn) => fn(new Proxy({}, { get: () => async (...args: unknown[]) => { calls.push(args); return { items: [], collections: [], tags: [], links: [], attachments: [], missing: [] }; } }) as unknown as HubClient, 'tok'),
  });

  it('does not send a structure reference to a Hub whose entity contract does not list it yet, and sends the rest', async () => {
    const calls: unknown[][] = [];
    const port = portWith(calls);
    expect(await port.readEntities([{ kind: 'item-type', id: TYPE_ID }, { kind: 'item-property', id: itemPropertyKey(NOTE_ID, DEF_TEXT) }])).toEqual({});
    expect(calls).toEqual([]);
    await port.readEntities([{ kind: 'view', id: VIEW_ID }, { kind: 'item', id: NOTE_ID }]);
    expect(calls).toEqual([['tok', [{ kind: 'item', id: NOTE_ID }]]]);
  });
});
