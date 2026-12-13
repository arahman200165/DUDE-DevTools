// Proof 1 through the Hub's REAL code: openSaveSphereDb (loads vec0 on its connection), createBackupExportFile (the real v2 snapshot: VACUUM INTO + scrub +
// VACUUM INTO + pack/seal), previewRestore + applyRestore (the real restore: opens savesphere.db WITHOUT the extension, migrates, scrubs, rebuilds FTS, integrity_check).
// Bundled by esbuild (build-e2e.mjs) so the Hub's TypeScript is used unchanged. Nothing in the repository is modified.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hubPaths } from '../../../../../../apps/hub/src/config/data-dir.js';
import { openSaveSphereDb } from '../../../../../../apps/hub/src/savesphere-db/open.js';
import { openFixtureHub, randomCheapDeps, seedHubDb, tempRoot } from '../../../../../../apps/hub/src/backup/backup-fixture.js';
import { createBackupExportFile } from '../../../../../../apps/hub/src/backup/create-export.js';
import { applyRestore, previewRestore } from '../../../../../../apps/hub/src/backup/restore.js';
import { probeSqliteVec, SQLITE_VEC_DLL_SHA256 } from '../../../../../../apps/hub/src/db/sqlite-vec.js';

const DLL = path.resolve(__dirname, '../../../../../../build/vendor/sqlite-vec/vec0.dll');
const PASSPHRASE = 'ss5 vec spike';
const DIM = 384;
const N = Number(process.env.VEC_N ?? 3000);
const out: Record<string, unknown> = {};
const note = (k: string, v: unknown): void => { out[k] = v; console.log(k, JSON.stringify(v)); };

// seeded synthetic unit vectors (labelled synthetic: survival does not depend on the values)
let seed = 7; const rnd = (): number => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 - 0.5; };
const vectors: Float32Array[] = [];
for (let i = 0; i < N; i++) { const v = new Float32Array(DIM); let n = 0; for (let d = 0; d < DIM; d++) { v[d] = rnd(); n += v[d]! * v[d]!; } n = Math.sqrt(n); for (let d = 0; d < DIM; d++) v[d]! /= n; vectors.push(v); }
const bytesOf = (v: Float32Array): Uint8Array => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);

note('probe', probeSqliteVec(DLL));
note('probePinMatchesFetchScript', SQLITE_VEC_DLL_SHA256);

async function scenario(label: string, vectorsIn: 'savesphere.db' | 'vectors.db' | 'none') {
  const root = tempRoot(`vec-${label}`);
  const { hub, paths } = openFixtureHub(root);
  seedHubDb(hub.db);
  mkdirSync(paths.configDir, { recursive: true });
  writeFileSync(paths.configFile, JSON.stringify({ port: 9123, bind: 'lan', exposure: { mode: 'private', names: ['hub.lan'] } }));
  const opened = openSaveSphereDb(paths, { allowExtension: true });
  if (opened.status !== 'ready') throw new Error('savesphere.db not ready');
  const sdb = opened.store.db;
  sdb.loadExtension(DLL);
  opened.store.lockExtensions();
  sdb.prepare("INSERT INTO items(id, type, title, created_at, updated_at) VALUES('s1', 'note', 'Heron colony', '2026-10-04T12:00:00.000Z', '2026-10-04T12:00:00.000Z')").run();
  sdb.prepare("INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES('s1', 0, 'b0', 'paragraph', 'nesting herons in the reeds', 'h')").run();
  let vecDbFile: string | null = null;
  if (vectorsIn !== 'none') {
    const target: DatabaseSync = vectorsIn === 'savesphere.db' ? sdb : (() => { vecDbFile = path.join(root, 'vectors.db'); const d = new DatabaseSync(vecDbFile, { allowExtension: true }); d.loadExtension(DLL); return d; })();
    target.exec(`CREATE VIRTUAL TABLE block_vec USING vec0(embedding float[${DIM}])`);
    target.exec(`CREATE VIRTUAL TABLE block_vec_i8 USING vec0(embedding int8[${DIM}])`);
    const ins = target.prepare('INSERT INTO block_vec(rowid, embedding) VALUES (?, ?)');
    const ins8 = target.prepare('INSERT INTO block_vec_i8(rowid, embedding) VALUES (?, vec_quantize_int8(?, \'unit\'))');
    target.exec('BEGIN');
    vectors.forEach((v, i) => { ins.run(BigInt(100000 + i * 7), bytesOf(v)); ins8.run(BigInt(100000 + i * 7), bytesOf(v)); });
    target.exec('COMMIT');
    if (vectorsIn === 'vectors.db') target.close();
  }
  const sourceSize = statSync(paths.saveSphereDbPath).size;
  const now = (): number => Date.parse('2026-10-04T12:00:00Z');
  const deps = randomCheapDeps(() => new Date(now()));
  const t0 = performance.now();
  const created = await createBackupExportFile({
    db: hub.db, paths, hubVersion: '1.2.3', hubInstanceId: hub.hubInstanceId, forTransfer: true, targetDir: path.join(root, 'out'),
    passphrase: PASSPHRASE, deps, now, workDir: path.join(paths.backupsDir, '.tmp'), saveSphereDb: sdb,
  });
  const backupMs = performance.now() - t0;
  const entry = created.files.find((f) => f.name === 'savesphere.db');
  const info = { sourceSavesphereDbBytes: sourceSize, backupFileBytes: statSync(created.file).size, backupMs: Math.round(backupMs), savesphereEntryBytes: entry?.size ?? null, files: created.files.map((f) => f.name) };
  const target = tempRoot(`vec-${label}-restored`);
  const t1 = performance.now();
  let restoreResult: unknown, restoreError: string | null = null;
  try {
    await previewRestore({ file: created.file, passphrase: PASSPHRASE, dataRoot: target, deps, now, newToken: () => 'tok-1' });
    restoreResult = await applyRestore({ file: created.file, passphrase: PASSPHRASE, dataRoot: target, confirmToken: 'tok-1', deps, now, newId: () => 'restored-id', oldHubGoneConfirmed: true });
  } catch (e) { restoreError = (e as Error).message; }
  const restoreMs = Math.round(performance.now() - t1);
  const restoredPaths = hubPaths(target);
  const result: Record<string, unknown> = { ...info, restoreMs, restoreError, restoreResult };
  if (restoreError === null) {
    const noExt = new DatabaseSync(restoredPaths.saveSphereDbPath, { readOnly: true });
    result.restoredIntegrity = noExt.prepare('PRAGMA integrity_check').all();
    result.restoredHasVecTables = (noExt.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'block_vec%'").all() as Array<{ name: string }>).map((r) => r.name);
    try { result.restoredNoExtReadVec = noExt.prepare('SELECT COUNT(*) n FROM block_vec').get(); } catch (e) { result.restoredNoExtReadVec = `ERROR: ${(e as Error).message}`; }
    result.restoredFtsHeron = noExt.prepare("SELECT i.id AS id FROM items_fts JOIN items i ON i.rowid = items_fts.rowid WHERE items_fts MATCH 'heron'").all();
    noExt.close();
    const withExt = new DatabaseSync(restoredPaths.saveSphereDbPath, { allowExtension: true });
    withExt.loadExtension(DLL);
    try {
      const n = withExt.prepare('SELECT COUNT(*) n FROM block_vec').get() as { n: number };
      const n8 = withExt.prepare('SELECT COUNT(*) n FROM block_vec_i8').get() as { n: number };
      const first = withExt.prepare('SELECT rowid, vec_to_json(embedding) j FROM block_vec ORDER BY rowid LIMIT 1').get() as { rowid: bigint; j: string };
      const knn = withExt.prepare('SELECT rowid FROM block_vec WHERE embedding MATCH ? AND k = 1').get(bytesOf(vectors[5]!)) as { rowid: bigint } | undefined;
      const sample = JSON.parse(first.j) as number[];
      result.restoredWithExt = { float: n.n, int8: n8.n, firstRowid: String(first.rowid), firstRowidExpected: '100000', firstVectorEqualsSource: Math.abs(sample[0]! - vectors[0]![0]!) < 1e-6, knnOfVector5: knn === undefined ? null : String(knn.rowid), knnExpected: String(100000 + 5 * 7) };
    } catch (e) { result.restoredWithExt = `ERROR: ${(e as Error).message}`; }
    withExt.close();
  }
  note(label, result);
  opened.store.close(); hub.close();
  for (const d of [root, target]) rmSync(d, { recursive: true, force: true });
}

void (async () => {
await scenario('S0-baseline-no-vectors', 'none');
await scenario('S1-vec0-inside-savesphere.db', 'savesphere.db');
await scenario('S2-vec0-in-separate-vectors.db', 'vectors.db');
writeFileSync(path.join(__dirname, '..', 'out', 'vec-e2e.json'), JSON.stringify(out, (_k, v) => (typeof v === 'bigint' ? String(v) : v), 1));
})().catch((e) => { console.error(e); process.exit(1); });
