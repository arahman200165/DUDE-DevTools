// Synthetic SaveSphere-like link graph (32-SS5 spike 1005). Deterministic (seeded). Used by Node and by the browser bundle.
// Structure: Chung-Lu style power-law expected degree (Pareto alpha), collections of Zipf-skewed size, ~80 % of edges inside a collection,
// ~5 % orphans (no edges at all), typed nodes, edge kinds as in PD-251 (wikilink, related, source, property, derived-from, derived = AI, dashed).

export const NODE_TYPES = ['note', 'bookmark', 'file', 'task', 'flashcard', 'person', 'event', 'journal'];
export const EDGE_KINDS = ['wikilink', 'related', 'source', 'property', 'derived-from', 'derived'];
// share of edges per kind (sums to 1)
const KIND_SHARE = [0.55, 0.15, 0.1, 0.12, 0.04, 0.04];
const TYPE_SHARE = [0.55, 0.15, 0.1, 0.06, 0.05, 0.04, 0.03, 0.02];

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(cdf, r) {
  let lo = 0, hi = cdf.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (cdf[mid] >= r) hi = mid; else lo = mid + 1; }
  return lo;
}
function cdfOf(w) { const c = new Float64Array(w.length); let s = 0; for (let i = 0; i < w.length; i++) { s += w[i]; c[i] = s; } for (let i = 0; i < w.length; i++) c[i] /= s; return c; }

/** @returns {{n:number,m:number,collection:Uint16Array,type:Uint8Array,degree:Uint32Array,src:Int32Array,dst:Int32Array,kind:Uint8Array,collections:string[],labels:string[]}} */
export function generateGraph({ nodes = 5000, edges = 20000, collections = 40, seed = 1005, orphanFraction = 0.05, intraFraction = 0.8, alpha = 2.2 } = {}) {
  const rnd = mulberry32(seed);
  const n = nodes;
  // Zipf-skewed collection sizes
  const cw = Array.from({ length: collections }, (_, i) => 1 / Math.pow(i + 1, 0.7));
  const ccdf = cdfOf(cw);
  const collection = new Uint16Array(n);
  for (let i = 0; i < n; i++) collection[i] = pick(ccdf, rnd());
  const tcdf = cdfOf(TYPE_SHARE);
  const type = new Uint8Array(n);
  for (let i = 0; i < n; i++) type[i] = pick(tcdf, rnd());
  // Pareto weights, orphans get weight 0
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = rnd() < orphanFraction ? 0 : Math.pow(1 - rnd(), -1 / (alpha - 1));
  const byC = Array.from({ length: collections }, () => []);
  for (let i = 0; i < n; i++) if (w[i] > 0) byC[collection[i]].push(i);
  const cCdf = byC.map((list) => (list.length > 1 ? cdfOf(list.map((i) => w[i])) : null));
  const allList = []; for (let i = 0; i < n; i++) if (w[i] > 0) allList.push(i);
  const allCdf = cdfOf(allList.map((i) => w[i]));
  const kcdf = cdfOf(KIND_SHARE);
  const seen = new Set();
  const src = new Int32Array(edges), dst = new Int32Array(edges), kind = new Uint8Array(edges);
  const degree = new Uint32Array(n);
  let m = 0, guard = 0;
  while (m < edges && guard++ < edges * 50) {
    const s = allList[pick(allCdf, rnd())];
    let t;
    const list = byC[collection[s]];
    if (rnd() < intraFraction && cCdf[collection[s]]) t = list[pick(cCdf[collection[s]], rnd())];
    else t = allList[pick(allCdf, rnd())];
    if (s === t) continue;
    const key = s < t ? s * n + t : t * n + s;
    if (seen.has(key)) continue;
    seen.add(key);
    src[m] = s; dst[m] = t; kind[m] = pick(kcdf, rnd()); degree[s]++; degree[t]++; m++;
  }
  const words = ['alpha', 'ledger', 'garden', 'recipe', 'trip', 'invoice', 'idea', 'draft', 'notes', 'plan', 'review', 'reading', 'paper', 'meeting', 'home', 'budget'];
  const labels = new Array(n);
  for (let i = 0; i < n; i++) labels[i] = `${words[(i * 7) % words.length]} ${words[(i * 13 + 5) % words.length]} ${i}`;
  const names = Array.from({ length: collections }, (_, i) => `Collection ${i + 1}`);
  return { n, m, collection, type, degree, src: src.slice(0, m), dst: dst.slice(0, m), kind: kind.slice(0, m), collections: names, labels };
}

export function graphStats(g) {
  const d = Array.from(g.degree).sort((a, b) => a - b);
  let orphans = 0; for (let i = 0; i < g.n; i++) if (g.degree[i] === 0) orphans++;
  const sizes = new Array(g.collections.length).fill(0); for (let i = 0; i < g.n; i++) sizes[g.collection[i]]++;
  let intra = 0; for (let e = 0; e < g.m; e++) if (g.collection[g.src[e]] === g.collection[g.dst[e]]) intra++;
  // log-log slope of the degree histogram tail (degree >= 3), least squares
  const hist = new Map(); for (const x of d) if (x >= 3) hist.set(x, (hist.get(x) ?? 0) + 1);
  const pts = [...hist.entries()].map(([k, c]) => [Math.log(k), Math.log(c)]);
  let slope = null;
  if (pts.length > 2) { const mx = pts.reduce((a, p) => a + p[0], 0) / pts.length, my = pts.reduce((a, p) => a + p[1], 0) / pts.length; let nume = 0, den = 0; for (const [x, y] of pts) { nume += (x - mx) * (y - my); den += (x - mx) ** 2; } slope = nume / den; }
  return { nodes: g.n, edges: g.m, collections: g.collections.length, orphans, orphanPct: +(100 * orphans / g.n).toFixed(2), intraCollectionEdgePct: +(100 * intra / g.m).toFixed(1), degreeMean: +(2 * g.m / g.n).toFixed(2), degreeMedian: d[d.length >> 1], degreeP99: d[Math.floor(d.length * 0.99)], degreeMax: d[d.length - 1], degreeLogLogSlope: slope === null ? null : +slope.toFixed(2), largestCollection: Math.max(...sizes), smallestCollection: Math.min(...sizes) };
}

/**
 * PD-251 aggregation: when nodes or edges exceed the cap, collapse nodes into one cluster node per collection (size = member count), with aggregated edges (weight = count).
 * `expanded` is a set of collection ids the user opened: their members are shown individually while the rendered total stays within the cap (extra expansions are refused).
 * Returns a graph-like object with the same arrays plus `aggregated`, `memberCount` and `weight`.
 */
export function aggregateByCollection(g, { maxNodes = 5000, maxEdges = 20000, expanded = new Set() } = {}) {
  if (g.n <= maxNodes && g.m <= maxEdges) return { aggregated: false, ...g, memberCount: new Uint32Array(g.n).fill(1), weight: new Uint32Array(g.m).fill(1), refusedExpansions: [] };
  const C = g.collections.length;
  const sizes = new Uint32Array(C); for (let i = 0; i < g.n; i++) sizes[g.collection[i]]++;
  // admit expansions greedily while the result stays inside the cap (cluster nodes + expanded members <= maxNodes; edges re-counted below)
  const open = new Set(); const refused = [];
  let nodeCount = C;
  for (const c of expanded) { if (nodeCount - 1 + sizes[c] <= maxNodes) { open.add(c); nodeCount += sizes[c] - 1; } else refused.push(c); }
  const id = new Int32Array(g.n); const outCollection = []; const outType = []; const outMembers = []; const outLabels = [];
  const clusterId = new Int32Array(C).fill(-1);
  const take = (key, col, typ, members, label) => { outCollection.push(col); outType.push(typ); outMembers.push(members); outLabels.push(label); return outCollection.length - 1; };
  for (let c = 0; c < C; c++) if (!open.has(c)) clusterId[c] = take(`c${c}`, c, 255, sizes[c], `${g.collections[c]} (${sizes[c]})`);
  for (let i = 0; i < g.n; i++) { const c = g.collection[i]; id[i] = open.has(c) ? take(`n${i}`, c, g.type[i], 1, g.labels[i]) : clusterId[c]; }
  const agg = new Map(); const kindOf = new Map();
  for (let e = 0; e < g.m; e++) {
    const a = id[g.src[e]], b = id[g.dst[e]];
    if (a === b) continue;
    const key = a < b ? a * nodeCount + b : b * nodeCount + a;
    agg.set(key, (agg.get(key) ?? 0) + 1); if (!kindOf.has(key)) kindOf.set(key, g.kind[e]);
  }
  const k = agg.size; const src = new Int32Array(k), dst = new Int32Array(k), kind = new Uint8Array(k), weight = new Uint32Array(k); let j = 0;
  for (const [key, wgt] of agg) { src[j] = Math.floor(key / nodeCount); dst[j] = key % nodeCount; kind[j] = kindOf.get(key); weight[j] = wgt; j++; }
  const n = outCollection.length; const degree = new Uint32Array(n); for (let e = 0; e < k; e++) { degree[src[e]]++; degree[dst[e]]++; }
  return { aggregated: true, n, m: k, collection: Uint16Array.from(outCollection), type: Uint8Array.from(outType), degree, src, dst, kind, collections: g.collections, labels: outLabels, memberCount: Uint32Array.from(outMembers), weight, refusedExpansions: refused,
    banner: `This graph has ${g.n.toLocaleString('en-US')} items and ${g.m.toLocaleString('en-US')} links, over the ${maxNodes.toLocaleString('en-US')} / ${maxEdges.toLocaleString('en-US')} limit, so items are grouped by collection. Open a collection to see its items.` };
}

/** Accessibility alternative (PD-251): the keyboard list/table is a plain projection of the same arrays, sorted and filterable, no layout needed. */
export function tableRows(g, { text = '', collection = -1, orphansOnly = false, limit = 200 } = {}) {
  const rows = []; const t = text.toLowerCase();
  for (let i = 0; i < g.n && rows.length < limit; i++) {
    if (collection >= 0 && g.collection[i] !== collection) continue;
    if (orphansOnly && g.degree[i] !== 0) continue;
    if (t && !g.labels[i].toLowerCase().includes(t)) continue;
    rows.push({ id: i, label: g.labels[i], type: NODE_TYPES[g.type[i]] ?? 'collection', collection: g.collections[g.collection[i]], links: g.degree[i] });
  }
  return rows;
}
