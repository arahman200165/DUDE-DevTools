import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checksumOf, getMeta } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../open.js';
import { SAVESPHERE_MIGRATIONS } from './index.js';
import { saveSphereMigration0035 } from './0035-organize.js';

const T = '2026-12-17T00:00:00.000Z';

function openReady(migrations = SAVESPHERE_MIGRATIONS, dir = mkdtempSync(path.join(os.tmpdir(), 'ss-0035-'))): { db: Db; close: () => void; dir: string } {
  const opened = openSaveSphereDb(hubPaths(dir), { migrations });
  if (opened.status !== 'ready') throw new Error('expected ready');
  return { db: opened.store.db, close: () => opened.store.close(), dir };
}
const columns = (db: Db, table: string): string[] => (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);

describe('savesphere.db migration 0035 organize', () => {
  it('is registered thirty-fifth, floors the reader at 35 and upgrades a store at version 34 keeping items, revisions and the undo log', () => {
    expect(SAVESPHERE_MIGRATIONS[34]).toBe(saveSphereMigration0035);
    expect(saveSphereMigration0035).toMatchObject({ version: 35, name: 'organize', minReaderVersion: 35 });
    expect(checksumOf(saveSphereMigration0035)).toMatch(/^[0-9a-f]{64}$/);
    const before = openReady(SAVESPHERE_MIGRATIONS.slice(0, 34));
    before.db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('n1', 'note', 'Kept', ?, ?)").run(T, T);
    before.db.prepare('INSERT INTO structure_revisions(id, kind, entity_id, affected, payload, created_at, undone_at) VALUES(?, ?, ?, ?, ?, ?, ?)').run('keep', 'cards-reset', 'd1', 1, '{"x":1}', T, T);
    before.close();
    const after = openReady(SAVESPHERE_MIGRATIONS.slice(0, 35), before.dir);
    expect(getMeta(after.db, 'schema_version')).toBe('35');
    expect(after.db.prepare("SELECT id, title, pins, owner_edited FROM items WHERE id = 'n1'").get()).toEqual({ id: 'n1', title: 'Kept', pins: '{}', owner_edited: 0 });
    expect(after.db.prepare("SELECT item_id, revision, actor FROM item_revisions WHERE item_id = 'n1'").all()).toEqual([{ item_id: 'n1', revision: 1, actor: null }]);
    expect(after.db.prepare('SELECT id, kind, payload, undone_at FROM structure_revisions').all()).toEqual([{ id: 'keep', kind: 'cards-reset', payload: '{"x":1}', undone_at: T }]);
    after.close();
    expect(openSaveSphereDb(hubPaths(before.dir), { migrations: SAVESPHERE_MIGRATIONS.slice(0, 34) }).status).toBe('incompatible');
  });

  it('keeps pins small and valid JSON, owner_edited a flag and the revision actor closed to "ai"', () => {
    const { db, close } = openReady();
    db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('n1', 'note', 'T', ?, ?)").run(T, T);
    expect(() => db.prepare("UPDATE items SET pins = '{\"title\":true}' WHERE id = 'n1'").run()).not.toThrow();
    expect(() => db.prepare("UPDATE items SET pins = 'nope' WHERE id = 'n1'").run()).toThrow();
    expect(() => db.prepare('UPDATE items SET pins = ? WHERE id = ?').run(JSON.stringify({ x: 'y'.repeat(300) }), 'n1')).toThrow();
    expect(() => db.prepare('UPDATE items SET owner_edited = 2 WHERE id = ?').run('n1')).toThrow();
    expect(() => db.prepare("UPDATE item_revisions SET actor = 'ai' WHERE item_id = 'n1'").run()).not.toThrow();
    expect(() => db.prepare("UPDATE item_revisions SET actor = 'owner' WHERE item_id = 'n1'").run()).toThrow();
    close();
  });

  it('creates ai_proposals (cascading from the artifact and the item, closed status and mode) and the prior counters', () => {
    const { db, close } = openReady();
    expect(columns(db, 'ai_proposals')).toEqual(['artifact_id', 'item_id', 'status', 'suggestion_count', 'content_hash', 'created_at', 'decided_at', 'decided_fields', 'mode', 'revision_id']);
    expect(columns(db, 'ai_organize_prior')).toEqual(['kind', 'key', 'accepted', 'rejected', 'never', 'updated_at']);
    db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('n1', 'note', 'T', ?, ?)").run(T, T);
    const derived = db.prepare('INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, state, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)');
    derived.run('a1', 'n1', 'proposal', 'a'.repeat(64), 'organize.llm', 'v1', '', 'ok', T);
    const insert = db.prepare('INSERT INTO ai_proposals(artifact_id, item_id, status, suggestion_count, content_hash, created_at) VALUES(?, ?, ?, ?, ?, ?)');
    expect(() => insert.run('a1', 'n1', 'open', 3, 'h', T)).not.toThrow();
    expect(() => insert.run('a1', 'n1', 'open', 3, 'h', T)).toThrow(); // one row per artifact
    expect(() => insert.run('zz', 'n1', 'open', 3, 'h', T)).toThrow(); // the artifact must exist
    expect(() => db.prepare("UPDATE ai_proposals SET status = 'deleted' WHERE artifact_id = 'a1'").run()).toThrow();
    expect(() => db.prepare("UPDATE ai_proposals SET mode = 'manual' WHERE artifact_id = 'a1'").run()).toThrow();
    db.prepare("DELETE FROM derived_artifacts WHERE id = 'a1'").run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM ai_proposals').get()).toEqual({ n: 0 });
    const prior = db.prepare('INSERT INTO ai_organize_prior(kind, key, accepted, rejected, never, updated_at) VALUES(?, ?, ?, ?, ?, ?)');
    expect(() => prior.run('tag', 'recipes', 2, 1, 0, T)).not.toThrow();
    expect(() => prior.run('tag', 'recipes', 0, 0, 0, T)).toThrow(); // one counter per kind and key
    expect(() => prior.run('title', 'x', 0, 0, 0, T)).toThrow();
    expect(() => prior.run('tag', 'x', -1, 0, 0, T)).toThrow();
    close();
  });

  it('accepts the ai-organize revision kind, refuses an unknown one and keeps the entity index', () => {
    const { db, close } = openReady();
    const insert = db.prepare('INSERT INTO structure_revisions(id, kind, entity_id, affected, payload, created_at) VALUES(?, ?, ?, ?, ?, ?)');
    expect(() => insert.run('r1', 'ai-organize', 'n1', 1, '{}', T)).not.toThrow();
    expect(() => insert.run('r2', 'ai-delete', 'n1', 1, '{}', T)).toThrow();
    expect(columns(db, 'structure_revisions')).toEqual(['id', 'kind', 'entity_id', 'affected', 'payload', 'created_at', 'undone_at']);
    expect((db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'structure_revisions' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map((r) => r.name)).toEqual(['idx_structure_revisions_entity']);
    close();
  });
});
