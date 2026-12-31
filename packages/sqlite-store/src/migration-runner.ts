import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { Db } from './sqlite.js';
import { transaction } from './sqlite.js';
import { checksumOf, latestVersion } from './migrations.js';
import type { Migration } from './migrations.js';

export type MigrationResult =
  | { status: 'ready'; from: number; to: number; backupPath?: string }
  | { status: 'incompatible'; storeVersion: number; minReaderVersion: number; supported: number };

export class MigrationChecksumError extends Error {
  constructor(readonly version: number, readonly expected: string, readonly actual: string) {
    super(`Migration ${version} was changed after it was applied (checksum mismatch).`);
    this.name = 'MigrationChecksumError';
  }
}

/**
 * The first migration must create `meta(key, value)` and
 * `schema_migrations(version, name, checksum, applied_at)`; the runner records progress there.
 */
export interface MigrationOptions {
  /** Directory for pre-upgrade VACUUM INTO backups; the caller chooses it (device store: `<dir>/backups`, Hub: `data/pre-migration`). */
  backupDir: string;
  now: () => Date;
  /** Newest backups to retain (default 3). The copy taken for the running upgrade is never pruned. */
  keepBackups?: number;
}

const BACKUP_RE = /^pre-v\d+-.*\.db$/;
/** `meta` key holding the schema version an upgrade started from, from its copy until it finishes (or a build opens the store with nothing pending). */
const UPGRADE_FROM = 'upgrade_from_version';

function readMeta(db: Db, key: string): number {
  // `meta` does not exist on a fresh store.
  const exists = db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get();
  if (!exists) return 0;
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? Number(row.value) || 0 : 0;
}

export function runMigrations(db: Db, migrations: readonly Migration[], options: MigrationOptions): MigrationResult {
  const keep = options.keepBackups ?? 3;
  const supported = latestVersion(migrations);
  const current = readMeta(db, 'schema_version');
  const minReader = readMeta(db, 'min_reader_version');
  if (minReader > supported) return { status: 'incompatible', storeVersion: current, minReaderVersion: minReader, supported };

  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  if (current > 0) {
    const rows = db.prepare('SELECT version, checksum FROM schema_migrations').all() as Array<{ version: number; checksum: string }>;
    const applied = new Map(rows.map((r) => [r.version, r.checksum]));
    for (const m of sorted) {
      const stored = applied.get(m.version);
      if (stored !== undefined && stored !== checksumOf(m)) throw new MigrationChecksumError(m.version, stored, checksumOf(m));
    }
  }

  const pending = sorted.filter((m) => m.version > current);
  if (pending.length === 0) {
    // A build that is satisfied by the store will write to it, so an earlier unfinished upgrade's copy no longer stands for it.
    if (readMeta(db, UPGRADE_FROM) > 0) db.prepare('DELETE FROM meta WHERE key = ?').run(UPGRADE_FROM);
    return { status: 'ready', from: current, to: current };
  }

  const backupPath = current > 0 ? backUpOnce(db, current, options, keep) : undefined;

  // The floor only ever rises: a later migration with a lower floor must not undo what an earlier one in this same run raised.
  let floor = minReader;
  for (const m of pending) {
    floor = Math.max(m.minReaderVersion, floor);
    const foreignKeysOff = m.foreignKeysOff === true;
    if (foreignKeysOff) {
      db.exec('PRAGMA foreign_keys = OFF');
      if ((db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys !== 0) throw new Error(`Migration ${m.version} needs foreign keys off but the connection is inside a transaction.`);
    }
    try {
      transaction(db, () => {
        db.exec(m.sql);
        if (foreignKeysOff) {
          const violations = db.prepare('PRAGMA foreign_key_check').all();
          if (violations.length > 0) throw new Error(`Migration ${m.version} left ${violations.length} foreign key violation(s).`);
        }
        db.prepare('INSERT INTO schema_migrations(version, name, checksum, applied_at) VALUES(?, ?, ?, ?)')
          .run(m.version, m.name, checksumOf(m), options.now().toISOString());
        const upsert = db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
        upsert.run('schema_version', String(m.version));
        upsert.run('min_reader_version', String(floor));
        if (m === pending[pending.length - 1]) db.prepare('DELETE FROM meta WHERE key = ?').run(UPGRADE_FROM);
      });
    } finally {
      if (foreignKeysOff) db.exec('PRAGMA foreign_keys = ON');
    }
  }
  return { status: 'ready', from: current, to: sorted[sorted.length - 1].version, ...(backupPath ? { backupPath } : {}) };
}

const stampOf = (name: string): string => name.replace(/^pre-v\d+-/, '');

const backupsIn = (dir: string): string[] => readdirSync(dir).filter((f) => BACKUP_RE.test(f)).sort((a, b) => stampOf(a).localeCompare(stampOf(b)));

/**
 * Copies the store before an upgrade, once per upgrade. A retry after a failed step (a service restarting) finds the store half
 * migrated: copying that again would be worthless and would push the true pre-upgrade copy out of the retained set, so the first
 * copy is returned instead. Nothing has written to the store since, because no build has opened it successfully.
 */
function backUpOnce(db: Db, current: number, options: MigrationOptions, keep: number): string {
  mkdirSync(options.backupDir, { recursive: true });
  const origin = readMeta(db, UPGRADE_FROM);
  if (origin > 0) {
    const earlier = backupsIn(options.backupDir).filter((f) => f.startsWith(`pre-v${origin}-`)).pop();
    if (earlier !== undefined) return path.join(options.backupDir, earlier);
  }
  const stamp = options.now().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(options.backupDir, `pre-v${current}-${stamp}.db`);
  // Written under another name first, so an interrupted copy (a full disk) is never counted or mistaken for a whole one.
  const partial = `${backupPath}.partial`;
  rmSync(partial, { force: true });
  db.exec(`VACUUM INTO '${partial.replace(/'/g, "''")}'`);
  renameSync(partial, backupPath);
  db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(UPGRADE_FROM, String(current));
  pruneBackups(options.backupDir, keep, path.basename(backupPath));
  return backupPath;
}

function pruneBackups(dir: string, keep: number, taken: string): void {
  const others = backupsIn(dir).filter((f) => f !== taken);
  for (const f of others.slice(0, Math.max(0, others.length - Math.max(0, keep - 1)))) rmSync(path.join(dir, f), { force: true });
}
