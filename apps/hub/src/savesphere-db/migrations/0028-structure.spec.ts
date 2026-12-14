import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checksumOf, getMeta } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { BUILTIN_ITEM_TYPES, BUILTIN_ITEM_TYPE_SEEDED_AT, ITEM_BASE_KINDS, PROPERTY_DEF_KINDS, VIEW_KINDS, noteBodyDocId, propertyValueColumns } from '@dude-devtools/savesphere';
import { hubPaths } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../open.js';
import { SAVESPHERE_MIGRATIONS } from './index.js';
import { saveSphereMigration0028 } from './0028-structure.js';

const T = '2026-12-13T00:00:00.000Z';
const T2 = '2026-12-13T01:00:00.000Z';
const SHA = 'a'.repeat(64);
const ITEM = '01890000-0000-7000-8000-000000000001';
const TYPE = '01890000-0000-7000-8000-0000000000a1';
const PROP = '01890000-0000-7000-8000-0000000000b1';

function openReady(migrations = SAVESPHERE_MIGRATIONS, dir = mkdtempSync(path.join(os.tmpdir(), 'ss-0028-'))): { db: Db; close: () => void; dir: string } {
  const opened = openSaveSphereDb(hubPaths(dir), { migrations });
  if (opened.status !== 'ready') throw new Error('expected ready');
  return { db: opened.store.db, close: () => opened.store.close(), dir };
}
const count = (db: Db, table: string): number => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const names = (db: Db, type: 'index' | 'trigger', table: string): string[] =>
  (db.prepare('SELECT name FROM sqlite_master WHERE type = ? AND tbl_name = ? AND name NOT LIKE ? ORDER BY name').all(type, table, 'sqlite_autoindex%') as Array<{ name: string }>).map((r) => r.name);
const columns = (db: Db, table: string): string[] => (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
const titleHits = (db: Db, term: string): string[] =>
  (db.prepare('SELECT i.id AS id FROM items_fts JOIN items i ON i.rowid = items_fts.rowid WHERE items_fts MATCH ? ORDER BY i.id').all(term) as Array<{ id: string }>).map((r) => r.id);

/** Seeds a version-27 store: items of every live type, a document with a log and history, passages, an attachment and the item children. */
function seed(db: Db): void {
  const item = db.prepare('INSERT INTO items(id, type, title, pinned, revision, created_at, updated_at, conflict_of, inbox_at, inbox_reason, source_meta) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  item.run('a', 'note', 'Tide tables', 1, 3, T, T2, null, null, null, null);
  item.run('f', 'file', 'Harbour chart', 0, 1, T, T, null, T2, 'capture', '{"k":1}');
  item.run('b', 'bookmark', 'Marina site', 0, 1, T, T, null, null, null, null);
  item.run('c', 'canvas', 'Reef sketch', 0, 1, T, T, null, null, null, null);
  item.run('copy', 'note', 'Tide tables (conflict)', 0, 1, T, T2, 'a', T2, 'needs-review', null);
  db.prepare("INSERT INTO tags(id, name, created_at) VALUES('t1', 'Tides', ?)").run(T);
  db.prepare("INSERT INTO item_tags(item_id, tag_id, added_at) VALUES('a', 't1', ?)").run(T);
  db.prepare("INSERT INTO collections(id, name, created_at, updated_at) VALUES('col1', 'Sailing', ?, ?)").run(T, T);
  db.prepare("INSERT INTO collection_members(item_id, collection_id, added_at) VALUES('a', 'col1', ?)").run(T);
  db.prepare("INSERT INTO links(id, from_item_id, to_item_id, kind, source, created_at) VALUES('l1', 'a', 'f', 'related', 'manual', ?)").run(T);
  db.prepare("INSERT INTO doc_state(doc_id, item_id, kind, state, state_bytes, last_seq, last_edit_at, snapshotted_seq, materialized_seq, updated_at) VALUES(?, 'a', 'note-body', x'0102', 2, 2, ?, 1, 2, ?)").run(noteBodyDocId('a'), T2, T2);
  db.prepare("INSERT INTO doc_updates(doc_id, item_id, seq, update_bytes, bytes, origin, device_id, at) VALUES(?, 'a', 1, x'01', 1, 'client', 'dev-1', ?)").run(noteBodyDocId('a'), T);
  db.prepare("INSERT INTO doc_snapshots(id, doc_id, item_id, seq, state, bytes, kind, label, created_at) VALUES('s1', ?, 'a', 1, x'01', 1, 'named', 'Before', ?)").run(noteBodyDocId('a'), T);
  db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES('a', 0, 'b0', 'paragraph', 'low water at dawn', 'h')").run();
  db.prepare("INSERT INTO blobs(sha256, size, created_at) VALUES(?, 3, ?)").run(SHA, T);
  db.prepare("INSERT INTO attachments(id, item_id, blob_sha256, name, media_type, size, role, created_at) VALUES('at1', 'f', ?, 'chart.pdf', 'application/pdf', 3, 'original', ?)").run(SHA, T);
  db.prepare("INSERT INTO change_feed(entity_kind, entity_id, op, revision, at) VALUES('item', 'a', 'upsert', 3, ?)").run(T);
}

describe('savesphere.db migration 0028 structure', () => {
  it('is registered twenty-eighth and floors the reader at 28', () => {
    expect(SAVESPHERE_MIGRATIONS[27]).toBe(saveSphereMigration0028);
    expect(saveSphereMigration0028).toMatchObject({ version: 28, name: 'structure', minReaderVersion: 28, foreignKeysOff: true });
    expect(checksumOf(saveSphereMigration0028)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('upgrades a store at version 27 and an older Hub refuses the upgraded database', () => {
    const before = openReady(SAVESPHERE_MIGRATIONS.slice(0, 27));
    expect(getMeta(before.db, 'schema_version')).toBe('27');
    before.close();
    const after = openReady(SAVESPHERE_MIGRATIONS.slice(0, 28), before.dir);
    expect(getMeta(after.db, 'schema_version')).toBe('28');
    expect(getMeta(after.db, 'min_reader_version')).toBe('28');
    after.close();
    expect(openSaveSphereDb(hubPaths(before.dir), { migrations: SAVESPHERE_MIGRATIONS.slice(0, 27) }).status).toBe('incompatible');
  });

  it('is idempotent: reopening a migrated store runs nothing and keeps every row', () => {
    const first = openReady();
    first.db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('t', 'task', 'Pay rent', ?, ?)").run(T, T);
    first.close();
    const again = openReady(SAVESPHERE_MIGRATIONS, first.dir);
    expect(getMeta(again.db, 'schema_version')).toBe(String(SAVESPHERE_MIGRATIONS.length)); // the latest version (later migrations add on top of 28)
    expect(count(again.db, 'item_types')).toBe(9);
    expect(count(again.db, 'items')).toBe(1);
    again.close();
  });

  it('keeps every item row, index, trigger and title hit, and adds exactly the type_id column', () => {
    const before = openReady(SAVESPHERE_MIGRATIONS.slice(0, 27));
    seed(before.db);
    const columnsBefore = columns(before.db, 'items');
    const rowsBefore = before.db.prepare(`SELECT rowid, ${columnsBefore.join(', ')} FROM items ORDER BY rowid`).all();
    const indexesBefore = names(before.db, 'index', 'items');
    const triggersBefore = names(before.db, 'trigger', 'items');
    const revisionsBefore = before.db.prepare('SELECT * FROM item_revisions ORDER BY item_id, revision').all();
    const feedBefore = before.db.prepare('SELECT * FROM change_feed ORDER BY seq').all();
    expect(titleHits(before.db, 'tide')).toEqual(['a', 'copy']);
    before.close();

    const { db, close } = openReady(SAVESPHERE_MIGRATIONS.slice(0, 28), before.dir);
    expect(columns(db, 'items')).toEqual([columnsBefore[0], columnsBefore[1], 'type_id', ...columnsBefore.slice(2)]);
    expect(db.prepare(`SELECT rowid, ${columnsBefore.join(', ')} FROM items ORDER BY rowid`).all()).toEqual(rowsBefore);
    expect(db.prepare('SELECT COUNT(*) AS n FROM items WHERE type_id IS NOT NULL').get()).toEqual({ n: 0 }); // every existing item keeps the built-in type of its base kind
    expect(names(db, 'index', 'items')).toEqual([...indexesBefore, 'idx_items_type_id'].sort());
    expect(names(db, 'trigger', 'items')).toEqual(triggersBefore);
    expect(db.prepare('SELECT * FROM item_revisions ORDER BY item_id, revision').all()).toEqual(revisionsBefore);
    expect(titleHits(db, 'tide')).toEqual(['a', 'copy']);
    expect(titleHits(db, 'harbour')).toEqual(['f']);
    expect(titleHits(db, 'reef')).toEqual(['c']);
    expect(count(db, 'item_tags')).toBe(1);
    expect(count(db, 'collection_members')).toBe(1);
    expect(count(db, 'links')).toBe(1);
    expect(count(db, 'attachments')).toBe(1);
    expect(count(db, 'doc_state')).toBe(1);
    expect(count(db, 'doc_updates')).toBe(1);
    expect(count(db, 'doc_snapshots')).toBe(1);
    expect(count(db, 'doc_blocks')).toBe(1);
    expect(db.prepare('SELECT * FROM change_feed ORDER BY seq').all()).toEqual(feedBefore); // the seed writes nothing to the feed
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
    expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    // The rebuilt table's children still cascade by name.
    db.prepare("DELETE FROM items WHERE id = 'a'").run();
    expect(count(db, 'item_tags')).toBe(0);
    expect(count(db, 'doc_state')).toBe(0);
    close();
  });

  it('seeds the nine built-in types identically, once, outside the change feed', () => {
    const { db, close } = openReady();
    const rows = db.prepare('SELECT id, name, icon, base_kind, body_template, default_notebook_id, builtin, position, revision, created_at, updated_at, deleted_at, needs_review, conflict_of FROM item_types ORDER BY position').all();
    expect(rows).toEqual(BUILTIN_ITEM_TYPES.map((type) => ({
      id: type.id, name: type.name, icon: type.icon, base_kind: type.baseKind, body_template: null, default_notebook_id: null, builtin: 1, position: type.position, revision: 1,
      created_at: BUILTIN_ITEM_TYPE_SEEDED_AT, updated_at: BUILTIN_ITEM_TYPE_SEEDED_AT, deleted_at: null, needs_review: 0, conflict_of: null,
    })));
    expect(rows.map((row) => (row as { base_kind: string }).base_kind)).toEqual([...ITEM_BASE_KINDS]);
    expect(count(db, 'property_defs')).toBe(0); // Milestone 1009 seeds the built-in properties
    expect(count(db, 'views')).toBe(0);
    expect(count(db, 'saved_searches')).toBe(0);
    expect(count(db, 'item_properties')).toBe(0);
    expect(count(db, 'change_feed')).toBe(0);
    expect(count(db, 'tombstones')).toBe(0);
    close();
  });

  it('admits the five new kinds and refuses others, indexes their titles, and keeps type_id to note rows', () => {
    const { db, close } = openReady();
    const item = (id: string, type: string, typeId: string | null = null): void => { db.prepare('INSERT INTO items(id, type, type_id, title, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?)').run(id, type, typeId, `Lighthouse ${id}`, T, T); };
    for (const kind of ['task', 'journal', 'flashcard', 'person', 'event']) expect(() => item(`k-${kind}`, kind), kind).not.toThrow();
    expect(titleHits(db, 'lighthouse')).toHaveLength(5);
    expect(db.prepare("SELECT COUNT(*) AS n FROM item_revisions WHERE item_id = 'k-task'").get()).toEqual({ n: 1 });
    for (const bad of ['secure-note', 'credential', 'id-record', 'folder', 'owner-type']) expect(() => item(`x-${bad}`, bad), bad).toThrow();
    db.prepare("INSERT INTO item_types(id, name, base_kind, created_at, updated_at) VALUES(?, 'Meeting', 'note', ?, ?)").run(TYPE, T, T);
    expect(() => item('own', 'note', TYPE)).not.toThrow();
    expect(() => item('own-builtin', 'note', 'builtin:note')).not.toThrow();
    expect(() => item('own-task', 'task', TYPE)).toThrow(); // owner types are base kind note: only a note carries a type_id
    expect(() => item('own-file', 'file', 'builtin:file')).toThrow();
    expect(() => item('own-missing', 'note', 'nope')).toThrow(); // a real type row
    expect(() => db.prepare("DELETE FROM item_types WHERE id = ?").run(TYPE)).toThrow(); // RESTRICT: a type with items is not removed
    close();
  });

  it('enforces the type rules: built-ins stable, owner types base kind note, names unique case-insensitively', () => {
    const { db, close } = openReady();
    const type = (id: string, name: string, kind = 'note', extra = ''): void => { db.prepare(`INSERT INTO item_types(id, name, base_kind, created_at, updated_at${extra ? ', ' + extra.split('=')[0] : ''}) VALUES(?, ?, ?, ?, ?${extra ? ', ' + extra.split('=')[1] : ''})`).run(id, name, kind, T, T); };
    expect(() => type(TYPE, 'Meeting')).not.toThrow();
    expect(() => type('01890000-0000-7000-8000-0000000000a2', 'meeting')).toThrow(); // case-insensitive name
    expect(() => type('01890000-0000-7000-8000-0000000000a3', 'TASK')).toThrow(); // collides with the built-in
    expect(() => type('01890000-0000-7000-8000-0000000000a4', 'Spec', 'task')).toThrow(); // an owner type is base kind note
    expect(() => type('builtin:custom', 'Custom')).toThrow(); // builtin: IDs are seeded only
    expect(() => db.prepare("UPDATE item_types SET deleted_at = ? WHERE id = 'builtin:task'").run(T)).toThrow(); // a built-in is never deleted
    expect(() => db.prepare("UPDATE item_types SET name = 'Duty', body_template = '# Do', updated_at = ?, revision = 2 WHERE id = 'builtin:task'").run(T2)).not.toThrow(); // but it can be edited
    // A soft-deleted type frees its name; a conflict copy may share it.
    db.prepare('UPDATE item_types SET deleted_at = ? WHERE id = ?').run(T2, TYPE);
    expect(() => type('01890000-0000-7000-8000-0000000000a5', 'Meeting')).not.toThrow();
    expect(() => db.prepare("INSERT INTO item_types(id, name, base_kind, created_at, updated_at, needs_review, conflict_of) VALUES('01890000-0000-7000-8000-0000000000a6', 'Meeting', 'note', ?, ?, 1, '01890000-0000-7000-8000-0000000000a5')").run(T, T)).not.toThrow();
    expect(() => db.prepare("INSERT INTO item_types(id, name, base_kind, created_at, updated_at, conflict_of) VALUES('01890000-0000-7000-8000-0000000000a7', 'Self', 'note', ?, ?, '01890000-0000-7000-8000-0000000000a7')").run(T, T)).toThrow();
    close();
  });

  it('stores a property definition of every kind, unique by name within its type, and cascades from the type', () => {
    const { db, close } = openReady();
    db.prepare("INSERT INTO item_types(id, name, base_kind, created_at, updated_at) VALUES(?, 'Meeting', 'note', ?, ?)").run(TYPE, T, T);
    const def = (id: string, typeId: string, name: string, kind: string, config = '{}'): void => { db.prepare('INSERT INTO property_defs(id, type_id, name, kind, config, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)').run(id, typeId, name, kind, config, T, T); };
    PROPERTY_DEF_KINDS.forEach((kind, i) => expect(() => def(`p${i}`, TYPE, `Prop ${kind}`, kind), kind).not.toThrow());
    expect(() => def('pX', TYPE, 'prop TEXT', 'text')).toThrow(); // unique in the type, case-insensitively
    expect(() => def('pY', 'builtin:task', 'Prop text', 'text')).not.toThrow(); // another type may reuse the name
    expect(() => def('pZ', TYPE, 'Other', 'matrix')).toThrow();
    expect(() => def('pW', TYPE, 'Other', 'text', '[]')).toThrow(); // config is a JSON object
    expect(() => def('pV', TYPE, 'Other', 'text', '{bad')).toThrow();
    expect(() => def('pU', 'no-such-type', 'Other', 'text')).toThrow();
    expect(db.prepare('SELECT id FROM property_defs WHERE type_id = ? AND deleted_at IS NULL ORDER BY position, id').all(TYPE)).toHaveLength(PROPERTY_DEF_KINDS.length);
    db.prepare('DELETE FROM item_types WHERE id = ?').run(TYPE);
    expect(db.prepare('SELECT COUNT(*) AS n FROM property_defs WHERE type_id = ?').get(TYPE)).toEqual({ n: 0 });
    close();
  });

  it('stores one typed value per (item, property), keyed by property ID, never by name, and refuses a computed value', () => {
    const { db, close } = openReady();
    db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, 'task', 'Pay rent', ?, ?)").run(ITEM, T, T);
    const def = (id: string, kind: string): void => { db.prepare("INSERT INTO property_defs(id, type_id, name, kind, created_at, updated_at) VALUES(?, 'builtin:task', ?, ?, ?, ?)").run(id, `N ${id}`, kind, T, T); };
    for (const kind of PROPERTY_DEF_KINDS) def(`d-${kind}`, kind);
    const put = (propertyId: string, kind: Parameters<typeof propertyValueColumns>[0], value: Parameters<typeof propertyValueColumns>[1]): void => {
      const c = propertyValueColumns(kind, value);
      db.prepare('INSERT INTO item_properties(item_id, property_id, value_text, value_number, value_bool, value_date, value_json, base, revision, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, 1, ?)')
        .run(ITEM, propertyId, c.valueText, c.valueNumber, c.valueBool, c.valueDate, c.valueJson, JSON.stringify(value), T);
    };
    put('d-text', 'text', 'hello');
    put('d-url', 'url', 'https://example.com');
    put('d-number', 'number', 4.5);
    put('d-checkbox', 'checkbox', true);
    put('d-date', 'date', '2026-12-13');
    put('d-select', 'select', 'todo');
    put('d-multi-select', 'multi-select', ['a', 'b']);
    put('d-relation', 'relation', [ITEM]);
    expect(count(db, 'item_properties')).toBe(8);
    expect(() => put('d-text', 'text', 'again')).toThrow(); // one row per (item, property)
    expect(() => put('d-formula', 'text', 'x')).toThrow(/computed/); // a formula value is derived, never stored
    expect(() => put('d-rollup', 'number', 1)).toThrow(/computed/);
    expect(() => put('Status', 'text', 'x')).toThrow(); // a name is not a property ID: the definition must exist
    expect(db.prepare("SELECT value_bool, base FROM item_properties WHERE property_id = 'd-checkbox'").get()).toEqual({ value_bool: 1, base: 'true' });
    const raw = (sql: string, ...args: unknown[]): void => { db.prepare(sql).run(...(args as never[])); };
    expect(() => raw("INSERT INTO item_properties(item_id, property_id, updated_at) VALUES(?, 'd-number', ?)", ITEM, T)).toThrow(); // exactly one value column
    expect(() => raw("INSERT INTO item_properties(item_id, property_id, value_text, value_number, updated_at) VALUES(?, 'd-number', 'a', 1, ?)", ITEM, T)).toThrow();
    expect(() => raw("INSERT INTO item_properties(item_id, property_id, value_text, updated_at) VALUES(?, 'd-number', ?, ?)", ITEM, 'x'.repeat(10_001), T)).toThrow(); // 10,000 characters
    expect(() => raw("INSERT INTO item_properties(item_id, property_id, value_json, updated_at) VALUES(?, 'd-number', '{bad', ?)", ITEM, T)).toThrow();
    expect(() => raw("INSERT INTO item_properties(item_id, property_id, value_bool, updated_at) VALUES(?, 'd-number', 2, ?)", ITEM, T)).toThrow();
    // Indexed by property and value.
    expect(db.prepare("SELECT item_id FROM item_properties WHERE property_id = 'd-number' AND value_number > 4").all()).toEqual([{ item_id: ITEM }]);
    const plan = db.prepare("EXPLAIN QUERY PLAN SELECT item_id FROM item_properties WHERE property_id = 'd-text' AND value_text = 'hello'").all() as Array<{ detail: string }>;
    expect(plan.map((row) => row.detail).join(' ')).toContain('idx_item_properties_text');
    // The value follows its item and its definition.
    db.prepare("DELETE FROM property_defs WHERE id = 'd-text'").run();
    expect(db.prepare("SELECT COUNT(*) AS n FROM item_properties WHERE property_id = 'd-text'").get()).toEqual({ n: 0 });
    db.prepare('DELETE FROM items WHERE id = ?').run(ITEM);
    expect(count(db, 'item_properties')).toBe(0);
    close();
  });

  it('stores views and saved searches with bounds, and a smart collection goes with its collection', () => {
    const { db, close } = openReady();
    const view = (id: string, kind: string, extra: { source?: string; visible?: string; pageSize?: number } = {}): void => {
      db.prepare('INSERT INTO views(id, name, kind, source, visible_properties, page_size, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, `View ${id}`, kind, extra.source ?? '{"kind":"all"}', extra.visible ?? '[]', extra.pageSize ?? 50, T, T);
    };
    for (const kind of VIEW_KINDS) expect(() => view(`v-${kind}`, kind), kind).not.toThrow();
    expect(() => view('v-bad', 'timeline')).toThrow();
    expect(() => view('v-size', 'list', { pageSize: 201 })).toThrow();
    expect(() => view('v-zero', 'list', { pageSize: 0 })).toThrow();
    expect(() => view('v-src', 'list', { source: '[]' })).toThrow();
    expect(() => view('v-vis', 'list', { visible: JSON.stringify(Array.from({ length: 65 }, (_, i) => `p${i}`)) })).toThrow();
    db.prepare("INSERT INTO collections(id, name, created_at, updated_at) VALUES('col', 'Smart', ?, ?)").run(T, T);
    const search = (id: string, smart: string | null): void => { db.prepare('INSERT INTO saved_searches(id, name, query, smart_collection_of, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?)').run(id, `S ${id}`, '{"text":"due"}', smart, T, T); };
    expect(() => search('s1', null)).not.toThrow();
    expect(() => search('s2', 'col')).not.toThrow();
    expect(() => search('s3', 'col')).toThrow(); // one saved search per smart collection
    expect(() => search('s4', 'missing')).toThrow();
    db.prepare("DELETE FROM collections WHERE id = 'col'").run();
    expect(db.prepare('SELECT id FROM saved_searches ORDER BY id').all()).toEqual([{ id: 's1' }]);
    close();
  });

  it('needs no links rebuild: the property link kind is accepted by the existing table (source manual, written by the system)', () => {
    const { db, close } = openReady();
    db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('x', 'task', 'X', ?, ?)").run(T, T);
    db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('y', 'person', 'Y', ?, ?)").run(T, T);
    expect(() => db.prepare("INSERT INTO links(id, from_item_id, to_item_id, kind, source, created_at) VALUES('pl', 'x', 'y', 'property', 'manual', ?)").run(T)).not.toThrow();
    close();
  });
  it('holds the undo log of the two bulk operations (Milestone 1007): closed kinds, JSON payload, indexed by entity', () => {
    const { db, close } = openReady();
    expect(columns(db, 'structure_revisions')).toEqual(['id', 'kind', 'entity_id', 'affected', 'payload', 'created_at', 'undone_at']);
    expect(names(db, 'index', 'structure_revisions')).toEqual(['idx_structure_revisions_entity']);
    const insert = db.prepare('INSERT INTO structure_revisions(id, kind, entity_id, affected, payload, created_at) VALUES(?, ?, ?, ?, ?, ?)');
    expect(() => insert.run('a', 'property-kind-change', 'p', 3, '{"values":[]}', T)).not.toThrow();
    expect(() => insert.run('b', 'type-move', 't', 0, '{}', T)).not.toThrow();
    expect(() => insert.run('c', 'something-else', 't', 0, '{}', T)).toThrow();
    expect(() => insert.run('d', 'type-move', 't', 0, 'not json', T)).toThrow();
    expect(() => insert.run('e', 'type-move', 't', -1, '{}', T)).toThrow();
    close();
  });
});
