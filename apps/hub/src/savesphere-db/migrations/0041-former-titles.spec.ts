import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checksumOf, getMeta } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../open.js';
import { SAVESPHERE_MIGRATIONS } from './index.js';
import { saveSphereMigration0041 } from './0041-former-titles.js';

const at = (day: number): string => `2026-12-${String(day).padStart(2, '0')}T00:00:00.000Z`;

function openReady(migrations = SAVESPHERE_MIGRATIONS, dir = mkdtempSync(path.join(os.tmpdir(), 'ss-0041-'))): { db: Db; close: () => void; dir: string } {
  const opened = openSaveSphereDb(hubPaths(dir), { migrations });
  if (opened.status !== 'ready') throw new Error('expected ready');
  return { db: opened.store.db, close: () => opened.store.close(), dir };
}

const create = (db: Db, id: string, title: string): void => void db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, 'note', ?, ?, ?)").run(id, title, at(1), at(1));
const rename = (db: Db, id: string, title: string, day: number): void => void db.prepare('UPDATE items SET title = ?, revision = revision + 1, updated_at = ? WHERE id = ?').run(title, at(day), id);
const former = (db: Db): unknown[] => db.prepare('SELECT item_id AS item, title, renamed_at AS at FROM item_former_titles ORDER BY item_id, title').all();

describe('savesphere.db migration 0041 former titles', () => {
  it('is registered forty-first, floors the reader at 41 and recovers the renames the metadata revisions still hold', () => {
    expect(SAVESPHERE_MIGRATIONS[40]).toBe(saveSphereMigration0041);
    expect(saveSphereMigration0041).toMatchObject({ version: 41, name: 'former-titles', minReaderVersion: 41 });
    expect(checksumOf(saveSphereMigration0041)).toMatch(/^[0-9a-f]{64}$/);
    const before = openReady(SAVESPHERE_MIGRATIONS.slice(0, 40));
    create(before.db, 'a', 'First');
    rename(before.db, 'a', 'Second', 3);
    rename(before.db, 'a', 'Third', 5);
    create(before.db, 'b', 'Never renamed');
    before.close();
    const after = openReady(SAVESPHERE_MIGRATIONS.slice(0, 41), before.dir);
    expect(getMeta(after.db, 'schema_version')).toBe('41');
    expect(former(after.db)).toEqual([{ item: 'a', title: 'First', at: at(3) }, { item: 'a', title: 'Second', at: at(5) }]);
    after.close();
  });

  it('records each rename once per title and goes with the item', () => {
    const { db, close } = openReady();
    create(db, 'a', 'Zeppelin');
    rename(db, 'a', 'Dirigible', 2);
    rename(db, 'a', 'zeppelin', 3);
    rename(db, 'a', 'Balloon', 4);
    db.prepare("UPDATE items SET pinned = 1 WHERE id = 'a'").run();
    expect(former(db)).toEqual([{ item: 'a', title: 'Dirigible', at: at(3) }, { item: 'a', title: 'Zeppelin', at: at(4) }]);
    db.prepare("DELETE FROM items WHERE id = 'a'").run();
    expect(former(db)).toEqual([]);
    close();
  });
});
