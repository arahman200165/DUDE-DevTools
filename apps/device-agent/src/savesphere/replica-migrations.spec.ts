import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MigrationChecksumError, allRows, getMeta, openSqliteDatabase, runMigrations } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { REPLICA_DB_FILE, openReplicaDatabase } from './replica-db.js';
import { BUILTIN_ITEM_TYPES, BUILTIN_ITEM_TYPE_SEEDED_AT, noteBodyDocId, pdfAnnotationsDocId } from '@dude-devtools/savesphere';
import { REPLICA_MIGRATIONS } from './replica-migrations.js';

const dirs: string[] = [];
const dbs: Db[] = [];
afterEach(() => {
  while (dbs.length > 0) { try { dbs.pop()?.close(); } catch { /* closed */ } }
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true });
});
const tmp = (): string => { const d = mkdtempSync(path.join(tmpdir(), 'dude-replica-')); dirs.push(d); return d; };
const NOW = (): Date => new Date('2026-12-06T10:00:00Z');

describe('savesphere-replica.db migrations (PD-169)', () => {
  it('is its own file with its own numbered sequence and the real schema', () => {
    const dir = tmp();
    const opened = openReplicaDatabase(dir, { now: NOW });
    if (opened.status !== 'ready') throw new Error(opened.message);
    dbs.push(opened.db);
    expect(path.basename(opened.path)).toBe(REPLICA_DB_FILE);
    expect(REPLICA_DB_FILE).not.toBe('dude-devtools-device.db');
    expect(opened.schemaVersion).toBe(7);
    const names = allRows<{ name: string }>(opened.db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table') AND name NOT LIKE '%_fts_%' ORDER BY name")).map((r) => r.name);
    for (const table of ['items', 'collections', 'item_collections', 'tags', 'item_tags', 'links', 'attachments', 'blobs', 'docs', 'doc_updates', 'doc_pending', 'outbox_ops', 'passages', 'replica_state', 'passages_fts', 'items_fts']) {
      expect(names).toContain(table);
    }
    const fts = (opened.db.prepare("SELECT sql FROM sqlite_master WHERE name = 'passages_fts'").get() as { sql: string }).sql;
    expect(fts).toContain("tokenize='unicode61 remove_diacritics 2'");
    expect(fts).toContain("prefix='2 3'");
    const state = opened.db.prepare('SELECT enabled, confirmed, budget_bytes FROM replica_state').get() as { enabled: number; confirmed: number; budget_bytes: number };
    expect(state).toEqual({ enabled: 0, confirmed: 0, budget_bytes: 10 * 1024 ** 3 });
  });

  it('is idempotent and keeps its data across a reopen', () => {
    const dir = tmp();
    const first = openReplicaDatabase(dir, { now: NOW });
    if (first.status !== 'ready') throw new Error(first.message);
    first.db.prepare("INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES('a', 'note', 'Kept', 't', 't')").run();
    first.db.close();
    const second = openReplicaDatabase(dir, { now: NOW });
    if (second.status !== 'ready') throw new Error(second.message);
    dbs.push(second.db);
    expect(second.schemaVersion).toBe(7);
    expect(second.db.prepare('SELECT title FROM items').get()).toEqual({ title: 'Kept' });
    expect(runMigrations(second.db, REPLICA_MIGRATIONS, { backupDir: path.join(dir, 'b'), now: NOW })).toEqual({ status: 'ready', from: 7, to: 7 });
  });

  it('refuses a migration that changed after it was applied (checksum tamper)', () => {
    const dir = tmp();
    const first = openReplicaDatabase(dir, { now: NOW });
    if (first.status !== 'ready') throw new Error(first.message);
    first.db.close();
    const tampered = REPLICA_MIGRATIONS.map((m) => ({ ...m, sql: `${m.sql}\n-- edited after shipping` }));
    expect(() => openReplicaDatabase(dir, { now: NOW, migrations: tampered })).toThrow(MigrationChecksumError);
  });

  it('takes its own pre-upgrade backup in its own directory when a later migration is added', () => {
    const dir = tmp();
    const first = openReplicaDatabase(dir, { now: NOW });
    if (first.status !== 'ready') throw new Error(first.message);
    first.db.close();
    const next = [...REPLICA_MIGRATIONS, { version: 8, name: 'test-next', minReaderVersion: 1, sql: 'CREATE TABLE extra (x INTEGER) STRICT;' }];
    const upgraded = openReplicaDatabase(dir, { now: NOW, migrations: next });
    if (upgraded.status !== 'ready') throw new Error(upgraded.message);
    dbs.push(upgraded.db);
    expect(upgraded.schemaVersion).toBe(8);
    expect(getMeta(upgraded.db, 'schema_version')).toBe('8');
    expect(readdirSync(path.join(dir, 'backups-replica')).filter((f) => /^pre-v7-.*\.db$/.test(f))).toHaveLength(1);
  });

  it('reports a database a newer build wrote as incompatible, without touching it', () => {
    const db = openSqliteDatabase(':memory:');
    dbs.push(db);
    runMigrations(db, REPLICA_MIGRATIONS, { backupDir: '', now: NOW });
    db.prepare("UPDATE meta SET value = '99' WHERE key = 'min_reader_version'").run();
    expect(runMigrations(db, REPLICA_MIGRATIONS, { backupDir: '', now: NOW })).toEqual({ status: 'incompatible', storeVersion: 7, minReaderVersion: 99, supported: 7 });
  });

  it('cannot hold a vault item type, even through a direct insert (PD-176)', () => {
    const opened = openReplicaDatabase(':memory:', { now: NOW });
    if (opened.status !== 'ready') throw new Error(opened.message);
    dbs.push(opened.db);
    for (const type of ['secure-note', 'credential', 'id-record', 'other']) {
      expect(() => opened.db.prepare("INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES('v', ?, 'x', 't', 't')").run(type)).toThrow(/CHECK/);
    }
  });
  describe('version 2: bookmark type, inbox fields, bookmarks (PD-182, PD-183)', () => {
    const seedV1 = (): Db => {
      const db = openSqliteDatabase(':memory:');
      dbs.push(db);
      expect(runMigrations(db, REPLICA_MIGRATIONS.slice(0, 1), { backupDir: '', now: NOW })).toEqual({ status: 'ready', from: 0, to: 1 });
      const add = db.prepare("INSERT INTO items(item_id, type, title, needs_review, trashed_at, revision, created_at, updated_at, sync_state, base_json, conflict_of) VALUES(?, ?, ?, ?, ?, ?, 't0', ?, ?, ?, ?)");
      add.run('n1', 'note', 'Quarterly plan', 0, null, 3, 'u1', 'synced', null, null);
      add.run('f1', 'file', 'Invoice scan', 0, null, 1, 'u2', 'pending', '{"title":"x"}', null);
      add.run('r1', 'note', 'Conflict copy', 1, null, 2, '2026-12-01T00:00:00.000Z', 'synced', null, 'n1');
      add.run('r2', 'note', 'Trashed review', 1, '2026-12-02T00:00:00.000Z', 2, 'u4', 'synced', null, null);
      db.prepare("INSERT INTO item_tags(item_id, name) VALUES('n1', 'plan')").run();
      db.prepare("INSERT INTO passages(item_id, block_id, kind, text) VALUES('n1', 'b1', 'paragraph', 'budget forecast')").run();
      return db;
    };

    it('rebuilds items in place: rows, rids, sets, passages and both search indexes survive', () => {
      const db = seedV1();
      const rids = allRows<{ item_id: string; rid: number }>(db.prepare('SELECT item_id, rid FROM items ORDER BY rid'));
      expect(runMigrations(db, REPLICA_MIGRATIONS, { backupDir: path.join(tmp(), 'b'), now: NOW })).toMatchObject({ status: 'ready', from: 1, to: 7 });
      expect(allRows<{ item_id: string; rid: number }>(db.prepare('SELECT item_id, rid FROM items ORDER BY rid'))).toEqual(rids);
      const n1 = db.prepare("SELECT title, revision, sync_state, updated_at, inbox_at, inbox_reason, snoozed_until FROM items WHERE item_id = 'n1'").get();
      expect(n1).toEqual({ title: 'Quarterly plan', revision: 3, sync_state: 'synced', updated_at: 'u1', inbox_at: null, inbox_reason: null, snoozed_until: null });
      expect(db.prepare("SELECT sync_state, base_json FROM items WHERE item_id = 'f1'").get()).toEqual({ sync_state: 'pending', base_json: '{"title":"x"}' });
      expect(db.prepare("SELECT name FROM item_tags WHERE item_id = 'n1'").get()).toEqual({ name: 'plan' });
      const title = allRows<{ item_id: string }>(db.prepare('SELECT i.item_id FROM items_fts JOIN items i ON i.rid = items_fts.rowid WHERE items_fts MATCH ?'), 'quarterly');
      expect(title.map((r) => r.item_id)).toEqual(['n1']);
      expect(allRows(db.prepare("SELECT rowid FROM passages_fts WHERE passages_fts MATCH 'budget'"))).toHaveLength(1);
      // The recreated triggers keep the title index in step.
      db.prepare("UPDATE items SET title = 'Annual plan' WHERE item_id = 'n1'").run();
      expect(allRows(db.prepare("SELECT rowid FROM items_fts WHERE items_fts MATCH 'quarterly'"))).toHaveLength(0);
      expect(allRows(db.prepare("SELECT rowid FROM items_fts WHERE items_fts MATCH 'annual'"))).toHaveLength(1);
      db.prepare("DELETE FROM items WHERE item_id = 'n1'").run();
      expect(allRows(db.prepare("SELECT rowid FROM items_fts WHERE items_fts MATCH 'annual'"))).toHaveLength(0);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    });

    it('backfills the Hub inbox entry for a live needs-review item only', () => {
      const db = seedV1();
      runMigrations(db, REPLICA_MIGRATIONS, { backupDir: path.join(tmp(), 'b'), now: NOW });
      expect(db.prepare("SELECT inbox_at, inbox_reason FROM items WHERE item_id = 'r1'").get()).toEqual({ inbox_at: '2026-12-01T00:00:00.000Z', inbox_reason: 'needs-review' });
      expect(db.prepare("SELECT inbox_at, inbox_reason FROM items WHERE item_id = 'r2'").get()).toEqual({ inbox_at: null, inbox_reason: null });
    });

    it('accepts bookmarks, keeps the vault types out and guards the inbox fields', () => {
      const db = seedV1();
      runMigrations(db, REPLICA_MIGRATIONS, { backupDir: path.join(tmp(), 'b'), now: NOW });
      db.prepare("INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES('b1', 'bookmark', 'A page', 't', 't')").run();
      for (const type of ['secure-note', 'credential', 'id-record']) {
        expect(() => db.prepare("INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES('v', ?, 'x', 't', 't')").run(type)).toThrow(/CHECK/);
      }
      expect(() => db.prepare("UPDATE items SET inbox_reason = 'capture' WHERE item_id = 'b1'").run()).toThrow(/CHECK/);
      expect(() => db.prepare("UPDATE items SET inbox_at = 't', inbox_reason = 'bogus' WHERE item_id = 'b1'").run()).toThrow(/CHECK/);
      db.prepare("UPDATE items SET inbox_at = 't', inbox_reason = 'capture', snoozed_until = 's' WHERE item_id = 'b1'").run();
      db.prepare("INSERT INTO bookmarks(item_id, url, normalized_url, fetch_state, archive_state) VALUES('b1', 'https://a.example/x', 'https://a.example/x', 'pending', 'none')").run();
      expect(db.prepare("SELECT fetch_state, archive_state, final_url, archive_error FROM bookmarks WHERE item_id = 'b1'").get()).toEqual({ fetch_state: 'pending', archive_state: 'none', final_url: null, archive_error: null });
    });

    it('refuses a reader that only knows version 1 (minReaderVersion 2)', () => {
      const db = seedV1();
      runMigrations(db, REPLICA_MIGRATIONS.slice(0, 2), { backupDir: path.join(tmp(), 'b'), now: NOW });
      expect(getMeta(db, 'min_reader_version')).toBe('2');
    });
  });

  describe('version 3: document kinds, doc_id and the canvas type (PD-218, Milestone 967)', () => {
    const seedV2 = (): Db => {
      const db = openSqliteDatabase(':memory:');
      dbs.push(db);
      expect(runMigrations(db, REPLICA_MIGRATIONS.slice(0, 2), { backupDir: '', now: NOW })).toEqual({ status: 'ready', from: 0, to: 2 });
      const add = db.prepare("INSERT INTO items(item_id, type, title, needs_review, trashed_at, revision, created_at, updated_at, sync_state) VALUES(?, ?, ?, ?, ?, ?, 't0', ?, ?)");
      add.run('n1', 'note', 'Quarterly plan', 1, null, 3, '2026-12-01T00:00:00.000Z', 'synced');
      add.run('b1', 'bookmark', 'A page', 0, null, 1, 'u2', 'pending');
      db.prepare("INSERT INTO passages(item_id, block_id, kind, text) VALUES('n1', 'b1', 'paragraph', 'budget forecast')").run();
      db.prepare("INSERT INTO docs(item_id, base_seq, snapshot, last_seq, remote_seq, derived_stale, last_error, updated_at) VALUES('n1', 2, x'0a0b', 4, 6, 1, 'oops', 'd1')").run();
      db.prepare("INSERT INTO docs(item_id, updated_at) VALUES('b1', 'd2')").run();
      const upd = db.prepare('INSERT INTO doc_updates(item_id, seq, bytes) VALUES(?, ?, ?)');
      upd.run('n1', 3, Uint8Array.of(3)); upd.run('n1', 4, Uint8Array.of(4));
      const pend = db.prepare("INSERT INTO doc_pending(item_id, local_id, op_id, bytes, state, reason, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)");
      pend.run('n1', 1, 'op-1', Uint8Array.of(9), 'pending', null, 'c1'); pend.run('n1', 2, 'op-2', Uint8Array.of(8), 'failed', 'bad', 'c2');
      return db;
    };

    it('turns every existing document into a note-body with the derived doc_id, keeping every column, update and pending row', () => {
      const db = seedV2();
      expect(runMigrations(db, REPLICA_MIGRATIONS.slice(0, 3), { backupDir: path.join(tmp(), 'b'), now: NOW })).toMatchObject({ status: 'ready', from: 2, to: 3 });
      expect(getMeta(db, 'min_reader_version')).toBe('3');
      const rows = allRows<Record<string, unknown>>(db.prepare('SELECT doc_id, item_id, kind, base_seq, last_seq, remote_seq, derived_stale, last_error, updated_at, hex(snapshot) AS snapshot FROM docs ORDER BY doc_id'));
      expect(rows).toEqual([
        { doc_id: 'note-body:b1', item_id: 'b1', kind: 'note-body', base_seq: 0, last_seq: 0, remote_seq: 0, derived_stale: 0, last_error: null, updated_at: 'd2', snapshot: '' },
        { doc_id: 'note-body:n1', item_id: 'n1', kind: 'note-body', base_seq: 2, last_seq: 4, remote_seq: 6, derived_stale: 1, last_error: 'oops', updated_at: 'd1', snapshot: '0A0B' },
      ]);
      // The rule is the shared TypeScript one, not a second spelling of it.
      for (const r of rows) expect(r['doc_id']).toBe(noteBodyDocId(r['item_id'] as string));
      expect(allRows(db.prepare('SELECT doc_id, item_id, seq FROM doc_updates ORDER BY seq'))).toEqual([
        { doc_id: 'note-body:n1', item_id: 'n1', seq: 3 }, { doc_id: 'note-body:n1', item_id: 'n1', seq: 4 },
      ]);
      expect(allRows(db.prepare('SELECT doc_id, item_id, local_id, op_id, state, reason, created_at FROM doc_pending ORDER BY local_id'))).toEqual([
        { doc_id: 'note-body:n1', item_id: 'n1', local_id: 1, op_id: 'op-1', state: 'pending', reason: null, created_at: 'c1' },
        { doc_id: 'note-body:n1', item_id: 'n1', local_id: 2, op_id: 'op-2', state: 'failed', reason: 'bad', created_at: 'c2' },
      ]);
    });

    it('rebuilds items with canvas in place: rows, rids, passages and both search indexes survive', () => {
      const db = seedV2();
      const rids = allRows<{ item_id: string; rid: number }>(db.prepare('SELECT item_id, rid FROM items ORDER BY rid'));
      runMigrations(db, REPLICA_MIGRATIONS, { backupDir: path.join(tmp(), 'b'), now: NOW });
      expect(allRows(db.prepare('SELECT item_id, rid FROM items ORDER BY rid'))).toEqual(rids);
      expect(db.prepare("SELECT title, revision, inbox_at, inbox_reason FROM items WHERE item_id = 'n1'").get())
        .toEqual({ title: 'Quarterly plan', revision: 3, inbox_at: null, inbox_reason: null });
      expect(db.prepare("SELECT sync_state FROM items WHERE item_id = 'b1'").get()).toEqual({ sync_state: 'pending' });
      expect(allRows(db.prepare("SELECT rowid FROM passages_fts WHERE passages_fts MATCH 'budget'"))).toHaveLength(1);
      expect(allRows<{ item_id: string }>(db.prepare('SELECT i.item_id FROM items_fts JOIN items i ON i.rid = items_fts.rowid WHERE items_fts MATCH ?'), 'quarterly').map((r) => r.item_id)).toEqual(['n1']);
      // A canvas is accepted and its title is indexed by the recreated triggers; the vault types stay out.
      db.prepare("INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES('c1', 'canvas', 'Whiteboard sketch', 't', 't')").run();
      expect(allRows(db.prepare("SELECT rowid FROM items_fts WHERE items_fts MATCH 'whiteboard'"))).toHaveLength(1);
      for (const type of ['secure-note', 'credential', 'id-record']) {
        expect(() => db.prepare("INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES('v', ?, 'x', 't', 't')").run(type)).toThrow(/CHECK/);
      }
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    });

    it('holds the three kinds and refuses anything else; a layer may be ownerless, a body or canvas may not', () => {
      const db = seedV2();
      runMigrations(db, REPLICA_MIGRATIONS, { backupDir: path.join(tmp(), 'b'), now: NOW });
      const insert = db.prepare("INSERT INTO docs(doc_id, item_id, kind, updated_at) VALUES(?, ?, ?, 'd')");
      insert.run('canvas:c1', 'c1', 'canvas');
      insert.run(pdfAnnotationsDocId('att1', 'a'.repeat(64)), null, 'pdf-annotations');
      expect(() => insert.run('x:1', '1', 'other')).toThrow(/CHECK/);
      expect(() => insert.run('canvas:c2', null, 'canvas')).toThrow(/CHECK/);
      expect(() => insert.run('note-body:n1', 'n1', 'note-body')).toThrow(/UNIQUE|PRIMARY/);
      // doc_updates and doc_pending are numbered per document, not per item.
      db.prepare("INSERT INTO doc_updates(doc_id, item_id, seq, bytes) VALUES('canvas:c1', 'c1', 3, x'01')").run();
      expect(() => db.prepare("INSERT INTO doc_updates(doc_id, item_id, seq, bytes) VALUES('note-body:n1', 'n1', 3, x'01')").run()).toThrow(/UNIQUE|PRIMARY/);
    });
  });
  describe('version 4: derived passages (PD-232, Milestone 988)', () => {
    const seedV3 = (): Db => {
      const db = openSqliteDatabase(':memory:');
      dbs.push(db);
      expect(runMigrations(db, REPLICA_MIGRATIONS.slice(0, 3), { backupDir: '', now: NOW })).toEqual({ status: 'ready', from: 0, to: 3 });
      db.prepare("INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES('n1', 'note', 'Quarterly plan', 't', 't')").run();
      db.prepare("INSERT INTO passages(item_id, block_id, kind, text) VALUES('n1', 'b1', 'paragraph', 'budget forecast')").run();
      return db;
    };

    it('adds origin, page and attachment_id: existing passages become doc rows, still found by the same index, and a reader of version 3 is refused', () => {
      const db = seedV3();
      expect(runMigrations(db, REPLICA_MIGRATIONS.slice(0, 4), { backupDir: path.join(tmp(), 'b'), now: NOW })).toMatchObject({ status: 'ready', from: 3, to: 4 });
      expect(getMeta(db, 'min_reader_version')).toBe('4');
      expect(db.prepare('SELECT block_id, kind, origin, page, attachment_id FROM passages').get()).toEqual({ block_id: 'b1', kind: 'paragraph', origin: 'doc', page: 0, attachment_id: null });
      expect(allRows(db.prepare("SELECT rowid FROM passages_fts WHERE passages_fts MATCH 'budget'"))).toHaveLength(1);
      db.prepare("INSERT INTO passages(item_id, block_id, kind, text, origin, page, attachment_id) VALUES('n1', 'p4.art', 'ocr', 'scanned pelican census', 'feed', 4, 'att1')").run();
      expect(allRows(db.prepare("SELECT rowid FROM passages_fts WHERE passages_fts MATCH 'pelican'"))).toHaveLength(1);
      expect(() => db.prepare("INSERT INTO passages(item_id, block_id, kind, text, origin) VALUES('n1', 'x', 'ocr', 'y', 'elsewhere')").run()).toThrow(/CHECK/);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    });
  });
  describe('version 5: structure and the note-like item kinds (PD-243 to PD-246, Milestone 1006)', () => {
    const seedV4 = (): Db => {
      const db = openSqliteDatabase(':memory:');
      dbs.push(db);
      expect(runMigrations(db, REPLICA_MIGRATIONS.slice(0, 4), { backupDir: '', now: NOW })).toEqual({ status: 'ready', from: 0, to: 4 });
      const add = db.prepare("INSERT INTO items(item_id, type, title, needs_review, trashed_at, revision, created_at, updated_at, sync_state, base_json, inbox_at, inbox_reason) VALUES(?, ?, ?, ?, ?, ?, 't0', ?, ?, ?, ?, ?)");
      add.run('n1', 'note', 'Quarterly plan', 0, null, 3, 'u1', 'synced', null, null, null);
      add.run('f1', 'file', 'Invoice scan', 0, null, 1, 'u2', 'pending', '{"title":"x"}', null, null);
      add.run('b1', 'bookmark', 'A page', 0, null, 2, 'u3', 'synced', null, '2026-12-01T00:00:00.000Z', 'capture');
      add.run('c1', 'canvas', 'Whiteboard sketch', 0, '2026-12-02T00:00:00.000Z', 1, 'u4', 'synced', null, null, null);
      db.prepare("INSERT INTO item_tags(item_id, name) VALUES('n1', 'plan')").run();
      db.prepare("INSERT INTO passages(item_id, block_id, kind, text) VALUES('n1', 'b1', 'paragraph', 'budget forecast')").run();
      db.prepare("INSERT INTO docs(doc_id, item_id, kind, remote_seq, updated_at) VALUES('note-body:n1', 'n1', 'note-body', 2, 'd1')").run();
      return db;
    };
    const upgrade = (db: Db) => runMigrations(db, REPLICA_MIGRATIONS.slice(0, 5), { backupDir: path.join(tmp(), 'b'), now: NOW });

    it('keeps every row, rid, set, document and passage, and both search indexes; type_id starts NULL', () => {
      const db = seedV4();
      const before = allRows<Record<string, unknown>>(db.prepare('SELECT * FROM items ORDER BY rid'));
      expect(upgrade(db)).toMatchObject({ status: 'ready', from: 4, to: 5 });
      expect(getMeta(db, 'min_reader_version')).toBe('5');
      const after = allRows<Record<string, unknown>>(db.prepare('SELECT * FROM items ORDER BY rid'));
      expect(after.map((r) => ({ ...r, type_id: undefined }))).toEqual(before.map((r) => ({ ...r, type_id: undefined })));
      for (const r of after) expect(r['type_id']).toBeNull();
      expect(allRows(db.prepare('SELECT item_id, name FROM item_tags'))).toEqual([{ item_id: 'n1', name: 'plan' }]);
      expect(db.prepare("SELECT remote_seq FROM docs WHERE doc_id = 'note-body:n1'").get()).toEqual({ remote_seq: 2 });
      expect(allRows(db.prepare("SELECT rowid FROM passages_fts WHERE passages_fts MATCH 'budget'"))).toHaveLength(1);
      expect(allRows<{ item_id: string }>(db.prepare('SELECT i.item_id FROM items_fts JOIN items i ON i.rid = items_fts.rowid WHERE items_fts MATCH ?'), 'whiteboard').map((r) => r.item_id)).toEqual(['c1']);
      // The recreated triggers keep the title index in step and the indexes are back.
      db.prepare("UPDATE items SET title = 'Annual plan' WHERE item_id = 'n1'").run();
      expect(allRows(db.prepare("SELECT rowid FROM items_fts WHERE items_fts MATCH 'quarterly'"))).toHaveLength(0);
      expect(allRows(db.prepare("SELECT rowid FROM items_fts WHERE items_fts MATCH 'annual'"))).toHaveLength(1);
      const indexes = allRows<{ name: string }>(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'items' AND name NOT LIKE 'sqlite_%' ORDER BY name")).map((r) => r.name);
      expect(indexes).toEqual(['items_inbox', 'items_review', 'items_trashed', 'items_type_id', 'items_updated']);
      expect(allRows(db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'items' ORDER BY name"))).toEqual([{ name: 'items_fts_ad' }, { name: 'items_fts_ai' }, { name: 'items_fts_au' }]);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    });

    it('admits the five new kinds with their titles indexed, keeps the vault out, and allows type_id on a note only', () => {
      const db = seedV4();
      upgrade(db);
      for (const type of ['task', 'journal', 'flashcard', 'person', 'event']) {
        db.prepare("INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES(?, ?, ?, 't', 't')").run(`k-${type}`, type, `Pelican ${type}`);
      }
      expect(allRows(db.prepare("SELECT rowid FROM items_fts WHERE items_fts MATCH 'pelican'"))).toHaveLength(5);
      for (const type of ['secure-note', 'credential', 'id-record', 'other']) {
        expect(() => db.prepare("INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES('v', ?, 'x', 't', 't')").run(type)).toThrow(/CHECK/);
      }
      db.prepare("INSERT INTO items(item_id, type, type_id, title, created_at, updated_at) VALUES('typed', 'note', 'some-type', 'x', 't', 't')").run();
      expect(() => db.prepare("INSERT INTO items(item_id, type, type_id, title, created_at, updated_at) VALUES('bad', 'task', 'some-type', 'x', 't', 't')").run()).toThrow(/CHECK/);
    });

    it('seeds the nine builtin types exactly as the portable seed (and the Hub) states them, and a fresh open has them too', () => {
      const fresh = openReplicaDatabase(':memory:', { now: NOW });
      if (fresh.status !== 'ready') throw new Error(fresh.message);
      dbs.push(fresh.db);
      const upgraded = seedV4();
      upgrade(upgraded);
      for (const db of [fresh.db, upgraded]) {
        const rows = allRows<Record<string, unknown>>(db.prepare('SELECT * FROM item_types ORDER BY position'));
        expect(rows).toEqual(BUILTIN_ITEM_TYPES.map((t) => ({
          id: t.id, name: t.name, icon: t.icon, base_kind: t.baseKind, body_template: null, default_notebook_id: null, builtin: 1, position: t.position, revision: 1,
          created_at: BUILTIN_ITEM_TYPE_SEEDED_AT, updated_at: BUILTIN_ITEM_TYPE_SEEDED_AT, deleted_at: null, needs_review: 0, conflict_of: null,
        })));
        expect(allRows(db.prepare('SELECT id FROM property_defs'))).toEqual([]);
      }
    });

    it('creates the structure tables with the Hub\'s CHECKs, and no foreign keys or UNIQUE name indexes', () => {
      const db = seedV4();
      upgrade(db);
      const insertType = db.prepare("INSERT INTO item_types(id, name, base_kind, created_at, updated_at) VALUES(?, ?, ?, 't', 't')");
      insertType.run('owner-1', 'Recipe', 'note');
      insertType.run('owner-2', 'Recipe', 'note'); // uniqueness is the Hub's rule, not the replica's
      expect(() => insertType.run('owner-3', 'Bad', 'file')).toThrow(/CHECK/);
      expect(() => insertType.run('builtin:x', 'Bad', 'note')).toThrow(/CHECK/);
      expect(() => insertType.run('owner-4', '  ', 'note')).toThrow(/CHECK/);
      const insertDef = db.prepare("INSERT INTO property_defs(id, type_id, name, kind, config, created_at, updated_at) VALUES(?, ?, 'P', ?, ?, 't', 't')");
      insertDef.run('d1', 'no-such-type', 'text', '{}'); // no foreign key
      expect(() => insertDef.run('d2', 'owner-1', 'bogus', '{}')).toThrow(/CHECK/);
      expect(() => insertDef.run('d3', 'owner-1', 'text', '[]')).toThrow(/CHECK/);
      insertDef.run('f1', 'owner-1', 'formula', '{"source":"1"}');
      const insertValue = db.prepare('INSERT INTO item_properties(item_id, property_id, value_text, value_number, value_bool, value_date, value_json, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, \'t\')');
      insertValue.run('n1', 'd1', 'x', null, null, null, null);
      expect(() => insertValue.run('n1', 'd1', 'x', null, null, null, null)).toThrow(/UNIQUE|PRIMARY/);
      expect(() => insertValue.run('n1', 'd9', 'x', 1, null, null, null)).toThrow(/CHECK/); // two value columns
      expect(() => insertValue.run('n1', 'd9', null, null, null, null, null)).toThrow(/CHECK/); // none
      expect(() => insertValue.run('n1', 'd9', null, null, null, null, 'not json')).toThrow(/CHECK/);
      expect(() => insertValue.run('n1', 'f1', null, 2, null, null, null)).toThrow(/computed, never stored/);
      const insertView = db.prepare("INSERT INTO views(id, name, kind, source, page_size, created_at, updated_at) VALUES(?, 'V', ?, ?, ?, 't', 't')");
      insertView.run('v1', 'board', '{"kind":"all"}', 50);
      expect(() => insertView.run('v2', 'chart', '{"kind":"all"}', 50)).toThrow(/CHECK/);
      expect(() => insertView.run('v3', 'list', '{"kind":"all"}', 201)).toThrow(/CHECK/);
      db.prepare("INSERT INTO saved_searches(id, name, created_at, updated_at) VALUES('s1', 'S', 't', 't')").run();
      expect(allRows(db.prepare("SELECT m.name FROM sqlite_master m, pragma_foreign_key_list(m.name) WHERE m.type = 'table'"))).toEqual([]);
      expect(allRows(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND sql LIKE 'CREATE UNIQUE%'"))).toEqual([]);
    });

    it('refuses a reader that only knows version 4 (minReaderVersion 5)', () => {
      const db = seedV4();
      upgrade(db);
      expect(getMeta(db, 'min_reader_version')).toBe('5');
      expect(runMigrations(db, REPLICA_MIGRATIONS.slice(0, 4), { backupDir: '', now: NOW })).toMatchObject({ status: 'incompatible', storeVersion: 5, supported: 4 });
    });
  });

  describe('version 6: completions, reminders, flashcards and pending properties (PD-247 to PD-250, Milestone 1021)', () => {
    const seedV5 = (): Db => {
      const db = openSqliteDatabase(':memory:');
      dbs.push(db);
      expect(runMigrations(db, REPLICA_MIGRATIONS.slice(0, 5), { backupDir: '', now: NOW })).toEqual({ status: 'ready', from: 0, to: 5 });
      db.prepare("INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES('t1', 'task', 'Pay rent', 't', 't')").run();
      return db;
    };
    const upgrade = (db: Db) => runMigrations(db, REPLICA_MIGRATIONS.slice(0, 6), { backupDir: path.join(tmp(), 'b'), now: NOW });

    it('adds the tables and the owner key and keeps every existing row', () => {
      const db = seedV5();
      expect(upgrade(db)).toMatchObject({ status: 'ready', from: 5, to: 6 });
      expect(getMeta(db, 'min_reader_version')).toBe('6');
      expect(db.prepare("SELECT title FROM items WHERE item_id = 't1'").get()).toEqual({ title: 'Pay rent' });
      const names = allRows<{ name: string }>(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")).map((r) => r.name);
      for (const table of ['task_completions', 'reminders', 'card_state', 'card_reviews', 'property_pending']) expect(names).toContain(table);
      expect(db.prepare('SELECT owner_key FROM replica_state WHERE id = 1').get()).toEqual({ owner_key: null });
      db.prepare("UPDATE replica_state SET owner_key = 'owner-1' WHERE id = 1").run();
      expect(() => db.prepare("UPDATE replica_state SET owner_key = '' WHERE id = 1").run()).toThrow(/CHECK/);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(allRows(db.prepare("SELECT m.name FROM sqlite_master m, pragma_foreign_key_list(m.name) WHERE m.type = 'table'"))).toEqual([]);
    });

    it('keeps the log append-only in shape: a review needs a rating and no target, an undo the reverse', () => {
      const db = seedV5();
      upgrade(db);
      const insert = db.prepare('INSERT INTO card_reviews(id, item_id, ordinal, kind, rating, reviewed_at, duration_ms, state_before, target_id) VALUES(?, ?, ?, ?, ?, ?, 0, ?, ?)');
      insert.run('r1', 'f1', 0, 'review', 3, '2026-12-14T10:00:00.000Z', '{"state":"new"}', null);
      insert.run('u1', 'f1', 0, 'undo', null, '2026-12-14T10:01:00.000Z', null, 'r1');
      expect(() => insert.run('r2', 'f1', 0, 'review', null, '2026-12-14T10:00:00.000Z', null, null)).toThrow(/CHECK/);
      expect(() => insert.run('r3', 'f1', 0, 'review', 5, '2026-12-14T10:00:00.000Z', null, null)).toThrow(/CHECK/);
      expect(() => insert.run('u2', 'f1', 0, 'undo', 3, '2026-12-14T10:01:00.000Z', null, 'r1')).toThrow(/CHECK/);
      expect(() => insert.run('r1', 'f1', 0, 'review', 3, '2026-12-14T10:00:00.000Z', null, null)).toThrow(/UNIQUE|PRIMARY/);
      expect(() => insert.run('bad id', 'f1', 0, 'review', 3, '2026-12-14T10:00:00.000Z', null, null)).toThrow(/CHECK/);
    });

    it('keys a card by item and ordinal, a completion and a reminder by id, a pending property by item and property', () => {
      const db = seedV5();
      upgrade(db);
      const card = "INSERT INTO card_state(item_id, ordinal, card_key, kind, due, stability, difficulty, elapsed_days, scheduled_days, learning_step, reps, lapses, state, last_review, updated_at, revision) VALUES('f1', ?, NULL, 'basic', '2026-12-14T10:00:00.000Z', 0, 0, 0, 0, 0, 0, 0, 'new', NULL, 'u', 1)";
      db.prepare(card).run(0);
      expect(() => db.prepare(card).run(0)).toThrow(/UNIQUE|PRIMARY/);
      expect(() => db.prepare(card).run(99)).toThrow(/CHECK/);
      db.prepare("INSERT INTO task_completions(id, task_id, completed_at, satisfied_due) VALUES('c1', 't1', '2026-12-14T10:00:00.000Z', NULL)").run();
      expect(() => db.prepare("INSERT INTO task_completions(id, task_id, completed_at, satisfied_due) VALUES('c1', 't1', '2026-12-14T10:00:00.000Z', NULL)").run()).toThrow(/UNIQUE|PRIMARY/);
      db.prepare("INSERT INTO reminders(id, item_id, kind, at, state, updated_at) VALUES('rem:t1:due:0', 't1', 'due', '2026-12-20T09:00:00.000Z', 'pending', '2026-12-14T10:00:00.000Z')").run();
      expect(() => db.prepare("INSERT INTO reminders(id, item_id, kind, at, state, updated_at) VALUES('r2', 't1', 'weekly', '2026-12-20T09:00:00.000Z', 'pending', '2026-12-14T10:00:00.000Z')").run()).toThrow(/CHECK/);
      db.prepare("INSERT INTO property_pending(item_id, property_id, base_json, base_revision) VALUES('t1', 'builtin:task:due', NULL, 0)").run();
      expect(() => db.prepare("INSERT INTO property_pending(item_id, property_id, base_json, base_revision) VALUES('t1', 'builtin:task:due', NULL, 0)").run()).toThrow(/UNIQUE|PRIMARY/);
    });

    it('refuses a reader that only knows version 5 (minReaderVersion 6)', () => {
      const db = seedV5();
      upgrade(db);
      expect(getMeta(db, 'min_reader_version')).toBe('6');
      expect(runMigrations(db, REPLICA_MIGRATIONS.slice(0, 5), { backupDir: '', now: NOW })).toMatchObject({ status: 'incompatible', storeVersion: 6, supported: 5 });
    });
  });

  describe('version 7: comments, marks, pins, resurfacing and linked titles (32-SS6, Milestone 1080)', () => {
    const seedV6 = (): Db => {
      const db = openSqliteDatabase(':memory:');
      dbs.push(db);
      expect(runMigrations(db, REPLICA_MIGRATIONS.slice(0, 6), { backupDir: '', now: NOW })).toEqual({ status: 'ready', from: 0, to: 6 });
      const item = db.prepare("INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES(?, 'note', ?, 't', 't')");
      item.run('n1', 'Source');
      item.run('n2', 'Zeppelin');
      db.prepare("INSERT INTO passages(item_id, block_id, kind, text) VALUES('n1', 'b1', 'paragraph', 'see the')").run();
      db.prepare("INSERT INTO links(link_id, kind, source, from_item_id, from_block_id, to_item_id, created_at) VALUES('l1', 'wikilink', 'wikilink', 'n1', 'b1', 'n2', 't')").run();
      db.prepare('UPDATE replica_state SET feed_seq = 41, head_seq = 41').run();
      return db;
    };
    const found = (db: Db, match: string): number => (db.prepare('SELECT COUNT(*) AS n FROM link_text_fts WHERE link_text_fts MATCH ?').get(match) as { n: number }).n;

    it('adds the tables and columns, resets the feed cursor, indexes the existing links and refuses a version 6 reader', () => {
      const db = seedV6();
      expect(runMigrations(db, REPLICA_MIGRATIONS, { backupDir: path.join(tmp(), 'b'), now: NOW })).toMatchObject({ status: 'ready', from: 6, to: 7 });
      expect(getMeta(db, 'min_reader_version')).toBe('7');
      expect(db.prepare('SELECT feed_seq, head_seq FROM replica_state WHERE id = 1').get()).toEqual({ feed_seq: 0, head_seq: 41 });
      expect(db.prepare("SELECT pins, resurface, owner_base_json FROM items WHERE item_id = 'n1'").get()).toEqual({ pins: null, resurface: null, owner_base_json: null });
      const names = allRows<{ name: string }>(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")).map((r) => r.name);
      for (const table of ['comment_threads', 'comments', 'marks', 'removed_links', 'link_text']) expect(names).toContain(table);
      expect(found(db, 'see zeppelin')).toBe(1);
      expect(runMigrations(db, REPLICA_MIGRATIONS.slice(0, 6), { backupDir: '', now: NOW })).toMatchObject({ status: 'incompatible', storeVersion: 7, supported: 6 });
    });

    it('keeps the linked-title index through a rename, a late target, a re-derive and a lost link', () => {
      const db = seedV6();
      runMigrations(db, REPLICA_MIGRATIONS, { backupDir: path.join(tmp(), 'b'), now: NOW });
      db.prepare("UPDATE items SET title = 'Dirigible' WHERE item_id = 'n2'").run();
      expect([found(db, 'zeppelin'), found(db, 'dirigible')]).toEqual([0, 1]);
      // A link whose target has not arrived yet is indexed when it does.
      db.prepare("INSERT INTO links(link_id, kind, source, from_item_id, from_block_id, to_item_id, created_at) VALUES('l2', 'wikilink', 'wikilink', 'n1', 'b2', 'n3', 't')").run();
      db.prepare("INSERT INTO items(item_id, type, title, created_at, updated_at) VALUES('n3', 'note', 'Balloon', 't', 't')").run();
      expect(found(db, 'balloon')).toBe(1);
      db.prepare("DELETE FROM passages WHERE item_id = 'n1'").run();
      expect([found(db, 'see'), found(db, 'dirigible')]).toEqual([0, 1]);
      db.prepare("INSERT INTO passages(item_id, block_id, kind, text) VALUES('n1', 'b1', 'paragraph', 'behold the')").run();
      expect(found(db, 'behold dirigible')).toBe(1);
      db.prepare("DELETE FROM links WHERE link_id = 'l2'").run();
      db.prepare("UPDATE links SET to_item_id = NULL WHERE link_id = 'l1'").run();
      expect([found(db, 'dirigible'), found(db, 'balloon'), found(db, 'behold')]).toEqual([0, 0, 0]);
      db.prepare("INSERT INTO link_text_fts(link_text_fts) VALUES('integrity-check')").run();
    });
  });
});
