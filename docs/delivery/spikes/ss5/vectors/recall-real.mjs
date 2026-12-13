// Recall of each quantization on the REAL vectors only (3,249 real blocks, 300 real excerpt queries): vec0 top-k against the exact float32 cosine ranking computed in JS. Untimed, light.
import { writeFileSync } from 'node:fs';
import { D, openVec, realEmbeddings, variantSpec } from './lib-vec.mjs';
const rows = [];
for (const tag of ['bge-small-fp32', 'minilm-fp32', 'bge-small-int8']) {
  let real; try { real = realEmbeddings(tag); } catch { continue; }
  const { E, Q } = real; const n = E.length / D, nq = Q.length / D;
  const truth = [];
  for (let q = 0; q < nq; q++) { const sc = new Float64Array(n); for (let i = 0; i < n; i++) { let s = 0; for (let d = 0; d < D; d++) s += E[i * D + d] * Q[q * D + d]; sc[i] = s; } truth.push([...sc.keys()].sort((a, b) => sc[b] - sc[a]).slice(0, 20)); }
  for (const variant of ['float', 'float-cos', 'int8', 'int8unit', 'bit']) {
    const spec = variantSpec(variant, E); const db = openVec(':memory:');
    db.exec(`CREATE VIRTUAL TABLE t USING vec0(${spec.ddl})`);
    const ins = db.prepare(`INSERT INTO t(rowid, embedding) VALUES (?, ${spec.insertExpr})`); db.exec('BEGIN');
    for (let i = 0; i < n; i++) ins.run(BigInt(i + 1), spec.bind(E.subarray(i * D, (i + 1) * D))); db.exec('COMMIT');
    const knn = db.prepare(`SELECT rowid FROM t WHERE embedding MATCH ${spec.queryExpr} AND k = 20`);
    let r10 = 0, r20 = 0;
    for (let q = 0; q < nq; q++) { const got = knn.all(spec.bind(Q.subarray(q * D, (q + 1) * D))).map((x) => Number(x.rowid) - 1); const t10 = new Set(truth[q].slice(0, 10)), t20 = new Set(truth[q]); r10 += got.slice(0, 10).filter((g) => t10.has(g)).length / 10; r20 += got.filter((g) => t20.has(g)).length / 20; }
    rows.push({ embeddings: tag, variant, rows: n, queries: nq, 'recall@10': +(r10 / nq).toFixed(4), 'recall@20': +(r20 / nq).toFixed(4) });
    db.close();
  }
}
console.log(JSON.stringify(rows, null, 1)); writeFileSync('out/recall-real.json', JSON.stringify(rows, null, 1));
