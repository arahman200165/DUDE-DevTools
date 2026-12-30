import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checksumOf, getMeta } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../open.js';
import { SAVESPHERE_MIGRATIONS } from './index.js';
import { saveSphereMigration0039 } from './0039-sharing.js';

const T = '2026-12-29T00:00:00.000Z';
const TABLES = ['shares', 'share_included_items', 'share_members', 'share_presets'];

function openReady(migrations = SAVESPHERE_MIGRATIONS, dir = mkdtempSync(path.join(os.tmpdir(), 'ss-0039-'))): { db: Db; close: () => void; dir: string } {
  const opened = openSaveSphereDb(hubPaths(dir), { migrations });
  if (opened.status !== 'ready') throw new Error('expected ready');
  return { db: opened.store.db, close: () => opened.store.close(), dir };
}

/** One of each thing a share can point at. */
function seed(db: Db): void {
  db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('n1', 'note', 'N', ?, ?)").run(T, T);
  db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('n2', 'note', 'Linked', ?, ?)").run(T, T);
  db.prepare("INSERT INTO collections(id, name, created_at, updated_at) VALUES('c1', 'Book', ?, ?)").run(T, T);
  db.prepare("INSERT INTO saved_searches(id, name, created_at, updated_at) VALUES('q1', 'Search', ?, ?)").run(T, T);
  db.prepare("INSERT INTO views(id, name, kind, source, created_at, updated_at) VALUES('v1', 'View', 'list', '{\"kind\":\"all\"}', ?, ?)").run(T, T);
}
type Targets = Partial<Record<'item' | 'collection' | 'search' | 'view', string>>;
const share = (db: Db, id: string, kind: string, targets: Targets, capabilities = '[]', policy = 'read'): void => {
  db.prepare('INSERT INTO shares(id, target_kind, item_id, collection_id, saved_search_id, view_id, capabilities, ai_policy, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, kind, targets.item ?? null, targets.collection ?? null, targets.search ?? null, targets.view ?? null, capabilities, policy, T, T);
};
const ids = (db: Db): string[] => (db.prepare('SELECT id FROM shares ORDER BY id').all() as unknown as Array<{ id: string }>).map((row) => row.id);

describe('savesphere.db migration 0039 sharing', () => {
  it('is registered thirty-ninth, floors the reader at 39 and upgrades a store at version 38 keeping its rows', () => {
    expect(SAVESPHERE_MIGRATIONS[38]).toBe(saveSphereMigration0039);
    expect(saveSphereMigration0039).toMatchObject({ version: 39, name: 'sharing', minReaderVersion: 39 });
    expect(checksumOf(saveSphereMigration0039)).toMatch(/^[0-9a-f]{64}$/);
    const before = openReady(SAVESPHERE_MIGRATIONS.slice(0, 38));
    before.db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('n1', 'note', 'Kept', ?, ?)").run(T, T);
    before.close();
    const after = openReady(SAVESPHERE_MIGRATIONS.slice(0, 39), before.dir);
    expect(getMeta(after.db, 'schema_version')).toBe('39');
    expect(after.db.prepare("SELECT id, title FROM items WHERE id = 'n1'").get()).toEqual({ id: 'n1', title: 'Kept' });
    for (const table of TABLES) expect(after.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
    after.close();
    expect(openSaveSphereDb(hubPaths(before.dir), { migrations: SAVESPHERE_MIGRATIONS.slice(0, 38) }).status).toBe('incompatible');
  });

  it('takes exactly the target column of its kind, and a task list a notebook or a view', () => {
    const { db, close } = openReady();
    seed(db);
    share(db, 'item', 'item', { item: 'n1' });
    share(db, 'notebook', 'notebook', { collection: 'c1' });
    share(db, 'search', 'saved-search', { search: 'q1' });
    share(db, 'view', 'view', { view: 'v1' });
    share(db, 'list-notebook', 'task-list', { collection: 'c1' });
    share(db, 'list-view', 'task-list', { view: 'v1' });
    const bad: Array<[string, Targets]> = [
      ['item', {}], ['item', { collection: 'c1' }], ['item', { item: 'n1', view: 'v1' }], ['notebook', { item: 'n1' }], ['view', { search: 'q1' }],
      ['task-list', {}], ['task-list', { collection: 'c1', view: 'v1' }], ['task-list', { item: 'n1' }], ['vault', { item: 'n1' }], ['item', { item: 'missing' }],
    ];
    for (const [kind, targets] of bad) expect(() => share(db, 'x', kind, targets), `${kind} ${JSON.stringify(targets)}`).toThrow();
    close();
  });

  it('defaults the AI policy to read and refuses capabilities that are not a short JSON array', () => {
    const { db, close } = openReady();
    seed(db);
    db.prepare("INSERT INTO shares(id, target_kind, item_id, capabilities, created_at, updated_at) VALUES('s', 'item', 'n1', '[]', ?, ?)").run(T, T);
    expect(db.prepare('SELECT ai_policy, expires_at, revoked_at FROM shares').get()).toEqual({ ai_policy: 'read', expires_at: null, revoked_at: null });
    for (const capabilities of ['nope', '{}', JSON.stringify(Array(12).fill('edit'))]) expect(() => share(db, 'x', 'item', { item: 'n1' }, capabilities), capabilities).toThrow();
    expect(() => share(db, 'x', 'item', { item: 'n1' }, '[]', 'all')).toThrow();
    close();
  });

  it('removes a purged item\'s shares and grants, and a deleted share\'s members and included items', () => {
    const { db, close } = openReady();
    seed(db);
    share(db, 's1', 'item', { item: 'n1' });
    share(db, 's2', 'notebook', { collection: 'c1' });
    const include = db.prepare('INSERT INTO share_included_items(share_id, item_id, added_at) VALUES(?, ?, ?)');
    include.run('s1', 'n2', T);
    include.run('s2', 'n2', T);
    expect(() => include.run('s2', 'n2', T)).toThrow();
    // The guest lives in dude-devtools.db: any well-formed id is accepted, once per share.
    const member = db.prepare('INSERT INTO share_members(share_id, guest_id, added_at) VALUES(?, ?, ?)');
    member.run('s1', 'g1', T);
    expect(() => member.run('s1', 'g1', T)).toThrow();
    expect(() => member.run('nothing', 'g1', T)).toThrow();
    db.exec("DELETE FROM items WHERE id = 'n1'");
    expect(ids(db)).toEqual(['s2']);
    expect(db.prepare('SELECT COUNT(*) AS n FROM share_members').get()).toEqual({ n: 0 });
    db.exec("DELETE FROM items WHERE id = 'n2'");
    expect(db.prepare('SELECT COUNT(*) AS n FROM share_included_items').get()).toEqual({ n: 0 });
    expect(ids(db)).toEqual(['s2']);
    close();
  });

  it('keeps owner presets named once and out of the built-in ids', () => {
    const { db, close } = openReady();
    const preset = db.prepare("INSERT INTO share_presets(id, name, capabilities, created_at, updated_at) VALUES(?, ?, '[\"comment\"]', ?, ?)");
    preset.run('p1', 'Family', T, T);
    expect(() => preset.run('p2', 'family', T, T)).toThrow();
    expect(() => preset.run('builtin:viewer', 'Other', T, T)).toThrow();
    expect(() => preset.run('p3', '   ', T, T)).toThrow();
    close();
  });
});
