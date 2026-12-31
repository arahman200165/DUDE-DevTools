import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runMigrations, MigrationChecksumError } from './migration-runner.js';
import type { Migration } from './migrations.js';
import { checksumOf, latestVersion } from './migrations.js';
import { openSqliteDatabase, quickCheck } from './open.js';
import { allRows, getMeta, getRow, setMeta, transaction } from './sqlite.js';

const dirs: string[] = [];
const tempDir = (): string => { const d = mkdtempSync(path.join(os.tmpdir(), 'dude-sqlite-store-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const MIGRATIONS: readonly Migration[] = [{
  version: 1,
  name: 'initial',
  minReaderVersion: 1,
  sql: `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL) STRICT;`,
}];

const v2Ok: Migration = { version: 2, name: 'add-x', minReaderVersion: 1, sql: 'CREATE TABLE x (a INTEGER) STRICT;' };
const opts = (dir: string, i = 0) => ({ backupDir: path.join(dir, 'backups'), now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, i)) });
const version = (db: DatabaseSync) => (db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }).value;

describe('runMigrations', () => {
  it('takes a fresh store to v1 without a backup, and a rerun is a no-op', () => {
    const dir = tempDir();
    const db = new DatabaseSync(path.join(dir, 's.db'));
    expect(runMigrations(db, MIGRATIONS, opts(dir))).toEqual({ status: 'ready', from: 0, to: 1 });
    expect(version(db)).toBe('1');
    expect(existsSync(path.join(dir, 'backups'))).toBe(false);
    expect(runMigrations(db, MIGRATIONS, opts(dir))).toEqual({ status: 'ready', from: 1, to: 1 });
    db.close();
  });

  it('throws a typed error when an applied migration changed', () => {
    const dir = tempDir();
    const db = new DatabaseSync(path.join(dir, 's.db'));
    runMigrations(db, MIGRATIONS, opts(dir));
    const tampered = [{ ...MIGRATIONS[0], sql: MIGRATIONS[0].sql + '\n-- edited' }];
    expect(() => runMigrations(db, tampered, opts(dir))).toThrow(MigrationChecksumError);
    db.close();
  });

  it('backs up before an upgrade and keeps at most three backups', () => {
    const dir = tempDir();
    const db = new DatabaseSync(path.join(dir, 's.db'));
    runMigrations(db, MIGRATIONS, opts(dir));
    let chain: Migration[] = [...MIGRATIONS];
    for (let v = 2; v <= 6; v++) {
      chain = [...chain, { version: v, name: `t${v}`, minReaderVersion: 1, sql: `CREATE TABLE t${v} (a INTEGER) STRICT;` }];
      expect(runMigrations(db, chain, opts(dir, v)).status).toBe('ready');
    }
    expect(version(db)).toBe('6');
    const backups = readdirSync(path.join(dir, 'backups'));
    expect(backups.length).toBe(3);
    expect(backups.some((f) => f.startsWith('pre-v5-'))).toBe(true);
    expect(backups.some((f) => f.startsWith('pre-v1-'))).toBe(false);
    db.close();
  });

  it('leaves v1 plus a backup when a step fails, and a corrected rerun completes', () => {
    const dir = tempDir();
    const db = new DatabaseSync(path.join(dir, 's.db'));
    runMigrations(db, MIGRATIONS, opts(dir));
    const broken: Migration = { ...v2Ok, sql: 'CREATE TABLE y (a INTEGER) STRICT; INSERT INTO nope VALUES (1);' };
    expect(() => runMigrations(db, [...MIGRATIONS, broken], opts(dir, 1))).toThrow();
    expect(version(db)).toBe('1');
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'y'").get()).toBeUndefined();
    expect(readdirSync(path.join(dir, 'backups')).length).toBe(1);
    expect(runMigrations(db, [...MIGRATIONS, v2Ok], opts(dir, 2))).toMatchObject({ status: 'ready', from: 1, to: 2 });
    expect(version(db)).toBe('2');
    db.close();
  });

  it('keeps one pre-upgrade copy through repeated retries of a half-applied upgrade', () => {
    const dir = tempDir();
    const db = new DatabaseSync(path.join(dir, 's.db'));
    const backups = () => readdirSync(path.join(dir, 'backups')).sort();
    const prefixes = () => backups().map((f) => f.slice(0, 7));
    let chain: Migration[] = [...MIGRATIONS];
    runMigrations(db, chain, opts(dir));
    // Two earlier upgrades, so the retained set is nearly full, then one whose second step fails.
    for (let v = 2; v <= 3; v++) {
      chain = [...chain, { version: v, name: `t${v}`, minReaderVersion: 1, sql: `CREATE TABLE t${v} (a INTEGER) STRICT;` }];
      runMigrations(db, chain, opts(dir, v));
    }
    const ok: Migration = { version: 4, name: 'ok', minReaderVersion: 1, sql: 'CREATE TABLE ok (a INTEGER) STRICT;' };
    const broken: Migration = { version: 5, name: 'broken', minReaderVersion: 1, sql: 'INSERT INTO nope VALUES (1);' };
    for (let attempt = 0; attempt < 5; attempt++) expect(() => runMigrations(db, [...chain, ok, broken], opts(dir, 10 + attempt))).toThrow();
    expect(version(db)).toBe('4');
    expect(prefixes()).toEqual(['pre-v1-', 'pre-v2-', 'pre-v3-']);
    const copy = new DatabaseSync(path.join(dir, 'backups', backups()[2]!), { readOnly: true });
    expect(version(copy)).toBe('3');
    copy.close();
    // The fixed build finishes on the same copy, and the next upgrade takes a new one.
    const fixed: Migration = { ...broken, sql: 'CREATE TABLE five (a INTEGER) STRICT;' };
    const original = path.join(dir, 'backups', backups()[2]!);
    expect(runMigrations(db, [...chain, ok, fixed], opts(dir, 20))).toMatchObject({ status: 'ready', from: 4, to: 5, backupPath: original });
    expect(getMeta(db, 'upgrade_from_version')).toBeUndefined();
    runMigrations(db, [...chain, ok, fixed, { version: 6, name: 'six', minReaderVersion: 1, sql: 'CREATE TABLE six (a INTEGER) STRICT;' }], opts(dir, 21));
    expect(prefixes()).toEqual(['pre-v2-', 'pre-v3-', 'pre-v5-']);
    db.close();
  });

  it('copies again once an older build has used the half-upgraded store', () => {
    const dir = tempDir();
    const db = new DatabaseSync(path.join(dir, 's.db'));
    runMigrations(db, MIGRATIONS, opts(dir));
    const broken: Migration = { version: 3, name: 'broken', minReaderVersion: 1, sql: 'INSERT INTO nope VALUES (1);' };
    expect(() => runMigrations(db, [...MIGRATIONS, v2Ok, broken], opts(dir, 1))).toThrow();
    runMigrations(db, [...MIGRATIONS, v2Ok], opts(dir, 2));
    expect(() => runMigrations(db, [...MIGRATIONS, v2Ok, broken], opts(dir, 3))).toThrow();
    expect(readdirSync(path.join(dir, 'backups')).map((f) => f.slice(0, 7)).sort()).toEqual(['pre-v1-', 'pre-v2-']);
    db.close();
  });

  it('keeps the highest reader floor when a later migration in the same run has a lower one', () => {
    const dir = tempDir();
    const db = new DatabaseSync(path.join(dir, 's.db'));
    const raises: Migration = { version: 2, name: 'raises', minReaderVersion: 7, sql: 'CREATE TABLE r (a INTEGER) STRICT;' };
    const additive: Migration = { version: 3, name: 'additive', minReaderVersion: 1, sql: 'CREATE TABLE s (a INTEGER) STRICT;' };
    runMigrations(db, [...MIGRATIONS, raises, additive], opts(dir));
    expect(getMeta(db, 'min_reader_version')).toBe('7');
    expect(version(db)).toBe('3');
    db.close();
  });

  it('rebuilds a referenced table with foreignKeysOff: children survive the drop, enforcement returns, a violation rolls back', () => {
    const dir = tempDir();
    const db = new DatabaseSync(path.join(dir, 's.db'));
    const parents: Migration = {
      version: 2, name: 'parents', minReaderVersion: 1,
      sql: `CREATE TABLE parent (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('a'))) STRICT;
CREATE TABLE child (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES parent(id) ON DELETE CASCADE) STRICT;
INSERT INTO parent VALUES ('p1', 'a');
INSERT INTO child VALUES ('c1', 'p1');`,
    };
    const rebuild: Migration = {
      version: 3, name: 'rebuild', minReaderVersion: 1, foreignKeysOff: true,
      sql: `CREATE TABLE parent_new (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('a', 'b'))) STRICT;
INSERT INTO parent_new(rowid, id, kind) SELECT rowid, id, kind FROM parent;
DROP TABLE parent;
ALTER TABLE parent_new RENAME TO parent;`,
    };
    runMigrations(db, [...MIGRATIONS, parents], opts(dir));
    expect(runMigrations(db, [...MIGRATIONS, parents, rebuild], opts(dir, 1))).toMatchObject({ status: 'ready', from: 2, to: 3 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM child').get()).toEqual({ n: 1 });
    expect(() => db.exec("INSERT INTO parent VALUES ('p2', 'b')")).not.toThrow();
    expect(getRow<{ foreign_keys: number }>(db.prepare('PRAGMA foreign_keys'))?.foreign_keys).toBe(1);
    expect(() => db.exec("INSERT INTO child VALUES ('c2', 'missing')")).toThrow();
    // A rebuild that orphans a child is refused and rolled back, and enforcement is still on.
    const orphaning: Migration = { version: 4, name: 'orphan', minReaderVersion: 1, foreignKeysOff: true, sql: "DELETE FROM parent WHERE id = 'p1';" };
    expect(() => runMigrations(db, [...MIGRATIONS, parents, rebuild, orphaning], opts(dir, 2))).toThrow(/foreign key violation/);
    expect(version(db)).toBe('3');
    expect(db.prepare("SELECT COUNT(*) AS n FROM parent WHERE id = 'p1'").get()).toEqual({ n: 1 });
    expect(getRow<{ foreign_keys: number }>(db.prepare('PRAGMA foreign_keys'))?.foreign_keys).toBe(1);
    db.close();
  });

  it('refuses a store whose minReaderVersion is newer and does not touch it', () => {
    const dir = tempDir();
    const db = new DatabaseSync(path.join(dir, 's.db'));
    runMigrations(db, MIGRATIONS, opts(dir));
    db.exec("UPDATE meta SET value = '99' WHERE key = 'min_reader_version'");
    const before = db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get();
    const result = runMigrations(db, [...MIGRATIONS, v2Ok], opts(dir));
    expect(result).toEqual({ status: 'incompatible', storeVersion: 1, minReaderVersion: 99, supported: 2 });
    expect(version(db)).toBe('1');
    expect(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get()).toEqual(before);
    expect(existsSync(path.join(dir, 'backups'))).toBe(false);
    db.close();
  });
});

describe('sqlite helpers', () => {
  it('openSqliteDatabase applies pragmas and quickCheck passes', () => {
    const dir = tempDir();
    const db = openSqliteDatabase(path.join(dir, 's.db'));
    expect(getRow<{ journal_mode: string }>(db.prepare('PRAGMA journal_mode'))?.journal_mode).toBe('wal');
    expect(getRow<{ foreign_keys: number }>(db.prepare('PRAGMA foreign_keys'))?.foreign_keys).toBe(1);
    expect(getRow<{ timeout: number }>(db.prepare('PRAGMA busy_timeout'))?.timeout).toBe(5000);
    expect(quickCheck(db)).toBe(true);
    db.close();
  });

  it('transaction commits, rolls back on throw and nests inline', () => {
    const dir = tempDir();
    const db = openSqliteDatabase(path.join(dir, 's.db'));
    runMigrations(db, MIGRATIONS, opts(dir));
    transaction(db, () => { setMeta(db, 'a', '1'); transaction(db, () => setMeta(db, 'b', '2')); });
    expect(getMeta(db, 'b')).toBe('2');
    expect(() => transaction(db, () => { setMeta(db, 'c', '3'); throw new Error('boom'); })).toThrow('boom');
    expect(getMeta(db, 'c')).toBeUndefined();
    expect(allRows<{ key: string }>(db.prepare("SELECT key FROM meta WHERE key IN ('a','b') ORDER BY key")).map((r) => r.key)).toEqual(['a', 'b']);
    db.close();
  });

  it('checksumOf is stable and latestVersion takes the maximum', () => {
    expect(checksumOf(MIGRATIONS[0])).toBe(checksumOf({ ...MIGRATIONS[0] }));
    expect(latestVersion([])).toBe(0);
    expect(latestVersion([...MIGRATIONS, { version: 4, name: 'x', minReaderVersion: 1, sql: '' }])).toBe(4);
  });
});
