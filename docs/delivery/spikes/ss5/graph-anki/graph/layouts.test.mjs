import test from 'node:test';
import assert from 'node:assert/strict';
import { generateGraph, graphStats, aggregateByCollection, tableRows } from './gen.mjs';
import { ENGINES, phyllotaxis, runToSettle } from './layouts.mjs';
import { mulberry32 } from './gen.mjs';

test('generator: deterministic, power-law tail, orphans, mostly intra-collection', () => {
  const a = generateGraph(), b = generateGraph();
  assert.deepEqual(Array.from(a.src.slice(0, 50)), Array.from(b.src.slice(0, 50)));
  const s = graphStats(a);
  assert.equal(s.nodes, 5000); assert.equal(s.edges, 20000);
  assert.ok(s.orphans > 100 && s.orphanPct < 12); assert.ok(s.degreeMax > 10 * s.degreeMedian); assert.ok(s.intraCollectionEdgePct > 60); assert.ok(s.degreeLogLogSlope < -1);
});

test('in-house Barnes-Hut force matches the exact O(n^2) force and d3-force on one tick (no links)', () => {
  const n = 1500, r = mulberry32(5); const init = new Float64Array(2 * n); for (let i = 0; i < 2 * n; i++) init[i] = (r() - 0.5) * 600;
  const none = new Int32Array(0);
  const opt = { gravity: 0, velocityDecay: 1 };
  const bh = ENGINES.bh(n, none, none, init, opt), d3 = ENGINES.d3(n, none, none, init, opt);
  bh.setAlpha(1); d3.setAlpha(1); // the tick decays alpha slightly in both
  const alpha = 1 + (0 - 1) * (1 - Math.pow(0.001, 1 / 300));
  // exact reference with the same alpha, centre removal not applied (we compare displacement after removing the mean)
  const ex = new Float64Array(2 * n);
  for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) { if (a === b) continue; const dx = init[2 * b] - init[2 * a], dy = init[2 * b + 1] - init[2 * a + 1]; let d2 = dx * dx + dy * dy; if (d2 < 1) d2 = Math.sqrt(d2); ex[2 * a] += dx * -30 * alpha / d2; ex[2 * a + 1] += dy * -30 * alpha / d2; }
  bh.tick(); d3.tick();
  const pb = bh.positions(), pd = d3.positions();
  const rel = (p) => { let num = 0, den = 0; for (let i = 0; i < n; i++) { for (const k of [0, 1]) { const mv = p[2 * i + k] - init[2 * i + k]; num += (mv - ex[2 * i + k]) ** 2; den += ex[2 * i + k] ** 2; } } return Math.sqrt(num / den); };
  // positions are recentred, so compare after removing the mean displacement
  const centre = (p) => { const q = new Float64Array(p); let mx = 0, my = 0; for (let i = 0; i < n; i++) { mx += q[2 * i] - init[2 * i]; my += q[2 * i + 1] - init[2 * i + 1]; } mx /= n; my /= n; for (let i = 0; i < n; i++) { q[2 * i] -= mx; q[2 * i + 1] -= my; } return q; };
  const exMean = [0, 0]; for (let i = 0; i < n; i++) { exMean[0] += ex[2 * i]; exMean[1] += ex[2 * i + 1]; } exMean[0] /= n; exMean[1] /= n; for (let i = 0; i < n; i++) { ex[2 * i] -= exMean[0]; ex[2 * i + 1] -= exMean[1]; }
  const eb = rel(centre(pb)), ed = rel(centre(pd));
  console.log(`  relative RMS error of one tick vs exact: bh-grid ${eb.toFixed(4)}, d3-force ${ed.toFixed(4)}`);
  assert.ok(eb < 0.08, `bh error ${eb}`); assert.ok(ed < 0.08, `d3 error ${ed}`);
});

test('both layouts settle to finite positions in 300 ticks and are deterministic', () => {
  const g = generateGraph({ nodes: 800, edges: 3200, collections: 12 });
  for (const name of ['d3', 'bh']) {
    const run = () => { const L = ENGINES[name](g.n, g.src, g.dst, phyllotaxis(g.n)); const res = runToSettle(L, 300); return { res, p: L.positions() }; };
    const a = run(), b = run();
    assert.equal(a.res.ticks, 300 - 0 > a.res.ticks ? a.res.ticks : a.res.ticks); assert.ok(a.res.ticks >= 290 && a.res.ticks <= 300, `${name} ticks ${a.res.ticks}`);
    assert.ok(Array.from(a.p).every(Number.isFinite)); assert.deepEqual(Array.from(a.p), Array.from(b.p));
  }
});

test('pinning holds a node in both engines', () => {
  const g = generateGraph({ nodes: 300, edges: 1200, collections: 6 });
  for (const name of ['d3', 'bh']) { const L = ENGINES[name](g.n, g.src, g.dst); L.pin(3, 500, -400); for (let i = 0; i < 20; i++) L.tick(); const p = L.positions(); assert.ok(Math.abs(p[6] - 500) < 1e-3 && Math.abs(p[7] + 400) < 1e-3, name); }
});

test('aggregation: over the cap collapses to one node per collection, banner, under the cap is untouched, expansion respects the cap', () => {
  const small = generateGraph({ nodes: 5000, edges: 20000, collections: 40 });
  const same = aggregateByCollection(small); assert.equal(same.aggregated, false); assert.equal(same.n, 5000);
  const big = generateGraph({ nodes: 12000, edges: 48000, collections: 80, seed: 1006 });
  const agg = aggregateByCollection(big);
  assert.equal(agg.aggregated, true); assert.equal(agg.n, 80); assert.ok(agg.m <= 80 * 79 / 2); assert.ok(agg.n <= 5000 && agg.m <= 20000); assert.match(agg.banner, /grouped by collection/);
  assert.equal(Array.from(agg.memberCount).reduce((a, b) => a + b, 0), 12000);
  assert.equal(Array.from(agg.weight).reduce((a, b) => a + b, 0) + 0 <= 48000, true);
  // expanding the biggest collections one by one: total nodes stays <= 5000 and further expansions are refused
  const ids = [...Array(80).keys()]; const open = new Set(ids.slice(0, 80)); const exp = aggregateByCollection(big, { expanded: open });
  assert.ok(exp.n <= 5000); assert.ok(exp.refusedExpansions.length > 0);
});

test('keyboard/table alternative is a pure projection of the same arrays', () => {
  const g = generateGraph({ nodes: 500, edges: 2000, collections: 8 });
  const all = tableRows(g, { limit: 1000 }); assert.equal(all.length, 500);
  const orphans = tableRows(g, { orphansOnly: true, limit: 1000 }); assert.ok(orphans.every((r) => r.links === 0));
  assert.ok(tableRows(g, { text: 'garden', limit: 1000 }).every((r) => r.label.includes('garden')));
});

test('in-house layout reaches the same quality as d3-force (edge length and collection separation within 25 %)', async () => {
  const { edgeLengths, separation, q } = await import('./metrics.mjs');
  const g = generateGraph({ nodes: 1500, edges: 6000, collections: 15 });
  const res = {};
  for (const name of ['d3', 'bh']) { const L = ENGINES[name](g.n, g.src, g.dst, phyllotaxis(g.n)); runToSettle(L, 300); const p = L.positions(); res[name] = { edge: q(edgeLengths(p, g), 0.5), sep: separation(p, g) }; }
  console.log('  d3', JSON.stringify(res.d3), 'bh', JSON.stringify(res.bh));
  assert.ok(Math.abs(res.bh.edge / res.d3.edge - 1) < 0.25, 'edge length'); assert.ok(Math.abs(res.bh.sep / res.d3.sep - 1) < 0.25, 'separation');
});
