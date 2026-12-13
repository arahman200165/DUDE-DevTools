// Hybrid plausibility for PD-255: a 400,000-row FTS5 (porter, external content) index over the real corpus blocks plus SYNTHETIC blocks (random 100-200 word windows of real blocks), then per query
// BM25 top-50 + vec0 kNN k=50 (from .tmp/scale-<variant>.db, kept by `vec-scale.mjs --keep`) + reciprocal rank fusion (k=60) + hydrating the top 20 passages. Timed: run under the bench lock.
// args: --variant int8|float --queries 50 [--build]
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { D, openVec, pct, realEmbeddings, rng, variantSpec } from './lib-vec.mjs';
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const variant = arg('variant', 'int8'), nq = Number(arg('queries', 50)), ROWS = Number(arg('rows', 400000));
const { blocks } = JSON.parse(readFileSync('corpus.json', 'utf8')); const n0 = blocks.length;
const ftsFile = '.tmp/fts.db'; const out = {};
if (process.argv.includes('--build') || !existsSync(ftsFile)) {
  for (const s of ['', '-wal', '-shm']) rmSync(ftsFile + s, { force: true });
  const db = new DatabaseSync(ftsFile); for (const p of ['journal_mode = WAL', 'synchronous = FULL']) db.exec(`PRAGMA ${p}`);
  db.exec("CREATE TABLE docs(rowid INTEGER PRIMARY KEY, text TEXT); CREATE VIRTUAL TABLE docs_fts USING fts5(text, content='docs', content_rowid='rowid', tokenize='porter');");
  const ins = db.prepare('INSERT INTO docs(rowid, text) VALUES (?, ?)'); const g = rng(777); const t0 = performance.now();
  const words = blocks.map((b) => b.text.split(/\s+/).filter(Boolean));
  db.exec('BEGIN');
  for (let i = 0; i < ROWS; i++) {
    let text; if (i < n0) text = blocks[i].text; else { const w = words[Math.floor(g.u() * n0)]; const len = 100 + Math.floor(g.u() * 100); const s = Math.floor(g.u() * Math.max(1, w.length - len)); text = w.slice(s, s + len).join(' '); }
    ins.run(BigInt(i + 1), text); if (i % 20000 === 19999) { db.exec('COMMIT'); db.exec('BEGIN'); }
  }
  db.exec('COMMIT'); const t1 = performance.now();
  db.exec("INSERT INTO docs_fts(docs_fts) VALUES ('rebuild')"); const t2 = performance.now();
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  out.build = { rows: ROWS, insertDocsSec: +((t1 - t0) / 1000).toFixed(1), ftsRebuildSec: +((t2 - t1) / 1000).toFixed(1), dbMB: +(statSync(ftsFile).size / 1048576).toFixed(1) };
  console.log(JSON.stringify(out.build)); db.close();
}
const fts = new DatabaseSync(ftsFile);
const { E, Q } = realEmbeddings(); const spec = variantSpec(variant, E);
const vdb = openVec(`.tmp/scale-${variant}.db`);
const ftsQ = fts.prepare('SELECT rowid FROM docs_fts WHERE docs_fts MATCH ? ORDER BY bm25(docs_fts) LIMIT 50');
const hydrate = fts.prepare('SELECT rowid, text FROM docs WHERE rowid = ?');
const knn = vdb.prepare(`SELECT rowid, distance FROM block_vec WHERE embedding MATCH ${spec.queryExpr} AND k = 50`);
const meta = JSON.parse(readFileSync('embeddings/bge-small-fp32.json', 'utf8')); const STOP = new Set('that this with from have will which their there been when what also into such only each other these those would should could about than then them they your more most some any can for and the are was were not but all use used using'.split(' '));
const queryText = (q) => { const src = blocks[meta.queries[q].source].text.toLowerCase().match(/[a-z]{5,}/g) ?? []; const uniq = [...new Set(src)].filter((w) => !STOP.has(w)); return uniq.slice(0, 6).map((w) => `"${w}"`).join(' OR '); };
const t = { fts: [], knn: [], fuse: [], hydrate: [], total: [] };
const run = (q) => {
  const s0 = performance.now();
  const a = ftsQ.all(queryText(q)).map((r) => Number(r.rowid)); const s1 = performance.now();
  const b = knn.all(spec.bind(Q.subarray(q * D, (q + 1) * D))).map((r) => Number(r.rowid)); const s2 = performance.now();
  const score = new Map(); a.forEach((id, i) => score.set(id, (score.get(id) ?? 0) + 1 / (60 + i + 1))); b.forEach((id, i) => score.set(id, (score.get(id) ?? 0) + 1 / (60 + i + 1)));
  const top = [...score.entries()].sort((x, y) => y[1] - x[1]).slice(0, 20); const s3 = performance.now();
  for (const [id] of top) hydrate.get(BigInt(id)); const s4 = performance.now();
  return [s1 - s0, s2 - s1, s3 - s2, s4 - s3, s4 - s0, a.length, b.length];
};
for (let w = 0; w < 3; w++) run(w);
let ftsHits = 0;
for (let q = 0; q < nq; q++) { const r = run(q); t.fts.push(r[0]); t.knn.push(r[1]); t.fuse.push(r[2]); t.hydrate.push(r[3]); t.total.push(r[4]); ftsHits += r[5]; }
const stat = (a) => ({ p50: +pct(a, 0.5).toFixed(1), p95: +pct(a, 0.95).toFixed(1), max: +Math.max(...a).toFixed(1) });
out.hybrid = { variant, queries: nq, ftsRows: ROWS, ftsMeanHits: +(ftsHits / nq).toFixed(1), ftsMs: stat(t.fts), knnK50Ms: stat(t.knn), fuseMs: stat(t.fuse), hydrateTop20Ms: stat(t.hydrate), totalMs: stat(t.total), peakRssMB: Math.round(process.resourceUsage().maxRSS / 1024) };
console.log(JSON.stringify(out.hybrid)); writeFileSync(`out/hybrid-${variant}.json`, JSON.stringify(out, null, 1));
