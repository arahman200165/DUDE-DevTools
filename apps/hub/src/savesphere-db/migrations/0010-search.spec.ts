import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checksumOf, getMeta } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../open.js';
import { SAVESPHERE_FTS_TABLE_NAMES, SAVESPHERE_FTS_TABLES, checkSearchIndex, clearSearchIndex, rebuildSearchIndex } from '../search-index.js';
import { SAVESPHERE_MIGRATIONS } from './index.js';
import { saveSphereMigration0010 } from './0010-search.js';

const T = '2026-12-06T00:00:00.000Z';

function openReady(dir = mkdtempSync(path.join(os.tmpdir(), 'ss-0010-')), migrations = SAVESPHERE_MIGRATIONS): { db: Db; close: () => void; dir: string } {
  const opened = openSaveSphereDb(hubPaths(dir), { migrations });
  if (opened.status !== 'ready') throw new Error('expected ready');
  return { db: opened.store.db, close: () => opened.store.close(), dir };
}
const item = (db: Db, id: string, title: string, type = 'note'): void => {
  db.prepare('INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, ?, ?, ?, ?)').run(id, type, title, T, T);
};
const passage = (db: Db, itemId: string, ordinal: number, text: string): void => {
  db.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, ?, ?, 'paragraph', ?, 'h')").run(itemId, ordinal, `b${ordinal}`, text);
};
const titleHits = (db: Db, term: string): string[] =>
  (db.prepare('SELECT i.id AS id FROM items_fts JOIN items i ON i.rowid = items_fts.rowid WHERE items_fts MATCH ? ORDER BY i.id').all(term) as Array<{ id: string }>).map((r) => r.id);
const passageHits = (db: Db, term: string): string[] =>
  (db.prepare('SELECT b.item_id AS id FROM doc_blocks_fts JOIN doc_blocks b ON b.rowid = doc_blocks_fts.rowid WHERE doc_blocks_fts MATCH ? ORDER BY b.item_id, b.ordinal').all(term) as Array<{ id: string }>).map((r) => r.id);

describe('savesphere.db migration 0010 search', () => {
  it('is registered tenth and floors the reader at 10', () => {
    expect(SAVESPHERE_MIGRATIONS[9]).toBe(saveSphereMigration0010);
    expect(saveSphereMigration0010).toMatchObject({ version: 10, name: 'search', minReaderVersion: 10 });
  });

  it('keeps its checksum (a shipped migration is never edited)', () => {
    expect(checksumOf(saveSphereMigration0010)).toBe('0e645666ebeef8a91a2dd65c89a01cfacf322ffc201e84c2ee5f208913d400d8');
  });

  it('upgrades a store at version 9 and builds the index from the content it already holds; an older Hub refuses the result', () => {
    const before = openReady(undefined, SAVESPHERE_MIGRATIONS.slice(0, 9));
    expect(getMeta(before.db, 'schema_version')).toBe('9');
    item(before.db, 'a', 'Tide tables');
    passage(before.db, 'a', 0, 'low water at dawn');
    before.close();
    const after = openReady(before.dir, SAVESPHERE_MIGRATIONS.slice(0, 10));
    expect(getMeta(after.db, 'schema_version')).toBe('10');
    expect(getMeta(after.db, 'min_reader_version')).toBe('10');
    expect(titleHits(after.db, 'tide')).toEqual(['a']);
    expect(passageHits(after.db, 'dawn')).toEqual(['a']);
    checkSearchIndex(after.db);
    after.close();
    expect(openSaveSphereDb(hubPaths(before.dir), { migrations: SAVESPHERE_MIGRATIONS.slice(0, 9) }).status).toBe('incompatible');
  });

  it('creates both external-content indexes with the unicode61 tokenizer and prefix indexes, and no text of its own', () => {
    const { db, close } = openReady();
    const sql = (name: string): string => (db.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(name) as { sql: string }).sql;
    for (const table of SAVESPHERE_FTS_TABLES) {
      expect(sql(table)).toContain("tokenize = 'unicode61 remove_diacritics 2'");
      expect(sql(table)).toContain("prefix = '2 3'");
    }
    expect(sql('doc_blocks_fts')).toContain("content = 'doc_blocks'");
    expect(sql('items_fts')).toContain("content = 'items'");
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%fts%' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name);
    expect(names).toEqual([...SAVESPHERE_FTS_TABLE_NAMES].sort());
    expect(names.some((n) => n.endsWith('_content'))).toBe(false); // external content: no copy of the text
    close();
  });

  it('keeps passages in step through insert, update, delete and the cascade of a purge', () => {
    const { db, close } = openReady();
    item(db, 'a', 'Alpha');
    passage(db, 'a', 0, 'first passage about otters');
    passage(db, 'a', 1, 'second passage about badgers');
    expect(passageHits(db, 'otters')).toEqual(['a']);
    db.prepare("UPDATE doc_blocks SET text = 'second passage about foxes' WHERE item_id = 'a' AND ordinal = 1").run();
    expect(passageHits(db, 'badgers')).toEqual([]);
    expect(passageHits(db, 'foxes')).toEqual(['a']);
    db.prepare("DELETE FROM doc_blocks WHERE item_id = 'a' AND ordinal = 0").run();
    expect(passageHits(db, 'otters')).toEqual([]);
    checkSearchIndex(db);
    db.prepare("DELETE FROM items WHERE id = 'a'").run(); // cascade removes the remaining passage
    expect(passageHits(db, 'foxes')).toEqual([]);
    expect(titleHits(db, 'alpha')).toEqual([]);
    checkSearchIndex(db);
    close();
  });

  it('keeps titles in step, ignores an update that leaves the title alone and folds case and diacritics', () => {
    const { db, close } = openReady();
    item(db, 'a', 'Café menu');
    expect(titleHits(db, 'CAFE')).toEqual(['a']);
    expect(titleHits(db, 'caf*')).toEqual(['a']);
    db.prepare("UPDATE items SET pinned = 1, updated_at = '2026-12-07T00:00:00.000Z' WHERE id = 'a'").run();
    expect(titleHits(db, 'menu')).toEqual(['a']);
    db.prepare("UPDATE items SET title = 'Bistro list' WHERE id = 'a'").run();
    expect(titleHits(db, 'menu')).toEqual([]);
    expect(titleHits(db, 'bistro')).toEqual(['a']);
    checkSearchIndex(db);
    close();
  });

  it('never indexes a vault type: the items CHECK refuses one, and the title triggers are guarded by type besides', () => {
    const { db, close } = openReady();
    for (const type of ['secure-note', 'credential', 'id-record']) expect(() => item(db, `v-${type}`, 'secret title', type)).toThrow();
    expect(titleHits(db, 'secret')).toEqual([]);
    for (const trigger of ['items_fts_ai', 'items_fts_ad', 'items_fts_au']) {
      const sql = (db.prepare('SELECT sql FROM sqlite_master WHERE name = ?').get(trigger) as { sql: string }).sql;
      expect(sql, trigger).toContain("IN ('note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event')"); // 0010 guarded note and file; 0015 recreates the triggers and adds bookmark; 0026 adds canvas; 0028 the five 32-SS5 kinds
    }
    close();
  });

  it('clears and rebuilds from the content tables: cleared means empty and still valid, rebuilt means identical', () => {
    const { db, close } = openReady();
    item(db, 'a', 'Gardening');
    item(db, 'b', 'Pottery', 'file');
    passage(db, 'a', 0, 'compost and mulch');
    clearSearchIndex(db);
    expect(titleHits(db, 'gardening')).toEqual([]);
    expect(passageHits(db, 'compost')).toEqual([]);
    for (const table of SAVESPHERE_FTS_TABLES) expect((db.prepare(`SELECT COUNT(*) AS n FROM ${table}_docsize`).get() as { n: number }).n).toBe(0);
    rebuildSearchIndex(db);
    expect(titleHits(db, 'gardening')).toEqual(['a']);
    expect(titleHits(db, 'pottery')).toEqual(['b']);
    expect(passageHits(db, 'mulch')).toEqual(['a']);
    checkSearchIndex(db);
    close();
  });
});
