import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checksumOf, getMeta } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../open.js';
import { SAVESPHERE_MIGRATIONS } from './index.js';
import { saveSphereMigration0037 } from './0037-summaries.js';

const T = '2026-12-17T00:00:00.000Z';
const H = 'a'.repeat(64);

function openReady(migrations = SAVESPHERE_MIGRATIONS, dir = mkdtempSync(path.join(os.tmpdir(), 'ss-0037-'))): { db: Db; close: () => void; dir: string } {
  const opened = openSaveSphereDb(hubPaths(dir), { migrations });
  if (opened.status !== 'ready') throw new Error('expected ready');
  return { db: opened.store.db, close: () => opened.store.close(), dir };
}
const insert = (db: Db, id: string, kind: string, item: string | null, collection: string | null, summary = 'text'): void => {
  db.prepare('INSERT INTO summaries(id, target_kind, item_id, collection_id, summary, points, source, has_unsupported, processor, processor_version, provider_id, model, source_hash, covered_items, covered_passages, candidate_items, dropped_passages, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 1, 1, 1, 0, ?)')
    .run(id, kind, item, collection, summary, '[]', 'notes', 'summarize.cited', '1', 'p', 'm', H, T);
};

describe('savesphere.db migration 0037 summaries', () => {
  it('is registered thirty-seventh, floors the reader at 37 and upgrades a store at version 36 keeping its rows', () => {
    expect(SAVESPHERE_MIGRATIONS[36]).toBe(saveSphereMigration0037);
    expect(saveSphereMigration0037).toMatchObject({ version: 37, name: 'summaries', minReaderVersion: 37 });
    expect(checksumOf(saveSphereMigration0037)).toMatch(/^[0-9a-f]{64}$/);
    const before = openReady(SAVESPHERE_MIGRATIONS.slice(0, 36));
    before.db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('n1', 'note', 'Kept', ?, ?)").run(T, T);
    before.close();
    const after = openReady(SAVESPHERE_MIGRATIONS.slice(0, 37), before.dir);
    expect(getMeta(after.db, 'schema_version')).toBe('37');
    expect(after.db.prepare("SELECT id, title FROM items WHERE id = 'n1'").get()).toEqual({ id: 'n1', title: 'Kept' });
    after.close();
    expect(openSaveSphereDb(hubPaths(before.dir), { migrations: SAVESPHERE_MIGRATIONS.slice(0, 36) }).status).toBe('incompatible');
  });

  it('holds one summary per target, exactly one target column, and goes with its item or collection', () => {
    const { db, close } = openReady();
    db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('n1', 'note', 'N', ?, ?)").run(T, T);
    db.prepare("INSERT INTO collections(id, name, created_at, updated_at) VALUES('c1', 'C', ?, ?)").run(T, T);
    expect(() => insert(db, 's1', 'item', 'n1', null)).not.toThrow();
    expect(() => insert(db, 's2', 'item', 'n1', null)).toThrow(); // one per item
    expect(() => insert(db, 's3', 'collection', null, 'c1')).not.toThrow();
    expect(() => insert(db, 's4', 'notebook', null, 'c1')).toThrow(); // one per collection
    expect(() => insert(db, 's5', 'item', null, 'c1')).toThrow(); // an item summary names an item
    expect(() => insert(db, 's6', 'collection', 'n1', null)).toThrow();
    expect(() => insert(db, 's7', 'vault', 'n1', null)).toThrow(); // closed kinds
    expect(() => insert(db, 's8', 'item', 'nope', null)).toThrow(); // the item must exist
    db.prepare("DELETE FROM items WHERE id = 'n1'").run();
    db.prepare("DELETE FROM collections WHERE id = 'c1'").run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM summaries').get()).toEqual({ n: 0 });
    close();
  });
});
