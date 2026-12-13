// Self-retrieval proxy (NOT a benchmark of semantic quality): for 300 excerpt queries, is the source block in the top-1/10 of the exact float32 ranking? Also fp32 vs int8 model agreement.
import { readFileSync, writeFileSync } from 'node:fs';
const D = 384; const load = (f) => new Float32Array(new Uint8Array(readFileSync(f)).buffer);
const rows = [];
for (const tag of ['bge-small-fp32', 'bge-small-int8', 'minilm-fp32', 'minilm-int8']) {
  let E, Q, meta; try { E = load(`embeddings/${tag}.f32`); Q = load(`embeddings/${tag}.queries.f32`); meta = JSON.parse(readFileSync(`embeddings/${tag}.json`, 'utf8')); } catch { continue; }
  const n = E.length / D, nq = Q.length / D; let top1 = 0, top10 = 0, mrr = 0; const late = { n: 0, top10: 0 }, early = { n: 0, top10: 0 };
  for (let q = 0; q < nq; q++) {
    const sc = new Float64Array(n); for (let i = 0; i < n; i++) { let s = 0; for (let d = 0; d < D; d++) s += E[i * D + d] * Q[q * D + d]; sc[i] = s; }
    const src = meta.queries[q].source; let rank = 1; for (let i = 0; i < n; i++) if (sc[i] > sc[src]) rank++;
    if (rank === 1) top1++; if (rank <= 10) top10++; mrr += 1 / rank;
    const bucket = meta.queries[q].startFrac >= 0.55 ? late : early; bucket.n++; if (rank <= 10) bucket.top10++;
  }
  rows.push({ tag, queries: nq, top1: +(top1 / nq).toFixed(3), top10: +(top10 / nq).toFixed(3), mrr: +(mrr / nq).toFixed(3), excerptInLaterHalf: { n: late.n, top10: +(late.top10 / late.n).toFixed(3) }, excerptInEarlierPart: { n: early.n, top10: +(early.top10 / early.n).toFixed(3) } });
}
// model fp32 vs int8 agreement
for (const m of ['bge-small', 'minilm']) { try { const a = load(`embeddings/${m}-fp32.f32`), b = load(`embeddings/${m}-int8.f32`); let sum = 0, min = 1; const n = a.length / D; for (let i = 0; i < n; i++) { let s = 0; for (let d = 0; d < D; d++) s += a[i * D + d] * b[i * D + d]; sum += s; min = Math.min(min, s); } rows.push({ agreement: `${m} fp32 vs int8 model vectors`, meanCosine: +(sum / n).toFixed(4), minCosine: +min.toFixed(4) }); } catch {} }
console.log(JSON.stringify(rows, null, 1)); writeFileSync('out/quality.json', JSON.stringify(rows, null, 1));
