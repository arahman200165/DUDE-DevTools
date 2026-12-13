// Recall at scale: each variant's top-20 ids (saved by vec-scale.mjs) against the float32 top-20 (vec0 float is an exact scan) on the same 50 real queries, 100k and 400k rows.
import { readFileSync, writeFileSync } from 'node:fs';
const rows = [];
for (const size of [100000, 400000]) {
  const truth = JSON.parse(readFileSync(`out/scale-float-${size}-top.json`, 'utf8'));
  for (const v of ['float-cos', 'int8', 'int8unit', 'bit']) {
    const got = JSON.parse(readFileSync(`out/scale-${v}-${size}-top.json`, 'utf8')); let r10 = 0, r20 = 0;
    truth.forEach((t, q) => { const t10 = new Set(t.slice(0, 10)), t20 = new Set(t); r10 += got[q].slice(0, 10).filter((x) => t10.has(x)).length / 10; r20 += got[q].filter((x) => t20.has(x)).length / 20; });
    rows.push({ variant: v, rows: size, queries: truth.length, 'recall@10': +(r10 / truth.length).toFixed(4), 'recall@20': +(r20 / truth.length).toFixed(4) });
  }
}
console.log(JSON.stringify(rows)); writeFileSync('out/recall-scale.json', JSON.stringify(rows, null, 1));
