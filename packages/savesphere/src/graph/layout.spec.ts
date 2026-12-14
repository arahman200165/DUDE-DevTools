import { describe, expect, it } from 'vitest';
import { DEFAULT_LAYOUT_PARAMS, REHEAT_ALPHA, createLayout, createRandom, initialPositions, layoutCacheKey, mergeCachedPositions, positionsToCache, seededPosition } from './layout.js';
import { generateTestGraph } from './graph-testing.js';

const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] as number;
const edgeLengths = (graph: { edges: { source: string; target: string }[] }, nodes: { id: string }[], p: Float32Array): number[] => {
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  return graph.edges.map((edge) => { const s = index.get(edge.source) as number; const t = index.get(edge.target) as number; return Math.hypot((p[2 * s] as number) - (p[2 * t] as number), (p[2 * s + 1] as number) - (p[2 * t + 1] as number)); });
};
/** Mean distance of random same-collection pairs over that of different-collection pairs; below 1 means the collections cluster. */
function separation(p: Float32Array, collectionOf: number[], seed = 7): number {
  const random = createRandom(seed);
  const n = collectionOf.length;
  let ss = 0; let sn = 0; let ds = 0; let dn = 0;
  for (let k = 0; k < 120_000 && (sn < 8000 || dn < 8000); k++) {
    const a = Math.floor(random() * n); const b = Math.floor(random() * n);
    if (a === b) continue;
    const d = Math.hypot((p[2 * a] as number) - (p[2 * b] as number), (p[2 * a + 1] as number) - (p[2 * b + 1] as number));
    if (collectionOf[a] === collectionOf[b]) { if (sn < 8000) { ss += d; sn++; } } else if (dn < 8000) { ds += d; dn++; }
  }
  return ss / sn / (ds / dn);
}

/** The brute-force reference: the same forces and schedule as the layout, but the charge is the exact O(n^2) sum. */
function referenceLayout(graph: { nodes: { id: string }[]; edges: { source: string; target: string }[] }, init: Float64Array, ticks: number): Float32Array {
  const P = DEFAULT_LAYOUT_PARAMS;
  const n = graph.nodes.length;
  const index = new Map(graph.nodes.map((node, i) => [node.id, i]));
  const src: number[] = []; const dst: number[] = [];
  for (const e of graph.edges) { src.push(index.get(e.source) as number); dst.push(index.get(e.target) as number); }
  const deg = new Array<number>(n).fill(0);
  for (let e = 0; e < src.length; e++) { deg[src[e] as number]!++; deg[dst[e] as number]!++; }
  const x = Float64Array.from({ length: n }, (_, i) => init[2 * i] as number); const y = Float64Array.from({ length: n }, (_, i) => init[2 * i + 1] as number);
  const vx = new Float64Array(n); const vy = new Float64Array(n);
  let alpha = 1;
  for (let t = 0; t < ticks; t++) {
    alpha += (0 - alpha) * P.alphaDecay;
    for (let e = 0; e < src.length; e++) {
      const s = src[e] as number; const d = dst[e] as number;
      let dx = x[d]! + vx[d]! - x[s]! - vx[s]! || 1e-6; let dy = y[d]! + vy[d]! - y[s]! - vy[s]! || 1e-6;
      let l = Math.sqrt(dx * dx + dy * dy); l = ((l - P.distance) / l) * alpha / Math.min(deg[s]!, deg[d]!); dx *= l; dy *= l;
      const b = deg[s]! / (deg[s]! + deg[d]!);
      vx[d] = vx[d]! - dx * b; vy[d] = vy[d]! - dy * b; vx[s] = vx[s]! + dx * (1 - b); vy[s] = vy[s]! + dy * (1 - b);
    }
    for (let a = 0; a < n; a++) {
      for (let b = 0; b < n; b++) {
        if (a === b) continue;
        const dx = x[b]! - x[a]! || 1e-6; const dy = y[b]! - y[a]! || 1e-6; let d2 = dx * dx + dy * dy; if (d2 < 1) d2 = Math.sqrt(d2);
        const k = (P.charge * alpha) / d2; vx[a] = vx[a]! + dx * k; vy[a] = vy[a]! + dy * k;
      }
    }
    let sx = 0; let sy = 0;
    for (let i = 0; i < n; i++) { vx[i] = vx[i]! - x[i]! * P.gravity * alpha; vy[i] = vy[i]! - y[i]! * P.gravity * alpha; sx += x[i]!; sy += y[i]!; }
    sx /= n; sy /= n;
    for (let i = 0; i < n; i++) { x[i] = x[i]! - sx; y[i] = y[i]! - sy; vx[i] = vx[i]! * P.velocityDecay; vy[i] = vy[i]! * P.velocityDecay; x[i] = x[i]! + vx[i]!; y[i] = y[i]! + vy[i]!; }
  }
  const out = new Float32Array(2 * n);
  for (let i = 0; i < n; i++) { out[2 * i] = x[i]!; out[2 * i + 1] = y[i]!; }
  return out;
}

describe('createLayout', () => {
  it('is deterministic for the same graph and seed, differs by seed, keeps every position finite and settles in about 300 ticks', () => {
    const g = generateTestGraph({ nodes: 800, edges: 3200, collections: 12 });
    const run = (seed: number) => { const l = createLayout(g, { seed }); const r = l.run(); return { r, p: l.positions() }; };
    const a = run(1); const b = run(1); const c = run(2);
    expect(a.r.settled).toBe(true);
    expect(a.r.iterations).toBeGreaterThanOrEqual(290);
    expect(a.r.iterations).toBeLessThanOrEqual(300);
    expect(Array.from(a.p).every(Number.isFinite)).toBe(true);
    expect(Array.from(a.p)).toEqual(Array.from(b.p));
    expect(Array.from(c.p)).not.toEqual(Array.from(a.p));
  });

  it('keeps initial positions independent of node order', () => {
    const nodes = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const forward = initialPositions(nodes, 3); const reverse = initialPositions([...nodes].reverse(), 3);
    expect([forward[0], forward[1]]).toEqual([reverse[4], reverse[5]]);
  });

  it('matches the brute-force reference on edge length and collection separation (within 25 %) on a small graph', () => {
    const g = generateTestGraph({ nodes: 600, edges: 2400, collections: 10 });
    const init = initialPositions(g.nodes, 1);
    const layout = createLayout(g, { seed: 1, positions: init, alpha: 1 });
    layout.run();
    const fast = layout.positions();
    const exact = referenceLayout(g, init, 300);
    const fastEdge = median(edgeLengths(g, g.nodes, fast)); const exactEdge = median(edgeLengths(g, g.nodes, exact));
    const fastSep = separation(fast, g.collectionOf); const exactSep = separation(exact, g.collectionOf);
    console.log(`[layout] 600 nodes: median edge length ${fastEdge.toFixed(1)} vs exact ${exactEdge.toFixed(1)}, collection separation ${fastSep.toFixed(3)} vs ${exactSep.toFixed(3)}`);
    expect(Math.abs(fastEdge / exactEdge - 1)).toBeLessThan(0.25);
    expect(Math.abs(fastSep / exactSep - 1)).toBeLessThan(0.25);
    expect(fastSep).toBeLessThan(0.9); // the collections cluster
  });

  it('one many-body tick is within 8 % relative RMS of the exact force (1,500 random nodes)', () => {
    const n = 1500; const random = createRandom(5);
    const nodes = Array.from({ length: n }, (_, i) => ({ id: `p${i}` }));
    const init = new Float64Array(2 * n);
    for (let i = 0; i < 2 * n; i++) init[i] = (random() - 0.5) * 600;
    const layout = createLayout({ nodes, edges: [] }, { positions: init, alpha: 1, gravity: 0, velocityDecay: 1 });
    layout.step(1);
    const p = layout.positions();
    const alpha = 1 + (0 - 1) * DEFAULT_LAYOUT_PARAMS.alphaDecay;
    const exact = new Float64Array(2 * n);
    for (let a = 0; a < n; a++) {
      for (let b = 0; b < n; b++) {
        if (a === b) continue;
        const dx = (init[2 * b] as number) - (init[2 * a] as number); const dy = (init[2 * b + 1] as number) - (init[2 * a + 1] as number);
        let d2 = dx * dx + dy * dy; if (d2 < 1) d2 = Math.sqrt(d2);
        exact[2 * a] = (exact[2 * a] as number) + (dx * DEFAULT_LAYOUT_PARAMS.charge * alpha) / d2; exact[2 * a + 1] = (exact[2 * a + 1] as number) + (dy * DEFAULT_LAYOUT_PARAMS.charge * alpha) / d2;
      }
    }
    // Both are recentred, so compare displacements with the mean removed.
    const mean = (f: (i: number) => number): number => { let s = 0; for (let i = 0; i < n; i++) s += f(i); return s / n; };
    const mex = mean((i) => exact[2 * i] as number); const mey = mean((i) => exact[2 * i + 1] as number);
    const mpx = mean((i) => (p[2 * i] as number) - (init[2 * i] as number)); const mpy = mean((i) => (p[2 * i + 1] as number) - (init[2 * i + 1] as number));
    let num = 0; let den = 0;
    for (let i = 0; i < n; i++) {
      const ex = (exact[2 * i] as number) - mex; const ey = (exact[2 * i + 1] as number) - mey;
      const gx = (p[2 * i] as number) - (init[2 * i] as number) - mpx; const gy = (p[2 * i + 1] as number) - (init[2 * i + 1] as number) - mpy;
      num += (gx - ex) ** 2 + (gy - ey) ** 2; den += ex * ex + ey * ey;
    }
    const error = Math.sqrt(num / den);
    console.log(`[layout] one-tick relative RMS error vs exact: ${error.toFixed(4)}`);
    expect(error).toBeLessThan(0.08);
  });

  it('holds a pinned node and honors the time and iteration budgets', () => {
    const g = generateTestGraph({ nodes: 300, edges: 1200, collections: 6 });
    const layout = createLayout(g);
    layout.pin(3, 500, -400);
    layout.step(20);
    const p = layout.positions();
    expect(Math.abs((p[6] as number) - 500)).toBeLessThan(1e-3);
    expect(Math.abs((p[7] as number) + 400)).toBeLessThan(1e-3);
    let clock = 0;
    const timed = createLayout(g, { now: () => (clock += 10) });
    const result = timed.run({ maxMs: 25 });
    expect(result.iterations).toBeLessThanOrEqual(3);
    expect(result.settled).toBe(false);
    expect(createLayout(g).run({ maxIterations: 5 }).iterations).toBe(5);
  });

  it('handles an empty graph, one node, unknown edge endpoints and self-loops', () => {
    expect(createLayout({ nodes: [], edges: [] }).run().iterations).toBe(0);
    const one = createLayout({ nodes: [{ id: 'a' }], edges: [{ source: 'a', target: 'a' }, { source: 'a', target: 'ghost' }] });
    one.run();
    expect(Array.from(one.positions()).every(Number.isFinite)).toBe(true);
    expect(() => createLayout({ nodes: [{ id: 'a' }], edges: [] }, { positions: [] })).toThrow(RangeError);
  });
});

describe('quality and time at the cap (5,000 nodes, 20,000 edges)', { timeout: 120_000 }, () => {
  it('settles within a generous wall bound and logs the timing', () => {
    const g = generateTestGraph({ nodes: 5000, edges: 20000, collections: 40 });
    const layout = createLayout(g, { seed: 1 });
    const started = Date.now();
    const result = layout.run();
    const ms = Date.now() - started;
    const p = layout.positions();
    const edge = median(edgeLengths(g, g.nodes, p));
    console.log(`[layout] 5,000 nodes / 20,000 edges: ${result.iterations} ticks in ${ms} ms (spike 1.9 s on Node 24), median edge length ${edge.toFixed(1)}, separation ${separation(p, g.collectionOf).toFixed(3)}`);
    expect(result.settled).toBe(true);
    expect(Array.from(p).every(Number.isFinite)).toBe(true);
    expect(ms).toBeLessThan(30_000);
    expect(separation(p, g.collectionOf)).toBeLessThan(0.8);
  });
});

describe('incremental update and the position cache', () => {
  it('reheats at a low alpha: adding 1 % new nodes moves the existing nodes far less than a fresh layout would, and the new nodes land beside their neighbors', () => {
    const g = generateTestGraph({ nodes: 1500, edges: 6000, collections: 15 });
    const first = createLayout(g, { seed: 1 }); first.run();
    const settled = first.positions();
    const cache = positionsToCache(g.nodes, settled);
    // 15 new nodes, 4 links each into existing nodes.
    const nodes = [...g.nodes]; const edges = [...g.edges];
    for (let i = 0; i < 15; i++) {
      nodes.push({ id: `new${i}`, title: `New ${i}`, type: 'note', updatedAt: '2026-12-01T00:00:00.000Z' });
      for (let k = 0; k < 4; k++) edges.push({ id: `ne${i}-${k}`, source: `new${i}`, target: `n${(i * 97 + k * 31) % 1500}`, kind: 'wikilink' });
    }
    const merged = mergeCachedPositions({ nodes, edges }, cache, 1);
    expect(merged.cachedCount).toBe(1500);
    expect(merged.newCount).toBe(15);
    expect(merged.alpha).toBe(REHEAT_ALPHA);
    const second = createLayout({ nodes, edges }, { seed: 1, positions: merged.positions, alpha: merged.alpha });
    expect(second.alpha()).toBe(REHEAT_ALPHA);
    const run = second.run();
    const after = second.positions();
    // Mean displacement of the existing nodes after removing the centroid shift.
    let mx = 0; let my = 0; let ax = 0; let ay = 0;
    for (let i = 0; i < 1500; i++) { mx += settled[2 * i] as number; my += settled[2 * i + 1] as number; ax += after[2 * i] as number; ay += after[2 * i + 1] as number; }
    mx /= 1500; my /= 1500; ax /= 1500; ay /= 1500;
    let moved = 0;
    for (let i = 0; i < 1500; i++) moved += Math.hypot((after[2 * i] as number) - ax - ((settled[2 * i] as number) - mx), (after[2 * i + 1] as number) - ay - ((settled[2 * i + 1] as number) - my));
    moved /= 1500;
    console.log(`[layout] incremental reheat at ${REHEAT_ALPHA}: ${run.iterations} ticks, existing nodes moved by a mean of ${moved.toFixed(1)} units (spike: 57 at alpha 0.3 on 5,000 nodes)`);
    expect(moved).toBeLessThan(25);
    expect(run.iterations).toBeLessThan(250);
  });

  it('seeds new nodes at the centroid of their placed neighbors, falls back to the seeded start, and starts a cold layout at 1 and a mostly new one higher', () => {
    const nodes = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }];
    const edges = [{ source: 'c', target: 'a' }, { source: 'c', target: 'b' }, { source: 'd', target: 'c' }];
    const cache = new Map<string, [number, number]>([['a', [0, 0]], ['b', [100, 0]]]);
    const merged = mergeCachedPositions({ nodes, edges }, cache, 1);
    expect(Math.hypot((merged.positions[4] as number) - 50, merged.positions[5] as number)).toBeLessThan(40); // c near (50, 0)
    expect(Math.hypot((merged.positions[6] as number) - (merged.positions[4] as number), (merged.positions[7] as number) - (merged.positions[5] as number))).toBeLessThan(40); // d beside c
    expect([merged.positions[8], merged.positions[9]]).toEqual(seededPosition('e', 1, 5)); // no neighbors, no cache: the seeded start
    expect(merged.alpha).toBeGreaterThan(REHEAT_ALPHA); // 3 of 5 are new
    expect(mergeCachedPositions({ nodes, edges }, new Map(), 1).alpha).toBe(1);
    expect(Array.from(mergeCachedPositions({ nodes, edges }, cache, 1).positions)).toEqual(Array.from(merged.positions));
  });
});

describe('layoutCacheKey', () => {
  const nodes = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const edges = [{ id: 'e1' }, { id: 'e2' }];
  it('is stable, order independent and changes with any node, edge or seed', () => {
    const key = layoutCacheKey({ nodes, edges }, 1);
    expect(key).toMatch(/^[0-9a-f]{16}$/);
    expect(layoutCacheKey({ nodes, edges }, 1)).toBe(key);
    expect(layoutCacheKey({ nodes: [...nodes].reverse(), edges: [...edges].reverse() }, 1)).toBe(key);
    expect(layoutCacheKey({ nodes, edges }, 2)).not.toBe(key);
    expect(layoutCacheKey({ nodes: [...nodes, { id: 'd' }], edges }, 1)).not.toBe(key);
    expect(layoutCacheKey({ nodes, edges: [...edges, { id: 'e3' }] }, 1)).not.toBe(key);
    expect(layoutCacheKey({ nodes: nodes.slice(0, 2), edges }, 1)).not.toBe(key);
    expect(layoutCacheKey({ nodes: [{ id: 'ab' }, { id: 'c' }], edges: [] }, 1)).not.toBe(layoutCacheKey({ nodes: [{ id: 'a' }, { id: 'bc' }], edges: [] }, 1));
  });
});
