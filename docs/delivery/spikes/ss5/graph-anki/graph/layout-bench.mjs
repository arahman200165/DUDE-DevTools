// node graph/layout-bench.mjs [--runs 3] [--out results/layout-node.json]
// Pure compute comparison of the two layouts in Node (same V8 as Chromium's worker): time to the settle point under a 300-tick budget, quality, determinism, incremental stability.
// The Web Worker / main-thread facets are measured in the browser harness (run-chromium.mjs).
import { writeFileSync } from 'node:fs';
import { generateGraph, graphStats, mulberry32 } from './gen.mjs';
import { ENGINES, runToSettle, phyllotaxis } from './layouts.mjs';
import { edgeLengths, separation, overlapShare, radius95, q, displacement, hashPositions } from './metrics.mjs';

const args = process.argv.slice(2); const flag = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const runs = Number(flag('--runs', 3)); const out = flag('--out', 'results/layout-node.json');
const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
const cases = [
  { name: '5k/20k', g: generateGraph({ nodes: 5000, edges: 20000, collections: 40 }) },
  { name: '12k/48k', g: generateGraph({ nodes: 12000, edges: 48000, collections: 80, seed: 1006 }) },
];
const result = { when: new Date().toISOString(), node: process.version, runs, graphs: {}, cases: [] };
for (const c of cases) result.graphs[c.name] = graphStats(c.g);

function extend(g, p, extra, seed) { // add `extra` nodes, each linked to ~8 random existing nodes of one collection; new nodes start at the centroid of their neighbours (what the app would do)
  const r = mulberry32(seed); const n2 = g.n + extra; const src = [...g.src], dst = [...g.dst]; const init = new Float64Array(2 * n2); init.set(p);
  for (let k = 0; k < extra; k++) { const id = g.n + k; let sx = 0, sy = 0; const nb = 8; for (let j = 0; j < nb; j++) { const t = (r() * g.n) | 0; src.push(id); dst.push(t); sx += p[2 * t]; sy += p[2 * t + 1]; } init[2 * id] = sx / nb + (r() - 0.5) * 10; init[2 * id + 1] = sy / nb + (r() - 0.5) * 10; }
  return { n: n2, src: Int32Array.from(src), dst: Int32Array.from(dst), init };
}

for (const c of cases) for (const name of ['d3', 'bh']) {
  const g = c.g; const times = [], tickMs = []; let finalP, ticks = 0, hashes = [], lastDisp = [];
  for (let r = 0; r < runs + 1; r++) { // run 0 is a JIT warm-up and is discarded
    const L = ENGINES[name](g.n, g.src, g.dst, phyllotaxis(g.n));
    const res = runToSettle(L, 300); ticks = res.ticks;
    if (r > 0) { times.push(res.ms); }
    if (r <= 2) hashes.push(hashPositions(L.positions()));
    finalP = L.positions();
  }
  // per-tick cost distribution, and residual movement over the last 10 ticks
  const L = ENGINES[name](g.n, g.src, g.dst, phyllotaxis(g.n)); const per = []; let prev;
  for (let t = 0; t < 300; t++) { const a = performance.now(); L.tick(); per.push(performance.now() - a); if (t === 289) prev = L.positions(); }
  const resid = displacement(prev, L.positions(), g.n);
  per.sort((a, b) => a - b);
  const el = edgeLengths(finalP, g);
  // incremental add of 1 % new nodes, reheat 0.3, up to 100 ticks: movement of the pre-existing nodes
  const ex = extend(g, finalP, Math.round(g.n * 0.01), 99); const L2 = ENGINES[name](ex.n, ex.src, ex.dst, ex.init); L2.setAlpha(0.3); const t2 = runToSettle(L2, 100, 0); // 100 ticks
  const inc = displacement(finalP, L2.positions(), g.n);
  result.cases.push({ graph: c.name, engine: name, ticks, settleMsMedian: +med(times).toFixed(1), settleMsAll: times.map((t) => +t.toFixed(1)), tickMsMedian: +q(per, 0.5).toFixed(2), tickMsP95: +q(per, 0.95).toFixed(2), tickMsMax: +per[per.length - 1].toFixed(2),
    quality: { edgeLenMedian: +q(el, 0.5).toFixed(1), edgeLenP95: +q(el, 0.95).toFixed(1), separationRatio: +separation(finalP, g).toFixed(3), overlapShare2u: +overlapShare(finalP, g).toFixed(4), radius95: +radius95(finalP, g.n).toFixed(0) },
    stability: { deterministicHashes: hashes, deterministic: new Set(hashes).size === 1, residualMeanDispLast10Ticks: +resid.mean.toFixed(3), residualMaxDispLast10Ticks: +resid.max.toFixed(2), add1pctNodesReheat100TicksMeanDisp: +inc.mean.toFixed(2), add1pctMaxDisp: +inc.max.toFixed(1), add1pctReheatMs: +t2.ms.toFixed(1) } });
  console.log(c.name, name, JSON.stringify(result.cases.at(-1)));
}
writeFileSync(new URL('../' + out, import.meta.url), JSON.stringify(result, null, 2)); console.log('wrote', out);
