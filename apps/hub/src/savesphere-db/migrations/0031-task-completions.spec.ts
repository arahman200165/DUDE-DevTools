import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checksumOf, getMeta } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../open.js';
import { SAVESPHERE_MIGRATIONS } from './index.js';
import { saveSphereMigration0031 } from './0031-task-completions.js';

const T = '2026-12-14T00:00:00.000Z';

function openReady(migrations = SAVESPHERE_MIGRATIONS, dir = mkdtempSync(path.join(os.tmpdir(), 'ss-0031-'))): { db: Db; close: () => void; dir: string } {
  const opened = openSaveSphereDb(hubPaths(dir), { migrations });
  if (opened.status !== 'ready') throw new Error('expected ready');
  return { db: opened.store.db, close: () => opened.store.close(), dir };
}
const addTask = (db: Db, id: string): void => { db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, 'task', 'Pay rent', ?, ?)").run(id, T, T); };

describe('savesphere.db migration 0031 task completions', () => {
  it('is registered thirty-first, floors the reader at 31 and upgrades a store at version 30 keeping its undo log', () => {
    expect(SAVESPHERE_MIGRATIONS[30]).toBe(saveSphereMigration0031);
    expect(saveSphereMigration0031).toMatchObject({ version: 31, name: 'task-completions', minReaderVersion: 31 });
    expect(checksumOf(saveSphereMigration0031)).toMatch(/^[0-9a-f]{64}$/);
    const before = openReady(SAVESPHERE_MIGRATIONS.slice(0, 30));
    before.db.prepare('INSERT INTO structure_revisions(id, kind, entity_id, affected, payload, created_at, undone_at) VALUES(?, ?, ?, ?, ?, ?, ?)').run('keep', 'smart-collection-freeze', 'c1', 4, '{"x":1}', T, T);
    before.close();
    const after = openReady(SAVESPHERE_MIGRATIONS.slice(0, 31), before.dir);
    expect(getMeta(after.db, 'schema_version')).toBe('31');
    expect(after.db.prepare('SELECT id, kind, entity_id, affected, payload, created_at, undone_at FROM structure_revisions').all()).toEqual([
      { id: 'keep', kind: 'smart-collection-freeze', entity_id: 'c1', affected: 4, payload: '{"x":1}', created_at: T, undone_at: T },
    ]);
    after.close();
    expect(openSaveSphereDb(hubPaths(before.dir), { migrations: SAVESPHERE_MIGRATIONS.slice(0, 30) }).status).toBe('incompatible');
  });

  it('accepts the fourth revision kind, refuses an unknown one, and keeps the entity index', () => {
    const { db, close } = openReady(SAVESPHERE_MIGRATIONS.slice(0, 31));
    const insert = db.prepare('INSERT INTO structure_revisions(id, kind, entity_id, affected, payload, created_at) VALUES(?, ?, ?, ?, ?, ?)');
    expect(() => insert.run('a', 'task-complete', 't', 1, '{}', T)).not.toThrow();
    expect(() => insert.run('b', 'type-move', 't', 0, '{}', T)).not.toThrow();
    expect(() => insert.run('c', 'something-else', 't', 0, '{}', T)).toThrow();
    const indexes = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'structure_revisions' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map((r) => r.name);
    expect(indexes).toEqual(['idx_structure_revisions_entity']);
    close();
  });

  it('creates task_completions: a row per completion, indexed by task and time, removed with its task, with a bounded status', () => {
    const { db, close } = openReady(SAVESPHERE_MIGRATIONS.slice(0, 31));
    addTask(db, 'task1');
    const insert = db.prepare('INSERT INTO task_completions(id, task_id, completed_at, satisfied_due, prior_status, created_at) VALUES(?, ?, ?, ?, ?, ?)');
    insert.run('c1', 'task1', T, '2026-12-14', 'todo', T);
    insert.run('c2', 'task1', '2026-12-15T00:00:00.000Z', null, null, T);
    expect(() => insert.run('c3', 'gone', T, null, null, T)).toThrow(); // no such task
    expect(() => insert.run('c4', 'task1', T, null, 'wat', T)).toThrow(); // not a status
    expect(() => insert.run('c1', 'task1', T, null, null, T)).toThrow(); // the id is the key
    expect(db.prepare('SELECT revision FROM task_completions WHERE id = ?').get('c1')).toEqual({ revision: 1 });
    expect((db.prepare('EXPLAIN QUERY PLAN SELECT id FROM task_completions WHERE task_id = ? ORDER BY completed_at').all('task1') as Array<{ detail: string }>).some((r) => r.detail.includes('idx_task_completions_task'))).toBe(true);
    db.prepare("DELETE FROM items WHERE id = 'task1'").run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM task_completions').get()).toEqual({ n: 0 });
    close();
  });
});
