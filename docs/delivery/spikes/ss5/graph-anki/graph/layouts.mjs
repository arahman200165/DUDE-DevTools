// Two force layouts behind one interface (32-SS5 spike 1005):
//   createD3Layout  - d3-force 3.0.1 (ISC): forceLink + forceManyBody (Barnes-Hut quadtree of objects) + forceX/Y + forceCenter, ticked by hand.
//   createBHLayout  - in-house port: the same forces and the same alpha schedule on typed arrays, with the many-body force accelerated by an implicit fixed-depth
//                     grid pyramid (a quadtree with no allocation: counting-sort leaf cells + level sums, Barnes-Hut opening criterion). About 150 lines.
// Interface: { n, tick(), alpha(), setAlpha(a), reheat(a), positions() -> Float32Array(2n) copy, pin(i,x,y), unpin(i), raw: {x,y} }
import { forceSimulation, forceLink, forceManyBody, forceX, forceY, forceCenter } from 'd3-force';

export const DEFAULTS = { distance: 30, charge: -30, theta: 0.9, gravity: 0.03, velocityDecay: 0.6, alphaMin: 0.001, alphaDecay: 1 - Math.pow(0.001, 1 / 300) };

/** d3's own initial placement (phyllotaxis), so both engines can start from identical positions. */
export function phyllotaxis(n) {
  const out = new Float64Array(2 * n); const a = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) { const r = 10 * Math.sqrt(0.5 + i), t = i * a; out[2 * i] = r * Math.cos(t); out[2 * i + 1] = r * Math.sin(t); }
  return out;
}

export function createD3Layout(n, src, dst, init = phyllotaxis(n), o = {}) {
  const P = { ...DEFAULTS, ...o };
  const nodes = Array.from({ length: n }, (_, i) => ({ index: i, x: init[2 * i], y: init[2 * i + 1] }));
  const links = Array.from({ length: src.length }, (_, e) => ({ source: src[e], target: dst[e] }));
  const sim = forceSimulation(nodes).alphaMin(P.alphaMin).alphaDecay(P.alphaDecay).velocityDecay(1 - P.velocityDecay).stop()
    .force('link', forceLink(links).distance(P.distance).iterations(1))
    .force('charge', forceManyBody().strength(P.charge).theta(P.theta))
    .force('x', forceX(0).strength(P.gravity)).force('y', forceY(0).strength(P.gravity)).force('center', forceCenter(0, 0));
  return {
    n, kind: 'd3-force',
    tick() { sim.tick(); },
    alpha: () => sim.alpha(), setAlpha(a) { sim.alpha(a); }, reheat(a = 0.3) { sim.alpha(a); },
    positions() { const p = new Float32Array(2 * n); for (let i = 0; i < n; i++) { p[2 * i] = nodes[i].x; p[2 * i + 1] = nodes[i].y; } return p; },
    pin(i, x, y) { nodes[i].fx = x; nodes[i].fy = y; }, unpin(i) { nodes[i].fx = null; nodes[i].fy = null; },
    raw: { nodes },
  };
}

export function createBHLayout(n, src, dst, init = phyllotaxis(n), o = {}) {
  const P = { ...DEFAULTS, ...o };
  const x = Float64Array.from({ length: n }, (_, i) => init[2 * i]), y = Float64Array.from({ length: n }, (_, i) => init[2 * i + 1]);
  const vx = new Float64Array(n), vy = new Float64Array(n), fx = new Float64Array(n), fy = new Float64Array(n), pinned = new Uint8Array(n);
  const m = src.length, deg = new Uint32Array(n);
  for (let e = 0; e < m; e++) { deg[src[e]]++; deg[dst[e]]++; }
  const strength = new Float64Array(m), bias = new Float64Array(m);
  for (let e = 0; e < m; e++) { strength[e] = 1 / Math.min(deg[src[e]], deg[dst[e]]); bias[e] = deg[src[e]] / (deg[src[e]] + deg[dst[e]]); }
  // implicit pyramid: level l has 2^l x 2^l cells; leaf level K holds the nodes (counting sort)
  const K = Math.min(8, Math.max(3, Math.ceil(Math.log(Math.max(n, 2)) / Math.log(4))));
  const off = new Int32Array(K + 2); for (let l = 0; l <= K; l++) off[l + 1] = off[l] + (1 << (2 * l));
  const cells = off[K + 1];
  const mass = new Float64Array(cells), cx = new Float64Array(cells), cy = new Float64Array(cells);
  const cellI = new Int16Array(cells), cellJ = new Int16Array(cells), cellL = new Uint8Array(cells);
  for (let l = 0; l <= K; l++) { const s = 1 << l; for (let j = 0; j < s; j++) for (let i = 0; i < s; i++) { const g = off[l] + j * s + i; cellI[g] = i; cellJ[g] = j; cellL[g] = l; } }
  const leafStart = new Int32Array((1 << (2 * K)) + 1), order = new Int32Array(n), leafOf = new Int32Array(n), stack = new Int32Array(4 * (K + 2) + 8);
  let alpha = 1, jig = 1;
  const jiggle = () => { jig = (jig * 1664525 + 1013904223) >>> 0; return (jig / 4294967296 - 0.5) * 1e-6; };

  function build() {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < n; i++) { if (x[i] < x0) x0 = x[i]; if (x[i] > x1) x1 = x[i]; if (y[i] < y0) y0 = y[i]; if (y[i] > y1) y1 = y[i]; }
    const size = Math.max(x1 - x0, y1 - y0, 1) * 1.000001, side = 1 << K, leafSize = size / side;
    mass.fill(0); cx.fill(0); cy.fill(0); leafStart.fill(0);
    const base = off[K];
    for (let i = 0; i < n; i++) {
      const li = Math.min(side - 1, ((x[i] - x0) / leafSize) | 0), lj = Math.min(side - 1, ((y[i] - y0) / leafSize) | 0), c = lj * side + li;
      leafOf[i] = c; leafStart[c + 1]++; mass[base + c]++; cx[base + c] += x[i]; cy[base + c] += y[i];
    }
    for (let c = 0; c < side * side; c++) leafStart[c + 1] += leafStart[c];
    const fill = leafStart.slice(0, side * side); for (let i = 0; i < n; i++) order[fill[leafOf[i]]++] = i;
    for (let l = K - 1; l >= 0; l--) { const s = 1 << l, cs = 1 << (l + 1); for (let j = 0; j < cs; j++) for (let i = 0; i < cs; i++) { const child = off[l + 1] + j * cs + i, par = off[l] + (j >> 1) * s + (i >> 1); mass[par] += mass[child]; cx[par] += cx[child]; cy[par] += cy[child]; } }
    for (let g = 0; g < cells; g++) if (mass[g] > 0) { cx[g] /= mass[g]; cy[g] /= mass[g]; }
    return size;
  }

  function charge(size) {
    const th2 = P.theta * P.theta, side = 1 << K, k0 = P.charge * alpha;
    for (let a = 0; a < n; a++) {
      const ax = x[a], ay = y[a]; let ux = 0, uy = 0, sp = 0; stack[sp++] = 0;
      while (sp > 0) {
        const g = stack[--sp]; const mg = mass[g]; if (mg === 0) continue;
        const l = cellL[g]; let dx = cx[g] - ax, dy = cy[g] - ay, d2 = dx * dx + dy * dy; const w = size / (1 << l);
        if (w * w / th2 < d2) { // far enough: aggregate
          if (dx === 0) { dx = jiggle(); d2 += dx * dx; } if (dy === 0) { dy = jiggle(); d2 += dy * dy; }
          if (d2 < 1) d2 = Math.sqrt(d2); const k = k0 * mg / d2; ux += dx * k; uy += dy * k;
        } else if (l === K) { // leaf: exact pairs
          const c = cellJ[g] * side + cellI[g];
          for (let q = leafStart[c]; q < leafStart[c + 1]; q++) { const b = order[q]; if (b === a) continue; let ddx = x[b] - ax, ddy = y[b] - ay, dd = ddx * ddx + ddy * ddy; if (ddx === 0) { ddx = jiggle(); dd += ddx * ddx; } if (ddy === 0) { ddy = jiggle(); dd += ddy * ddy; } if (dd < 1) dd = Math.sqrt(dd); const k = k0 / dd; ux += ddx * k; uy += ddy * k; }
        } else { const s2 = 1 << (l + 1), i2 = cellI[g] << 1, j2 = cellJ[g] << 1, b2 = off[l + 1]; stack[sp++] = b2 + j2 * s2 + i2; stack[sp++] = b2 + j2 * s2 + i2 + 1; stack[sp++] = b2 + (j2 + 1) * s2 + i2; stack[sp++] = b2 + (j2 + 1) * s2 + i2 + 1; }
      }
      vx[a] += ux; vy[a] += uy;
    }
  }

  function links() {
    for (let e = 0; e < m; e++) {
      const s = src[e], t = dst[e];
      let dx = x[t] + vx[t] - x[s] - vx[s] || jiggle(), dy = y[t] + vy[t] - y[s] - vy[s] || jiggle();
      let l = Math.sqrt(dx * dx + dy * dy); l = (l - P.distance) / l * alpha * strength[e]; dx *= l; dy *= l;
      const b = bias[e]; vx[t] -= dx * b; vy[t] -= dy * b; vx[s] += dx * (1 - b); vy[s] += dy * (1 - b);
    }
  }

  return {
    n, kind: 'bh-grid',
    tick() {
      alpha += (0 - alpha) * P.alphaDecay;
      links(); charge(build());
      let sx = 0, sy = 0;
      for (let i = 0; i < n; i++) { vx[i] += -x[i] * P.gravity * alpha; vy[i] += -y[i] * P.gravity * alpha; }
      for (let i = 0; i < n; i++) { sx += x[i]; sy += y[i]; } sx /= n; sy /= n; for (let i = 0; i < n; i++) { x[i] -= sx; y[i] -= sy; } // forceCenter (before integration, as in d3, so a pin wins)
      for (let i = 0; i < n; i++) { if (pinned[i]) { x[i] = fx[i]; y[i] = fy[i]; vx[i] = vy[i] = 0; } else { vx[i] *= P.velocityDecay; vy[i] *= P.velocityDecay; x[i] += vx[i]; y[i] += vy[i]; } }
    },
    alpha: () => alpha, setAlpha(a) { alpha = a; }, reheat(a = 0.3) { alpha = a; },
    positions() { const p = new Float32Array(2 * n); for (let i = 0; i < n; i++) { p[2 * i] = x[i]; p[2 * i + 1] = y[i]; } return p; },
    pin(i, px, py) { pinned[i] = 1; fx[i] = px; fy[i] = py; }, unpin(i) { pinned[i] = 0; },
    raw: { x, y },
  };
}

export const ENGINES = { d3: createD3Layout, bh: createBHLayout };

/** Run to the settle point (alpha <= alphaMin) or the iteration budget. Returns { ticks, ms }. */
export function runToSettle(layout, budget = 300, alphaMin = DEFAULTS.alphaMin) {
  const t0 = performance.now(); let ticks = 0;
  while (ticks < budget && layout.alpha() > alphaMin) { layout.tick(); ticks++; }
  return { ticks, ms: performance.now() - t0 };
}
