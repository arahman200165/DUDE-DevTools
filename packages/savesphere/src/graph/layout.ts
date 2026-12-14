/**
 * The graph layout (32-SS5, Milestone 1020, PD-251 as amended by spike 1005): an in-house force layout with NO dependency, ported from the spike's `createBHLayout`. It keeps d3-force's forces and alpha schedule (link
 * force with degree-based strength and bias, many-body charge with a Barnes-Hut opening criterion, x/y gravity, centering, velocity decay) on typed arrays; the charge force uses an implicit fixed-depth grid pyramid
 * (a quadtree with no allocation: counting-sort leaf cells plus per-level sums). The spike measured it at the same quality as d3-force (edge length and collection separation within 1 %), 3.5 to 4.5 times faster
 * (5,000 nodes and 20,000 edges settle in 1.9 s on Node 24; 12,000 and 48,000 in 5.3 s), deterministic, 82 lines of engine.
 *
 * It must run in a Worker for a 5,000-node graph (the same 300 ticks in one main-thread task block the page for 2.3 to 2.6 s): `run({ maxIterations, maxMs })` returns after a wall-clock budget so a host can slice the
 * work, and `positions()` returns a copy as a `Float32Array` of x, y pairs in node order. The module has no host globals: the clock is injectable (`now`, default `Date.now`).
 *
 * Stability (spike): reheating a settled layout at alpha 0.3 moved existing nodes by a mean of 57 units at 5,000 nodes, too much. An incremental update therefore reheats at `REHEAT_ALPHA` (0.08; the spike
 * recorded only that 0.05 to 0.1 was "to be measured", so 0.08 is the middle of that range, measured again in `layout.spec.ts`) and the layout of a stable graph is cached (`layoutCacheKey`, `mergeCachedPositions`),
 * not recomputed on every open.
 */

/** The alpha an incremental update starts at (positions known for most nodes). A fresh layout starts at 1. */
export const REHEAT_ALPHA = 0.08;
/** The alpha when many nodes have no cached position (more than a quarter): the layout needs room to place them. */
export const REHEAT_ALPHA_LARGE = 0.3;
/** Ticks from alpha 1 to `alphaMin` at the default decay. */
export const LAYOUT_SETTLE_TICKS = 300;

export interface LayoutGraph {
  nodes: readonly { id: string }[];
  edges: readonly { source: string; target: string }[];
}

export interface LayoutParams {
  /** The resting link length. */
  distance: number;
  /** The many-body charge (negative repels). */
  charge: number;
  /** The Barnes-Hut opening criterion. */
  theta: number;
  gravity: number;
  /** The share of velocity kept each tick (d3's 1 - velocityDecay). */
  velocityDecay: number;
  alphaMin: number;
  alphaDecay: number;
}

export const DEFAULT_LAYOUT_PARAMS: LayoutParams = {
  distance: 30,
  charge: -30,
  theta: 0.9,
  gravity: 0.03,
  velocityDecay: 0.6,
  alphaMin: 0.001,
  alphaDecay: 1 - Math.pow(0.001, 1 / LAYOUT_SETTLE_TICKS),
};

export interface LayoutOptions extends Partial<LayoutParams> {
  /** Seeds the initial positions and the tie-breaking jiggle. Default 1. */
  seed?: number;
  /** Initial positions as x, y pairs in node order (a cache hit, or `mergeCachedPositions`). Without them the seeded initial placement is used. */
  positions?: ArrayLike<number>;
  /** The starting alpha: 1 for a fresh layout, `REHEAT_ALPHA` when `positions` is given (the default for each). */
  alpha?: number;
  /** The clock for `run`'s time budget. Default `Date.now`. */
  now?: () => number;
}

export interface LayoutRunOptions {
  /** At most this many ticks. Default 300. */
  maxIterations?: number;
  /** Stop after about this many milliseconds. Default no limit. */
  maxMs?: number;
}

export interface LayoutRunResult {
  iterations: number;
  ms: number;
  /** The layout reached alpha <= alphaMin. */
  settled: boolean;
}

export interface Layout {
  readonly n: number;
  alpha(): number;
  settled(): boolean;
  /** Runs exactly `ticks` ticks (default 1) and returns how many ran. */
  step(ticks?: number): number;
  /** Ticks until settled, the iteration budget or the time budget, whichever comes first. */
  run(options?: LayoutRunOptions): LayoutRunResult;
  /** Restarts the schedule at `alpha` (default `REHEAT_ALPHA`). */
  reheat(alpha?: number): void;
  /** A copy of the positions: x, y pairs in node order. */
  positions(): Float32Array;
  /** Holds node `index` at a point (a drag); `unpin` releases it. */
  pin(index: number, x: number, y: number): void;
  unpin(index: number): void;
}

/** A small seeded generator (mulberry32). */
export function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a over UTF-16 code units, folded with a seed; a stable 32-bit hash of a string. */
export function hashString(text: string, seed = 0): number {
  let h = (2166136261 ^ (seed >>> 0)) >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/**
 * The seeded initial position of a node on a disc of radius 10 * sqrt(n) (the spike's phyllotaxis extent). It depends only on the id, the seed and the node count, never on the order of the nodes, so a node
 * keeps its starting point when the list is reordered.
 */
export function seededPosition(id: string, seed: number, n: number): [number, number] {
  const angle = (hashString(id, seed) / 4294967296) * Math.PI * 2;
  const radius = 10 * Math.sqrt(Math.max(1, n)) * Math.sqrt(hashString(id, seed ^ 0x9e3779b9) / 4294967296);
  return [radius * Math.cos(angle), radius * Math.sin(angle)];
}

export function initialPositions(nodes: readonly { id: string }[], seed = 1): Float64Array {
  const out = new Float64Array(2 * nodes.length);
  for (let i = 0; i < nodes.length; i++) {
    const [x, y] = seededPosition((nodes[i] as { id: string }).id, seed, nodes.length);
    out[2 * i] = x;
    out[2 * i + 1] = y;
  }
  return out;
}

export function createLayout(graph: LayoutGraph, options: LayoutOptions = {}): Layout {
  const P: LayoutParams = { ...DEFAULT_LAYOUT_PARAMS, ...stripUndefined(options) };
  const n = graph.nodes.length;
  const seed = options.seed ?? 1;
  const now = options.now ?? Date.now;
  const init = options.positions ?? initialPositions(graph.nodes, seed);
  if (init.length < 2 * n) throw new RangeError('positions must hold an x and a y for every node');
  const index = new Map<string, number>();
  for (let i = 0; i < n; i++) index.set((graph.nodes[i] as { id: string }).id, i);
  // Edges over known nodes only; a self-loop carries no force.
  const srcList: number[] = [];
  const dstList: number[] = [];
  for (const edge of graph.edges) {
    const s = index.get(edge.source);
    const t = index.get(edge.target);
    if (s === undefined || t === undefined || s === t) continue;
    srcList.push(s);
    dstList.push(t);
  }
  const m = srcList.length;
  const src = Int32Array.from(srcList);
  const dst = Int32Array.from(dstList);

  const x = new Float64Array(n);
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) { x[i] = init[2 * i] as number; y[i] = init[2 * i + 1] as number; }
  const vx = new Float64Array(n);
  const vy = new Float64Array(n);
  const fx = new Float64Array(n);
  const fy = new Float64Array(n);
  const pinned = new Uint8Array(n);
  const deg = new Uint32Array(n);
  for (let e = 0; e < m; e++) { deg[src[e] as number] = (deg[src[e] as number] as number) + 1; deg[dst[e] as number] = (deg[dst[e] as number] as number) + 1; }
  const strength = new Float64Array(m);
  const bias = new Float64Array(m);
  for (let e = 0; e < m; e++) {
    const ds = deg[src[e] as number] as number;
    const dt = deg[dst[e] as number] as number;
    strength[e] = 1 / Math.min(ds, dt);
    bias[e] = ds / (ds + dt);
  }

  // The implicit pyramid: level l has 2^l x 2^l cells and the leaf level K holds the nodes (a counting sort).
  const K = Math.min(8, Math.max(3, Math.ceil(Math.log(Math.max(n, 2)) / Math.log(4))));
  const off = new Int32Array(K + 2);
  for (let l = 0; l <= K; l++) off[l + 1] = (off[l] as number) + (1 << (2 * l));
  const cells = off[K + 1] as number;
  const mass = new Float64Array(cells);
  const cx = new Float64Array(cells);
  const cy = new Float64Array(cells);
  const cellI = new Int16Array(cells);
  const cellJ = new Int16Array(cells);
  const cellL = new Uint8Array(cells);
  for (let l = 0; l <= K; l++) {
    const s = 1 << l;
    for (let j = 0; j < s; j++) for (let i = 0; i < s; i++) { const g = (off[l] as number) + j * s + i; cellI[g] = i; cellJ[g] = j; cellL[g] = l; }
  }
  const leafStart = new Int32Array((1 << (2 * K)) + 1);
  const order = new Int32Array(n);
  const leafOf = new Int32Array(n);
  const stack = new Int32Array(4 * (K + 2) + 8);

  let alpha = options.alpha ?? (options.positions === undefined ? 1 : REHEAT_ALPHA);
  let jig = (seed >>> 0) || 1;
  const jiggle = (): number => { jig = (Math.imul(jig, 1664525) + 1013904223) >>> 0; return (jig / 4294967296 - 0.5) * 1e-6; };

  /** Bins the nodes into the pyramid; returns the side length of the root cell. */
  function build(): number {
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
    for (let i = 0; i < n; i++) {
      const xi = x[i] as number; const yi = y[i] as number;
      if (xi < x0) x0 = xi; if (xi > x1) x1 = xi; if (yi < y0) y0 = yi; if (yi > y1) y1 = yi;
    }
    const size = Math.max(x1 - x0, y1 - y0, 1) * 1.000001;
    const side = 1 << K;
    const leafSize = size / side;
    mass.fill(0); cx.fill(0); cy.fill(0); leafStart.fill(0);
    const base = off[K] as number;
    for (let i = 0; i < n; i++) {
      const li = Math.min(side - 1, (((x[i] as number) - x0) / leafSize) | 0);
      const lj = Math.min(side - 1, (((y[i] as number) - y0) / leafSize) | 0);
      const c = lj * side + li;
      leafOf[i] = c; leafStart[c + 1] = (leafStart[c + 1] as number) + 1;
      mass[base + c] = (mass[base + c] as number) + 1; cx[base + c] = (cx[base + c] as number) + (x[i] as number); cy[base + c] = (cy[base + c] as number) + (y[i] as number);
    }
    for (let c = 0; c < side * side; c++) leafStart[c + 1] = (leafStart[c + 1] as number) + (leafStart[c] as number);
    const fill = leafStart.slice(0, side * side);
    for (let i = 0; i < n; i++) { const c = leafOf[i] as number; order[fill[c] as number] = i; fill[c] = (fill[c] as number) + 1; }
    for (let l = K - 1; l >= 0; l--) {
      const s = 1 << l;
      const cs = 1 << (l + 1);
      for (let j = 0; j < cs; j++) {
        for (let i = 0; i < cs; i++) {
          const child = (off[l + 1] as number) + j * cs + i;
          const par = (off[l] as number) + (j >> 1) * s + (i >> 1);
          mass[par] = (mass[par] as number) + (mass[child] as number); cx[par] = (cx[par] as number) + (cx[child] as number); cy[par] = (cy[par] as number) + (cy[child] as number);
        }
      }
    }
    for (let g = 0; g < cells; g++) { const mg = mass[g] as number; if (mg > 0) { cx[g] = (cx[g] as number) / mg; cy[g] = (cy[g] as number) / mg; } }
    return size;
  }

  function charge(size: number): void {
    const th2 = P.theta * P.theta;
    const side = 1 << K;
    const k0 = P.charge * alpha;
    for (let a = 0; a < n; a++) {
      const ax = x[a] as number; const ay = y[a] as number;
      let ux = 0; let uy = 0; let sp = 0;
      stack[sp++] = 0;
      while (sp > 0) {
        const g = stack[--sp] as number;
        const mg = mass[g] as number;
        if (mg === 0) continue;
        const l = cellL[g] as number;
        let dx = (cx[g] as number) - ax;
        let dy = (cy[g] as number) - ay;
        let d2 = dx * dx + dy * dy;
        const w = size / (1 << l);
        if ((w * w) / th2 < d2) {
          // Far enough: the cell acts as one mass.
          if (dx === 0) { dx = jiggle(); d2 += dx * dx; }
          if (dy === 0) { dy = jiggle(); d2 += dy * dy; }
          if (d2 < 1) d2 = Math.sqrt(d2);
          const k = (k0 * mg) / d2;
          ux += dx * k; uy += dy * k;
        } else if (l === K) {
          // A leaf: exact pairs.
          const c = (cellJ[g] as number) * side + (cellI[g] as number);
          const end = leafStart[c + 1] as number;
          for (let q = leafStart[c] as number; q < end; q++) {
            const b = order[q] as number;
            if (b === a) continue;
            let ddx = (x[b] as number) - ax;
            let ddy = (y[b] as number) - ay;
            let dd = ddx * ddx + ddy * ddy;
            if (ddx === 0) { ddx = jiggle(); dd += ddx * ddx; }
            if (ddy === 0) { ddy = jiggle(); dd += ddy * ddy; }
            if (dd < 1) dd = Math.sqrt(dd);
            const k = k0 / dd;
            ux += ddx * k; uy += ddy * k;
          }
        } else {
          const s2 = 1 << (l + 1);
          const i2 = (cellI[g] as number) << 1;
          const j2 = (cellJ[g] as number) << 1;
          const b2 = off[l + 1] as number;
          stack[sp++] = b2 + j2 * s2 + i2; stack[sp++] = b2 + j2 * s2 + i2 + 1; stack[sp++] = b2 + (j2 + 1) * s2 + i2; stack[sp++] = b2 + (j2 + 1) * s2 + i2 + 1;
        }
      }
      vx[a] = (vx[a] as number) + ux; vy[a] = (vy[a] as number) + uy;
    }
  }

  function links(): void {
    for (let e = 0; e < m; e++) {
      const s = src[e] as number; const t = dst[e] as number;
      let dx = (x[t] as number) + (vx[t] as number) - (x[s] as number) - (vx[s] as number) || jiggle();
      let dy = (y[t] as number) + (vy[t] as number) - (y[s] as number) - (vy[s] as number) || jiggle();
      let l = Math.sqrt(dx * dx + dy * dy);
      l = ((l - P.distance) / l) * alpha * (strength[e] as number);
      dx *= l; dy *= l;
      const b = bias[e] as number;
      vx[t] = (vx[t] as number) - dx * b; vy[t] = (vy[t] as number) - dy * b; vx[s] = (vx[s] as number) + dx * (1 - b); vy[s] = (vy[s] as number) + dy * (1 - b);
    }
  }

  function tick(): void {
    alpha += (0 - alpha) * P.alphaDecay;
    links();
    charge(build());
    let sx = 0; let sy = 0;
    for (let i = 0; i < n; i++) { vx[i] = (vx[i] as number) - (x[i] as number) * P.gravity * alpha; vy[i] = (vy[i] as number) - (y[i] as number) * P.gravity * alpha; }
    for (let i = 0; i < n; i++) { sx += x[i] as number; sy += y[i] as number; }
    sx /= n; sy /= n;
    for (let i = 0; i < n; i++) { x[i] = (x[i] as number) - sx; y[i] = (y[i] as number) - sy; } // centering before integration, as in d3, so a pin wins
    for (let i = 0; i < n; i++) {
      if (pinned[i] === 1) { x[i] = fx[i] as number; y[i] = fy[i] as number; vx[i] = 0; vy[i] = 0; } else {
        vx[i] = (vx[i] as number) * P.velocityDecay; vy[i] = (vy[i] as number) * P.velocityDecay;
        x[i] = (x[i] as number) + (vx[i] as number); y[i] = (y[i] as number) + (vy[i] as number);
      }
    }
  }

  const layout: Layout = {
    n,
    alpha: () => alpha,
    settled: () => alpha <= P.alphaMin,
    step(ticks = 1) {
      if (n === 0) return 0;
      for (let t = 0; t < ticks; t++) tick();
      return ticks;
    },
    run(runOptions = {}) {
      const maxIterations = runOptions.maxIterations ?? LAYOUT_SETTLE_TICKS;
      const maxMs = runOptions.maxMs ?? Infinity;
      const started = now();
      let iterations = 0;
      while (n > 0 && iterations < maxIterations && alpha > P.alphaMin) {
        tick();
        iterations++;
        if (now() - started >= maxMs) break;
      }
      return { iterations, ms: now() - started, settled: alpha <= P.alphaMin };
    },
    reheat(next = REHEAT_ALPHA) { alpha = next; },
    positions() {
      const out = new Float32Array(2 * n);
      for (let i = 0; i < n; i++) { out[2 * i] = x[i] as number; out[2 * i + 1] = y[i] as number; }
      return out;
    },
    pin(i, px, py) { if (i < 0 || i >= n) return; pinned[i] = 1; fx[i] = px; fy[i] = py; },
    unpin(i) { if (i >= 0 && i < n) pinned[i] = 0; },
  };
  return layout;
}

function stripUndefined(options: LayoutOptions): Partial<LayoutParams> {
  const out: Partial<LayoutParams> = {};
  for (const key of ['distance', 'charge', 'theta', 'gravity', 'velocityDecay', 'alphaMin', 'alphaDecay'] as const) {
    const value = options[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** A position cache: node id to its settled x, y. */
export type PositionCache = ReadonlyMap<string, readonly [number, number]>;

/** The cache entries of a settled layout, ready to store under `layoutCacheKey`. */
export function positionsToCache(nodes: readonly { id: string }[], positions: ArrayLike<number>): Map<string, [number, number]> {
  const out = new Map<string, [number, number]>();
  for (let i = 0; i < nodes.length; i++) out.set((nodes[i] as { id: string }).id, [positions[2 * i] as number, positions[2 * i + 1] as number]);
  return out;
}

export interface MergedPositions {
  /** x, y pairs in node order: the cached position where there is one, else the centroid of the placed neighbors (plus a seeded offset of about one link length), else the seeded initial position. */
  positions: Float64Array;
  cachedCount: number;
  newCount: number;
  /** The alpha to start the layout at: 1 with no cache, `REHEAT_ALPHA` for a mostly cached graph, `REHEAT_ALPHA_LARGE` when more than a quarter of the nodes are new. */
  alpha: number;
}

/** Seeds an incremental layout from cached positions. Deterministic in (graph, cache, seed). */
export function mergeCachedPositions(graph: LayoutGraph, cache: PositionCache, seed = 1): MergedPositions {
  const n = graph.nodes.length;
  const positions = new Float64Array(2 * n);
  const placed = new Uint8Array(n);
  const index = new Map<string, number>();
  let cachedCount = 0;
  for (let i = 0; i < n; i++) {
    const id = (graph.nodes[i] as { id: string }).id;
    index.set(id, i);
    const hit = cache.get(id);
    if (hit !== undefined && Number.isFinite(hit[0]) && Number.isFinite(hit[1])) { positions[2 * i] = hit[0]; positions[2 * i + 1] = hit[1]; placed[i] = 1; cachedCount++; }
  }
  const neighbors: number[][] = Array.from({ length: n }, () => []);
  for (const edge of graph.edges) {
    const s = index.get(edge.source);
    const t = index.get(edge.target);
    if (s === undefined || t === undefined || s === t) continue;
    (neighbors[s] as number[]).push(t);
    (neighbors[t] as number[]).push(s);
  }
  const unplaced: number[] = [];
  for (let i = 0; i < n; i++) if (placed[i] === 0) unplaced.push(i);
  for (let pass = 0; pass < 2; pass++) {
    const next: number[] = [];
    const done: number[] = [];
    for (const i of unplaced) {
      let sx = 0; let sy = 0; let count = 0;
      for (const j of neighbors[i] as number[]) if (placed[j] === 1) { sx += positions[2 * j] as number; sy += positions[2 * j + 1] as number; count++; }
      if (count === 0) { next.push(i); continue; }
      done.push(i);
      const id = (graph.nodes[i] as { id: string }).id;
      const angle = (hashString(id, seed) / 4294967296) * Math.PI * 2;
      positions[2 * i] = sx / count + Math.cos(angle) * DEFAULT_LAYOUT_PARAMS.distance;
      positions[2 * i + 1] = sy / count + Math.sin(angle) * DEFAULT_LAYOUT_PARAMS.distance;
    }
    for (const i of done) placed[i] = 1;
    unplaced.length = 0;
    unplaced.push(...next);
  }
  for (const i of unplaced) {
    const [px, py] = seededPosition((graph.nodes[i] as { id: string }).id, seed, n);
    positions[2 * i] = px; positions[2 * i + 1] = py;
  }
  const newCount = n - cachedCount;
  const alpha = cachedCount === 0 ? 1 : newCount > n / 4 ? REHEAT_ALPHA_LARGE : REHEAT_ALPHA;
  return { positions, cachedCount, newCount, alpha };
}

/**
 * A stable cache key for the layout of a graph: a 64-bit hash (two FNV-1a lanes) of the sorted node ids, the sorted edge ids and the seed, so the order of the lists never matters and any change of a node or an
 * edge changes the key. A stable graph therefore reuses its cached positions; a changed one is laid out incrementally from `mergeCachedPositions`.
 */
export function layoutCacheKey(graph: { nodes: readonly { id: string }[]; edges: readonly { id: string }[] }, seed = 1): string {
  const nodeIds = graph.nodes.map((node) => node.id).sort();
  const edgeIds = graph.edges.map((edge) => edge.id).sort();
  let a = hashString(`s${seed}`, 0);
  let b = hashString(`s${seed}`, 0x85ebca6b);
  const feed = (text: string): void => {
    a = hashString(text, a);
    b = hashString(text, b ^ 0xc2b2ae35);
  };
  feed(`n${nodeIds.length}`);
  for (const id of nodeIds) feed(id);
  feed(`e${edgeIds.length}`);
  for (const id of edgeIds) feed(id);
  return `${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`;
}
