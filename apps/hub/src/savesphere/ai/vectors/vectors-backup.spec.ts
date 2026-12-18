import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openSqliteDatabase } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { addBlobRef, recordBlob } from '../../../blobs/registry.js';
import { hubPaths } from '../../../config/data-dir.js';
import type { HubDb } from '../../../db/open-hub-db.js';
import { openFixtureHub, openSaveSphereFixture, randomCheapDeps, seedHubDb, tempRoot } from '../../../backup/backup-fixture.js';
import { createBackupExportFile } from '../../../backup/create-export.js';
import { applyRestore, previewRestore } from '../../../backup/restore.js';
import { HUB_DERIVED_DATA_FILES } from '../../../backup/snapshot.js';
import { dropEmbeddingArtifacts, removeVectorsFiles } from './restore-support.js';
import { REAL_LIBRARY_SKIP_NOTE, TEST_MODEL, openStoreHarness, realLibraryLoads, seededVectors } from './vectors-fixture.js';
import type { StoreHarness } from './vectors-fixture.js';

/**
 * Milestone 1028 (PD-255 as amended by spike 1002): vectors are derived, so `vectors.db` is NEVER in a backup file set (the backup engine names its files; it never lists the data directory), a restore DELETES any
 * `vectors.db` of the replaced Hub (it describes passages of the replaced `savesphere.db`), and the restored `savesphere.db` forgets its `embedding` pointer artifacts so the pipeline's backfill re-embeds everything.
 */
const PASSPHRASE = 'vectors backup spec';
const roots: string[] = [];
const hubs: HubDb[] = [];
const closers: Array<() => void> = [];
const stores: StoreHarness[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const s of stores.splice(0)) s.cleanup();
  for (const hub of hubs.splice(0)) hub.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

describe('restore support (no library needed)', () => {
  it('deletes vectors.db and its WAL files and reports whether anything was there', () => {
    const root = tempRoot('vec-files');
    roots.push(root);
    mkdirSync(path.join(root, 'data'), { recursive: true });
    const file = hubPaths(root).vectorsDbPath;
    expect(removeVectorsFiles(file)).toBe(false);
    for (const suffix of ['', '-wal', '-shm']) writeFileSync(`${file}${suffix}`, 'x');
    expect(removeVectorsFiles(file)).toBe(true);
    for (const suffix of ['', '-wal', '-shm']) expect(existsSync(`${file}${suffix}`)).toBe(false);
  });

  it('names vectors.db as the one derived file and keeps it out of HubPaths-driven backups', () => {
    expect([...HUB_DERIVED_DATA_FILES]).toEqual(['vectors.db']);
    expect(path.relative(hubPaths('/r').dataDir, hubPaths('/r').vectorsDbPath)).toBe('vectors.db');
  });
});

describe('a backup never carries vectors and a restore rebuilds them', () => {
  async function world() {
    const root = tempRoot('vec-backup');
    roots.push(root);
    const { hub, paths } = openFixtureHub(root);
    hubs.push(hub);
    seedHubDb(hub.db);
    mkdirSync(paths.configDir, { recursive: true });
    writeFileSync(paths.configFile, JSON.stringify({ port: 9123, bind: 'lan', exposure: { mode: 'private', names: ['hub.lan'] } }));
    const now = (): number => Date.parse('2026-12-17T10:00:00Z');
    const ss = openSaveSphereFixture(paths, now);
    closers.push(ss.close);
    return { root, hub, paths, ss, now, deps: randomCheapDeps(() => new Date(now())) };
  }
  const itemRow = (db: Db, id: string): void => { db.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, 'note', 'N', '2026-12-17T10:00:00.000Z', '2026-12-17T10:00:00.000Z')").run(id); };
  const artifact = (db: Db, id: string, itemId: string, kind: string, output: string | null): void => {
    const at = Date.parse('2026-12-17T10:00:00Z');
    if (output !== null) recordBlob(db, { sha256: output, size: 10, now: at }); // the pointer's blob must be catalogued before the artifact row references it
    db.prepare("INSERT INTO derived_artifacts(id, item_id, kind, source_sha256, processor, processor_version, params_hash, state, error, output_sha256, output_size, created_at) VALUES(?, ?, ?, ?, 'p', '1', '', 'ok', NULL, ?, ?, '2026-12-17T10:00:00.000Z')")
      .run(id, itemId, kind, sha(id), output, output === null ? null : 10);
    if (output !== null) addBlobRef(db, { sha256: output, ownerKind: 'derived-artifact', ownerId: id, now: at });
  };

  it('keeps vectors.db out of the single-file export, deletes the replaced Hub\'s vectors.db on restore and drops the embedding pointers (and, since Milestone 1034, the summaries; a transcript stays)', { timeout: 120_000 }, async () => {
    const w = await world();
    itemRow(w.ss.sdb, 'i1');
    artifact(w.ss.sdb, 'a-embed', 'i1', 'embedding', sha('embed-pointer'));
    artifact(w.ss.sdb, 'a-transcript', 'i1', 'transcript', sha('transcript-text'));
    // A real-looking vectors.db beside the databases (a library-free stand-in when the real one cannot load: the point is the file set).
    writeFileSync(w.paths.vectorsDbPath, 'VECTOR-SENTINEL-not-a-database');

    const created = await createBackupExportFile({
      db: w.hub.db, paths: w.paths, hubVersion: '1.2.3', hubInstanceId: w.hub.hubInstanceId, forTransfer: true, targetDir: path.join(w.root, 'out'),
      passphrase: PASSPHRASE, deps: w.deps, now: w.now, workDir: path.join(w.paths.backupsDir, '.tmp'), saveSphereDb: w.ss.sdb,
    });
    const names = created.files.map((f) => f.name).sort();
    expect(names).toEqual(['dude-devtools.db', 'hub.json', 'savesphere.db']);
    for (const name of names) expect(name).not.toMatch(/vector|\.db-wal|vec/i);

    // The target already holds a vectors.db of its own (the Hub being replaced).
    const target = tempRoot('vec-restored');
    roots.push(target);
    const targetPaths = hubPaths(target);
    mkdirSync(targetPaths.dataDir, { recursive: true });
    for (const suffix of ['', '-wal', '-shm']) writeFileSync(`${targetPaths.vectorsDbPath}${suffix}`, 'OLD-VECTORS');
    await previewRestore({ file: created.file, passphrase: PASSPHRASE, dataRoot: target, deps: w.deps, now: w.now, newToken: () => 'tok-1' });
    await applyRestore({ file: created.file, passphrase: PASSPHRASE, dataRoot: target, confirmToken: 'tok-1', deps: w.deps, now: w.now, newId: () => 'restored-id', oldHubGoneConfirmed: true });

    for (const suffix of ['', '-wal', '-shm']) expect(existsSync(`${targetPaths.vectorsDbPath}${suffix}`)).toBe(false);
    const restored = openSqliteDatabase(targetPaths.saveSphereDbPath);
    closers.push(() => { try { restored.close(); } catch { /* closed */ } });
    expect(restored.prepare('SELECT id, kind FROM derived_artifacts ORDER BY id').all()).toEqual([{ id: 'a-transcript', kind: 'transcript' }]);
    expect(restored.prepare("SELECT COUNT(*) AS n FROM blob_refs WHERE owner_kind = 'derived-artifact' AND owner_id = 'a-embed'").get()).toEqual({ n: 0 });
    expect(restored.prepare("SELECT COUNT(*) AS n FROM blob_refs WHERE owner_kind = 'derived-artifact' AND owner_id = 'a-transcript'").get()).toEqual({ n: 1 });
    expect(restored.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%vec%' OR name LIKE '%embedding%'").all()).toEqual([]);
  });

  it('dropEmbeddingArtifacts removes only embedding rows and their blob references', async () => {
    const w = await world();
    itemRow(w.ss.sdb, 'i1');
    artifact(w.ss.sdb, 'e1', 'i1', 'embedding', sha('e1'));
    artifact(w.ss.sdb, 'e2', 'i1', 'embedding', null);
    artifact(w.ss.sdb, 't1', 'i1', 'transcript', sha('t1'));
    expect(dropEmbeddingArtifacts(w.ss.sdb, w.now())).toBe(2);
    expect(w.ss.sdb.prepare('SELECT id FROM derived_artifacts').all()).toEqual([{ id: 't1' }]);
    expect(dropEmbeddingArtifacts(w.ss.sdb, w.now())).toBe(0);
  });
});

describe.skipIf(!realLibraryLoads)(`a vectors.db written by the real store is never in the file set either${realLibraryLoads ? '' : ` (${REAL_LIBRARY_SKIP_NOTE})`}`, () => {
  it('survives nothing: a store file in the data directory is deleted by the restore helper and the store then reports no model', () => {
    const h = openStoreHarness();
    stores.push(h);
    h.store.ensureModel(TEST_MODEL);
    h.store.upsert([{ itemId: 'a', blockId: 'b', seq: 0, chunk: 0, kind: 'paragraph', contentHash: 'h', vector: seededVectors(1)[0]! }]);
    h.store.close();
    expect(removeVectorsFiles(h.file)).toBe(true);
    expect(existsSync(h.file)).toBe(false);
    expect(h.reopen().open()).toBe(false);
  });
});
