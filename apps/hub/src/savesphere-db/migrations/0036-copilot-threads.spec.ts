import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checksumOf, getMeta } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../open.js';
import { SAVESPHERE_MIGRATIONS } from './index.js';
import { saveSphereMigration0036 } from './0036-copilot-threads.js';

const T = '2026-12-17T00:00:00.000Z';

function openReady(migrations = SAVESPHERE_MIGRATIONS, dir = mkdtempSync(path.join(os.tmpdir(), 'ss-0036-'))): { db: Db; close: () => void; dir: string } {
  const opened = openSaveSphereDb(hubPaths(dir), { migrations });
  if (opened.status !== 'ready') throw new Error('expected ready');
  return { db: opened.store.db, close: () => opened.store.close(), dir };
}

describe('savesphere.db migration 0036 copilot threads', () => {
  it('is registered thirty-sixth, floors the reader at 36 and upgrades a store at version 35 keeping its rows', () => {
    expect(SAVESPHERE_MIGRATIONS[35]).toBe(saveSphereMigration0036);
    expect(saveSphereMigration0036).toMatchObject({ version: 36, name: 'copilot-threads', minReaderVersion: 36 });
    expect(checksumOf(saveSphereMigration0036)).toMatch(/^[0-9a-f]{64}$/);
    const before = openReady(SAVESPHERE_MIGRATIONS.slice(0, 35));
    before.db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('n1', 'note', 'Kept', ?, ?)").run(T, T);
    before.close();
    const after = openReady(SAVESPHERE_MIGRATIONS.slice(0, 36), before.dir);
    expect(getMeta(after.db, 'schema_version')).toBe('36');
    expect(after.db.prepare("SELECT id, title FROM items WHERE id = 'n1'").get()).toEqual({ id: 'n1', title: 'Kept' });
    after.close();
    expect(openSaveSphereDb(hubPaths(before.dir), { migrations: SAVESPHERE_MIGRATIONS.slice(0, 35) }).status).toBe('incompatible');
  });

  it('keeps a thread small, valid and bounded: a title, a turn count of 0 to 50 and JSON messages', () => {
    const { db, close } = openReady();
    const insert = db.prepare('INSERT INTO copilot_threads(id, title, provider_id, model, turns, messages, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)');
    expect(() => insert.run('t1', 'A title', 'p', 'm', 1, '[]', T, T)).not.toThrow();
    expect(() => insert.run('t2', '', 'p', 'm', 1, '[]', T, T)).toThrow();
    expect(() => insert.run('t3', 'x', 'p', 'm', 51, '[]', T, T)).toThrow();
    expect(() => insert.run('t4', 'x', 'p', 'm', 1, 'not json', T, T)).toThrow();
    close();
  });
});
