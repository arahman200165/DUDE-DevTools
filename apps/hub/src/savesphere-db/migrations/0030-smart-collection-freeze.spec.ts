import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checksumOf, getMeta } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../open.js';
import { SAVESPHERE_MIGRATIONS } from './index.js';
import { saveSphereMigration0030 } from './0030-smart-collection-freeze.js';

const T = '2026-12-13T00:00:00.000Z';

function openReady(migrations = SAVESPHERE_MIGRATIONS, dir = mkdtempSync(path.join(os.tmpdir(), 'ss-0030-'))): { db: Db; close: () => void; dir: string } {
  const opened = openSaveSphereDb(hubPaths(dir), { migrations });
  if (opened.status !== 'ready') throw new Error('expected ready');
  return { db: opened.store.db, close: () => opened.store.close(), dir };
}

describe('savesphere.db migration 0030 smart collection freeze', () => {
  it('is registered thirtieth, floors the reader at 30 and upgrades a store at version 29 keeping its undo log', () => {
    expect(SAVESPHERE_MIGRATIONS[29]).toBe(saveSphereMigration0030);
    expect(saveSphereMigration0030).toMatchObject({ version: 30, name: 'smart-collection-freeze', minReaderVersion: 30 });
    expect(checksumOf(saveSphereMigration0030)).toMatch(/^[0-9a-f]{64}$/);
    const before = openReady(SAVESPHERE_MIGRATIONS.slice(0, 29));
    before.db.prepare('INSERT INTO structure_revisions(id, kind, entity_id, affected, payload, created_at, undone_at) VALUES(?, ?, ?, ?, ?, ?, ?)').run('keep', 'type-move', 't1', 4, '{"x":1}', T, T);
    before.close();
    const after = openReady(SAVESPHERE_MIGRATIONS.slice(0, 30), before.dir);
    expect(getMeta(after.db, 'schema_version')).toBe('30');
    expect(after.db.prepare('SELECT id, kind, entity_id, affected, payload, created_at, undone_at FROM structure_revisions').all()).toEqual([
      { id: 'keep', kind: 'type-move', entity_id: 't1', affected: 4, payload: '{"x":1}', created_at: T, undone_at: T },
    ]);
    after.close();
    expect(openSaveSphereDb(hubPaths(before.dir), { migrations: SAVESPHERE_MIGRATIONS.slice(0, 29) }).status).toBe('incompatible');
  });

  it('accepts the third kind, still refuses an unknown one, and keeps the entity index', () => {
    const { db, close } = openReady();
    const insert = db.prepare('INSERT INTO structure_revisions(id, kind, entity_id, affected, payload, created_at) VALUES(?, ?, ?, ?, ?, ?)');
    expect(() => insert.run('a', 'smart-collection-freeze', 'c', 3, '{}', T)).not.toThrow();
    expect(() => insert.run('b', 'property-kind-change', 'p', 0, '{}', T)).not.toThrow();
    expect(() => insert.run('c', 'something-else', 't', 0, '{}', T)).toThrow();
    expect(() => insert.run('d', 'smart-collection-freeze', 't', 0, 'not json', T)).toThrow();
    const indexes = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'structure_revisions' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map((r) => r.name);
    expect(indexes).toEqual(['idx_structure_revisions_entity']);
    close();
  });
});
