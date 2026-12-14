import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checksumOf, getMeta } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../open.js';
import { SAVESPHERE_MIGRATIONS } from './index.js';
import { saveSphereMigration0029 } from './0029-computed-values.js';

const T = '2026-12-13T00:00:00.000Z';

function openReady(migrations = SAVESPHERE_MIGRATIONS, dir = mkdtempSync(path.join(os.tmpdir(), 'ss-0029-'))): { db: Db; close: () => void; dir: string } {
  const opened = openSaveSphereDb(hubPaths(dir), { migrations });
  if (opened.status !== 'ready') throw new Error('expected ready');
  return { db: opened.store.db, close: () => opened.store.close(), dir };
}
const dirty = (db: Db): Array<{ item_id: string; property_id: string }> => db.prepare('SELECT item_id, property_id FROM computed_dirty ORDER BY item_id, property_id').all() as unknown as Array<{ item_id: string; property_id: string }>;

describe('savesphere.db migration 0029 computed values', () => {
  it('is registered twenty-ninth, floors the reader at 29 and upgrades a store at version 28', () => {
    expect(SAVESPHERE_MIGRATIONS[28]).toBe(saveSphereMigration0029);
    expect(saveSphereMigration0029).toMatchObject({ version: 29, name: 'computed-values', minReaderVersion: 29 });
    expect(checksumOf(saveSphereMigration0029)).toMatch(/^[0-9a-f]{64}$/);
    const before = openReady(SAVESPHERE_MIGRATIONS.slice(0, 28));
    before.close();
    const after = openReady(SAVESPHERE_MIGRATIONS, before.dir);
    expect(getMeta(after.db, 'schema_version')).toBe(String(SAVESPHERE_MIGRATIONS.length)); // the latest version (later migrations add on top of 29)
    expect(after.db.prepare('SELECT COUNT(*) AS n FROM computed_columns').get()).toEqual({ n: 0 });
    after.close();
    expect(openSaveSphereDb(hubPaths(before.dir), { migrations: SAVESPHERE_MIGRATIONS.slice(0, 28) }).status).toBe('incompatible');
  });

  it('notes nothing while no column exists, and every item insert, retype and property write once one does', () => {
    const { db, close } = openReady();
    db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('a', 'task', 'A', ?, ?)").run(T, T);
    db.prepare("INSERT INTO property_defs(id, type_id, name, kind, created_at, updated_at) VALUES('p1', 'builtin:task', 'N', 'number', ?, ?)").run(T, T);
    db.prepare("INSERT INTO item_properties(item_id, property_id, value_number, revision, updated_at) VALUES('a', 'p1', 1, 1, ?)").run(T);
    expect(dirty(db)).toEqual([]);
    db.prepare("INSERT INTO computed_columns(property_id, signature, result_type, created_at, updated_at) VALUES('f1', ?, 'number', ?, ?)").run('0'.repeat(64), T, T);
    db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('b', 'task', 'B', ?, ?)").run(T, T);
    db.prepare("UPDATE item_properties SET value_number = 2 WHERE item_id = 'a'").run();
    db.prepare("INSERT INTO item_properties(item_id, property_id, value_number, revision, updated_at) VALUES('b', 'p1', 5, 1, ?)").run(T);
    db.prepare("DELETE FROM item_properties WHERE item_id = 'b'").run();
    db.prepare("UPDATE items SET title = 'A2' WHERE id = 'a'").run(); // a title edit is not a type change
    expect(dirty(db)).toEqual([{ item_id: 'a', property_id: 'p1' }, { item_id: 'b', property_id: '' }, { item_id: 'b', property_id: 'p1' }]);
    db.prepare('DELETE FROM computed_dirty').run();
    db.prepare("UPDATE items SET type = 'journal' WHERE id = 'a'").run();
    expect(dirty(db)).toEqual([{ item_id: 'a', property_id: '' }]);
    close();
  });

  it('keeps one value row per item and property, refuses a bad state, and a value goes with its item', () => {
    const { db, close } = openReady();
    db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('a', 'task', 'A', ?, ?)").run(T, T);
    db.prepare("INSERT INTO computed_values(item_id, property_id, value_number, updated_at) VALUES('a', 'f1', 3, ?)").run(T);
    expect(() => db.prepare("INSERT INTO computed_values(item_id, property_id, updated_at) VALUES('a', 'f1', ?)").run(T)).toThrow();
    expect(() => db.prepare("INSERT INTO computed_values(item_id, property_id, value_bool, updated_at) VALUES('a', 'f2', 2, ?)").run(T)).toThrow();
    expect(() => db.prepare("INSERT INTO computed_columns(property_id, signature, result_type, state, created_at, updated_at) VALUES('f1', ?, 'number', 'half', ?, ?)").run('0'.repeat(64), T, T)).toThrow();
    db.prepare("DELETE FROM items WHERE id = 'a'").run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM computed_values').get()).toEqual({ n: 0 });
    close();
  });
});
