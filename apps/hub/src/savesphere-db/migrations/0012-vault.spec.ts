import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checksumOf, getMeta } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../../config/data-dir.js';
import { openSaveSphereDb } from '../open.js';
import { SAVESPHERE_MIGRATIONS } from './index.js';
import { saveSphereMigration0012 } from './0012-vault.js';

const T = '2026-12-01T00:00:00.000Z';
const blob = (n: number): Uint8Array => new Uint8Array(n).fill(7);

function openReady(migrations = SAVESPHERE_MIGRATIONS, dir = mkdtempSync(path.join(os.tmpdir(), 'ss-0012-'))): { db: Db; close: () => void } {
  const opened = openSaveSphereDb(hubPaths(dir), { migrations });
  if (opened.status !== 'ready') throw new Error('expected ready');
  return { db: opened.store.db, close: () => opened.store.close() };
}

const item = (db: Db, id: string, type = 'credential'): void => {
  db.prepare('INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES(?, ?, 1, ?, ?, ?, ?, ?, ?)')
    .run(id, type, blob(24), blob(20), blob(24), blob(40), T, T);
};

describe('savesphere.db migration 0012 vault', () => {
  it('is registered twelfth and floors the reader at 12', () => {
    expect(SAVESPHERE_MIGRATIONS[11]).toBe(saveSphereMigration0012);
    expect(saveSphereMigration0012).toMatchObject({ version: 12, name: 'vault', minReaderVersion: 12 });
  });

  it('keeps its checksum (a shipped migration is never edited)', () => {
    expect(checksumOf(saveSphereMigration0012)).toBe('26ed2b2353a4fe51827b0ad13843709a84c7c4098a739bb07c55860cdc377ab3');
  });

  it('upgrades a store at version 11 and an older Hub refuses the upgraded database', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ss-0012-'));
    const before = openReady(SAVESPHERE_MIGRATIONS.slice(0, 11), dir);
    expect(getMeta(before.db, 'schema_version')).toBe('11');
    before.close();
    const after = openReady(SAVESPHERE_MIGRATIONS.slice(0, 12), dir);
    expect(getMeta(after.db, 'schema_version')).toBe('12');
    expect(getMeta(after.db, 'min_reader_version')).toBe('12');
    after.close();
    expect(openSaveSphereDb(hubPaths(dir), { migrations: SAVESPHERE_MIGRATIONS.slice(0, 11) }).status).toBe('incompatible');
  });

  it('allows exactly the three vault types and refuses a note, a file and an unknown type', () => {
    const { db, close } = openReady();
    for (const type of ['secure-note', 'credential', 'id-record']) expect(() => item(db, `i-${type}`, type)).not.toThrow();
    for (const type of ['note', 'file', 'bookmark']) expect(() => item(db, `x-${type}`, type)).toThrow();
    expect(() => item(db, 'i-credential')).toThrow(); // primary key
    close();
  });

  it('holds one header and one primary wrap, with fixed-size nonces, salt and wraps', () => {
    const { db, close } = openReady();
    const header = (id: number, salt = 16, wrap = 72): void => {
      db.prepare("INSERT INTO vault_header(id, version, kdf, recovery_salt, recovery_wrap, key_check, created_at) VALUES(?, 1, 'hkdf-sha256', ?, ?, ?, ?)").run(id, blob(salt), blob(wrap), blob(60), T);
    };
    expect(() => header(2)).toThrow();
    expect(() => header(1, 8)).toThrow();
    expect(() => header(1, 16, 71)).toThrow();
    expect(() => header(1)).not.toThrow();
    expect(() => header(1)).toThrow();
    expect(() => db.prepare("UPDATE vault_header SET kdf = 'md5'").run()).toThrow();
    expect(() => db.prepare('INSERT INTO vault_primary_wrap(id, wrap, created_at) VALUES(2, ?, ?)').run(blob(72), T)).toThrow();
    expect(() => db.prepare('INSERT INTO vault_primary_wrap(id, wrap, created_at) VALUES(1, ?, ?)').run(blob(10), T)).toThrow();
    expect(() => db.prepare('INSERT INTO vault_primary_wrap(id, wrap, created_at) VALUES(1, ?, ?)').run(blob(72), T)).not.toThrow();
    expect(() => db.prepare('INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES(?, ?, 1, ?, ?, ?, ?, ?, ?)').run('n', 'credential', blob(12), blob(20), blob(24), blob(40), T, T)).toThrow();
    close();
  });

  it('cascades revisions from their item and has no trigger, feed row or full-text table of its own', () => {
    const { db, close } = openReady();
    item(db, 'a');
    db.prepare('INSERT INTO vault_revisions(item_id, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at) VALUES(?, 1, ?, ?, ?, ?, ?)').run('a', blob(24), blob(20), blob(24), blob(40), T);
    expect(() => db.prepare('INSERT INTO vault_revisions(item_id, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at) VALUES(?, 1, ?, ?, ?, ?, ?)').run('a', blob(24), blob(20), blob(24), blob(40), T)).toThrow();
    expect(() => db.prepare('INSERT INTO vault_revisions(item_id, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at) VALUES(?, 2, ?, ?, ?, ?, ?)').run('missing', blob(24), blob(20), blob(24), blob(40), T)).toThrow();
    db.prepare("DELETE FROM vault_items WHERE id = 'a'").run();
    expect((db.prepare('SELECT COUNT(*) AS n FROM vault_revisions').get() as { n: number }).n).toBe(0);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'vault_%'").all() as Array<{ name: string }>).map((r) => r.name).sort();
    expect(tables).toEqual(['vault_file_chunks', 'vault_files', 'vault_header', 'vault_items', 'vault_primary_wrap', 'vault_revisions']);
    expect((db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND tbl_name LIKE 'vault_%'").get() as { n: number }).n).toBe(0);
    expect((db.prepare('SELECT COUNT(*) AS n FROM change_feed').get() as { n: number }).n).toBe(0);
    close();
  });
});
