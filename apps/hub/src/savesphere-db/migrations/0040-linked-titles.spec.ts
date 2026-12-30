import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checksumOf, getMeta } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../open.js';
import { checkSearchIndex, rebuildSearchIndex } from '../search-index.js';
import { SAVESPHERE_MIGRATIONS } from './index.js';
import { saveSphereMigration0040 } from './0040-linked-titles.js';

const T = '2026-12-29T00:00:00.000Z';

function openReady(migrations = SAVESPHERE_MIGRATIONS, dir = mkdtempSync(path.join(os.tmpdir(), 'ss-0040-'))): { db: Db; close: () => void; dir: string } {
  const opened = openSaveSphereDb(hubPaths(dir), { migrations });
  if (opened.status !== 'ready') throw new Error('expected ready');
  return { db: opened.store.db, close: () => opened.store.close(), dir };
}

const found = (db: Db, match: string): number => (db.prepare('SELECT COUNT(*) AS n FROM doc_link_text_fts WHERE doc_link_text_fts MATCH ?').get(match) as { n: number }).n;

function seed(db: Db): void {
  const item = db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, 'note', ?, ?, ?)");
  item.run('from', 'Source', T, T);
  item.run('to', 'Zeppelin', T, T);
  db.prepare("INSERT INTO links(id, from_item_id, from_block_id, to_item_id, target_text, kind, source, created_at) VALUES('l1', 'from', 'b1', 'to', 'Zeppelin', 'wikilink', 'wikilink', ?)").run(T);
  db.prepare("INSERT INTO doc_link_text(item_id, block_id, text, titles) VALUES('from', 'b1', 'see the', 'Zeppelin')").run();
}

describe('savesphere.db migration 0040 linked titles', () => {
  it('is registered fortieth, floors the reader at 40 and upgrades a store at version 39', () => {
    expect(SAVESPHERE_MIGRATIONS[39]).toBe(saveSphereMigration0040);
    expect(saveSphereMigration0040).toMatchObject({ version: 40, name: 'linked-titles', minReaderVersion: 40 });
    expect(checksumOf(saveSphereMigration0040)).toMatch(/^[0-9a-f]{64}$/);
    const before = openReady(SAVESPHERE_MIGRATIONS.slice(0, 39));
    before.close();
    const after = openReady(SAVESPHERE_MIGRATIONS.slice(0, 40), before.dir);
    expect(getMeta(after.db, 'schema_version')).toBe('40');
    after.close();
  });

  it('indexes text and titles together and follows a rename, a lost target and a removed link', () => {
    const { db, close } = openReady();
    seed(db);
    expect(found(db, 'see zeppelin')).toBe(1);
    db.prepare("UPDATE items SET title = 'Dirigible' WHERE id = 'to'").run();
    expect([found(db, 'zeppelin'), found(db, 'dirigible')]).toEqual([0, 1]);
    db.prepare("UPDATE links SET to_item_id = NULL WHERE id = 'l1'").run();
    expect([found(db, 'dirigible'), found(db, 'see')]).toEqual([0, 1]);
    db.prepare("UPDATE links SET to_item_id = 'to' WHERE id = 'l1'").run();
    expect(found(db, 'dirigible')).toBe(1);
    db.prepare("DELETE FROM items WHERE id = 'to'").run();
    expect(found(db, 'dirigible')).toBe(0);
    checkSearchIndex(db);
    rebuildSearchIndex(db);
    checkSearchIndex(db);
    db.prepare("DELETE FROM items WHERE id = 'from'").run();
    expect(found(db, 'see')).toBe(0);
    checkSearchIndex(db);
    close();
  });
});
