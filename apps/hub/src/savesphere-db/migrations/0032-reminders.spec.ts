import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checksumOf, getMeta } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../open.js';
import { SAVESPHERE_MIGRATIONS } from './index.js';
import { saveSphereMigration0032 } from './0032-reminders.js';

const T = '2026-12-14T00:00:00.000Z';

function openReady(migrations = SAVESPHERE_MIGRATIONS, dir = mkdtempSync(path.join(os.tmpdir(), 'ss-0032-'))): { db: Db; close: () => void; dir: string } {
  const opened = openSaveSphereDb(hubPaths(dir), { migrations });
  if (opened.status !== 'ready') throw new Error('expected ready');
  return { db: opened.store.db, close: () => opened.store.close(), dir };
}
const addTask = (db: Db, id: string): void => { db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, 'task', 'Pay rent', ?, ?)").run(id, T, T); };

describe('savesphere.db migration 0032 reminders', () => {
  it('is registered thirty-second, floors the reader at 32 and upgrades a store at version 31 keeping its undo log', () => {
    expect(SAVESPHERE_MIGRATIONS[31]).toBe(saveSphereMigration0032);
    expect(saveSphereMigration0032).toMatchObject({ version: 32, name: 'reminders', minReaderVersion: 32 });
    expect(checksumOf(saveSphereMigration0032)).toMatch(/^[0-9a-f]{64}$/);
    const before = openReady(SAVESPHERE_MIGRATIONS.slice(0, 31));
    before.db.prepare('INSERT INTO structure_revisions(id, kind, entity_id, affected, payload, created_at, undone_at) VALUES(?, ?, ?, ?, ?, ?, ?)').run('keep', 'task-complete', 't1', 1, '{"x":1}', T, T);
    before.close();
    const after = openReady(SAVESPHERE_MIGRATIONS.slice(0, 32), before.dir);
    expect(getMeta(after.db, 'schema_version')).toBe('32');
    expect(after.db.prepare('SELECT id, kind, entity_id, affected, payload, created_at, undone_at FROM structure_revisions').all()).toEqual([
      { id: 'keep', kind: 'task-complete', entity_id: 't1', affected: 1, payload: '{"x":1}', created_at: T, undone_at: T },
    ]);
    after.close();
    expect(openSaveSphereDb(hubPaths(before.dir), { migrations: SAVESPHERE_MIGRATIONS.slice(0, 31) }).status).toBe('incompatible');
  });

  it('accepts the fifth revision kind, refuses an unknown one, and keeps the entity index', () => {
    const { db, close } = openReady();
    const insert = db.prepare('INSERT INTO structure_revisions(id, kind, entity_id, affected, payload, created_at) VALUES(?, ?, ?, ?, ?, ?)');
    expect(() => insert.run('a', 'task-skip', 't', 1, '{}', T)).not.toThrow();
    expect(() => insert.run('b', 'task-complete', 't', 1, '{}', T)).not.toThrow();
    expect(() => insert.run('c', 'something-else', 't', 0, '{}', T)).toThrow();
    const indexes = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'structure_revisions' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map((r) => r.name);
    expect(indexes).toEqual(['idx_structure_revisions_entity']);
    close();
  });

  it('creates reminders: bounded kind and state, indexed by item and by state and time, removed with the item, never for an item that does not exist', () => {
    const { db, close } = openReady();
    addTask(db, 'task1');
    const insert = db.prepare('INSERT INTO reminders(id, item_id, kind, at, state, snoozed_until, updated_at, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)');
    insert.run('rem:task1:due:0', 'task1', 'due', T, 'pending', null, T, T);
    insert.run('r2', 'task1', 'custom', T, 'snoozed', '2026-12-14T01:00:00.000Z', T, T);
    expect(() => insert.run('r3', 'gone', 'custom', T, 'pending', null, T, T)).toThrow(); // no such item (a vault id has no items row)
    expect(() => insert.run('r4', 'task1', 'weekly', T, 'pending', null, T, T)).toThrow(); // not a kind
    expect(() => insert.run('r5', 'task1', 'custom', T, 'ringing', null, T, T)).toThrow(); // not a state
    expect(() => insert.run('r2', 'task1', 'custom', T, 'pending', null, T, T)).toThrow(); // the id is the key
    expect(db.prepare('SELECT revision FROM reminders WHERE id = ?').get('r2')).toEqual({ revision: 1 });
    const plan = (sql: string, ...args: string[]): string[] => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as Array<{ detail: string }>).map((r) => r.detail);
    expect(plan('SELECT id FROM reminders WHERE item_id = ?', 'task1').some((d) => d.includes('idx_reminders_item'))).toBe(true);
    expect(plan("SELECT id FROM reminders WHERE state = 'pending' AND at <= ?", T).some((d) => d.includes('idx_reminders_state_at'))).toBe(true);
    db.prepare("DELETE FROM items WHERE id = 'task1'").run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM reminders').get()).toEqual({ n: 0 });
    close();
  });
});
