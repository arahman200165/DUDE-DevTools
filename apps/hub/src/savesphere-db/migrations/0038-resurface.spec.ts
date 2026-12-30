import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checksumOf, getMeta } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../open.js';
import { SAVESPHERE_MIGRATIONS } from './index.js';
import { saveSphereMigration0038 } from './0038-resurface.js';

const T = '2026-12-17T00:00:00.000Z';

function openReady(migrations = SAVESPHERE_MIGRATIONS, dir = mkdtempSync(path.join(os.tmpdir(), 'ss-0038-'))): { db: Db; close: () => void; dir: string } {
  const opened = openSaveSphereDb(hubPaths(dir), { migrations });
  if (opened.status !== 'ready') throw new Error('expected ready');
  return { db: opened.store.db, close: () => opened.store.close(), dir };
}

describe('savesphere.db migration 0038 resurface', () => {
  it('is registered thirty-eighth, floors the reader at 38 and upgrades a store at version 37 keeping its rows with an empty choice', () => {
    expect(SAVESPHERE_MIGRATIONS[37]).toBe(saveSphereMigration0038);
    expect(saveSphereMigration0038).toMatchObject({ version: 38, name: 'resurface', minReaderVersion: 38 });
    expect(checksumOf(saveSphereMigration0038)).toMatch(/^[0-9a-f]{64}$/);
    const before = openReady(SAVESPHERE_MIGRATIONS.slice(0, 37));
    before.db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('n1', 'note', 'Kept', ?, ?)").run(T, T);
    before.close();
    const after = openReady(SAVESPHERE_MIGRATIONS.slice(0, 38), before.dir);
    expect(getMeta(after.db, 'schema_version')).toBe('38');
    expect(after.db.prepare("SELECT id, title, resurface FROM items WHERE id = 'n1'").get()).toEqual({ id: 'n1', title: 'Kept', resurface: '{}' });
    after.close();
    expect(openSaveSphereDb(hubPaths(before.dir), { migrations: SAVESPHERE_MIGRATIONS.slice(0, 37) }).status).toBe('incompatible');
  });

  it('holds only valid JSON of at most 200 characters', () => {
    const { db, close } = openReady();
    db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('n1', 'note', 'N', ?, ?)").run(T, T);
    expect(() => db.prepare("UPDATE items SET resurface = '{\"never\":true}' WHERE id = 'n1'").run()).not.toThrow();
    expect(() => db.prepare("UPDATE items SET resurface = 'not json' WHERE id = 'n1'").run()).toThrow();
    expect(() => db.prepare('UPDATE items SET resurface = ? WHERE id = ?').run(JSON.stringify({ x: 'y'.repeat(300) }), 'n1')).toThrow();
    close();
  });
});
