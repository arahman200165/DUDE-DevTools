// Scale proof: 100,000 and 400,000 vec0 rows (the real corpus vectors + SYNTHETIC seeded perturbations), per storage variant: DB size, insert time, kNN k=20 latency, top-20 ids saved for recall comparison.
// Timed: run under the bench lock. args: --variant float|float-cos|int8|int8unit|bit --sizes 100000,400000 --queries 50 [--keep] [--vacuum] [--mmap]
import { existsSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { D, makeRowFn, openVec, pct, realEmbeddings, variantSpec } from './lib-vec.mjs';
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const flag = (k) => process.argv.includes(`--${k}`);
const variant = arg('variant', 'float'), sizes = arg('sizes', '100000,400000').split(',').map(Number), nq = Number(arg('queries', 50));
const { E, Q } = realEmbeddings(); const n0 = E.length / D;
const spec = variantSpec(variant, E); const row = makeRowFn(E, n0);
const file = `.tmp/scale-${variant}.db`; for (const s of ['', '-wal', '-shm']) rmSync(file + s, { force: true });
const db = openVec(file);
if (flag('mmap')) db.exec('PRAGMA mmap_size = 2147483648');
db.exec(`CREATE VIRTUAL TABLE block_vec USING vec0(${spec.ddl})`);
const ins = db.prepare(`INSERT INTO block_vec(rowid, embedding) VALUES (?, ${spec.insertExpr})`);
const knn = db.prepare(`SELECT rowid, distance FROM block_vec WHERE embedding MATCH ${spec.queryExpr} AND k = 20`);
const v = new Float32Array(D); let inserted = 0, insertMs = 0; const results = [];
for (const size of sizes) {
  const t0 = performance.now();
  while (inserted < size) {
    db.exec('BEGIN');
    for (let end = Math.min(size, inserted + 10000); inserted < end; inserted++) { row(inserted, v); ins.run(BigInt(inserted + 1), spec.bind(v)); }
    db.exec('COMMIT');
  }
  insertMs += performance.now() - t0;
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const dbBytes = statSync(file).size;
  const lat = [], tops = [];
  for (let w = 0; w < 3; w++) knn.all(spec.bind(Q.subarray(0, D)));
  for (let q = 0; q < nq; q++) { const qv = Q.subarray(q * D, (q + 1) * D); const t = performance.now(); const r = knn.all(spec.bind(qv)); lat.push(performance.now() - t); tops.push(r.map((x) => Number(x.rowid))); }
  const res = { variant, rows: size, dbBytes, dbMB: +(dbBytes / 1048576).toFixed(1), bytesPerRowOnDisk: Math.round(dbBytes / size), cumulativeInsertSec: +(insertMs / 1000).toFixed(1), insertRowsPerSec: Math.round(size / (insertMs / 1000)), queries: nq, knnP50ms: +pct(lat, 0.5).toFixed(1), knnP95ms: +pct(lat, 0.95).toFixed(1), knnMaxMs: +Math.max(...lat).toFixed(1), knnMeanMs: +(lat.reduce((a, b) => a + b, 0) / nq).toFixed(1), peakRssMB: Math.round(process.resourceUsage().maxRSS / 1024), note: spec.note ?? null, mmap: flag('mmap') };
  if (flag('vacuum') && size === sizes[sizes.length - 1]) { const t = performance.now(); db.exec(`VACUUM INTO '${file.replace('.db', '-vacuum.db')}'`); res.vacuumIntoSec = +((performance.now() - t) / 1000).toFixed(1); res.vacuumIntoBytes = statSync(file.replace('.db', '-vacuum.db')).size; rmSync(file.replace('.db', '-vacuum.db'), { force: true }); }
  console.log(JSON.stringify(res)); results.push(res);
  writeFileSync(`out/scale-${variant}-${size}-top.json`, JSON.stringify(tops));
}
writeFileSync(`out/scale-${variant}.json`, JSON.stringify(results, null, 1));
db.close();
if (!flag('keep')) for (const s of ['', '-wal', '-shm']) rmSync(file + s, { force: true });
