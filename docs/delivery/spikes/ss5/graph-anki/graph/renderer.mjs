// Canvas 2D graph renderer (32-SS5 spike 1005). One canvas, no per-node objects: typed arrays, viewport culling, batched paths, level of detail.
//  - edges are sorted by kind once, so each kind is ONE path (moveTo/lineTo per visible edge, one stroke); derived (AI) edges are dashed, never mixed into the solid batch
//  - nodes are bucketed by type: ONE path and one fill per type; under 1.5 px on screen a node is a 2 px rect instead of an arc
//  - labels only when zoomed (>= labelZoom), highest degree first, capped, with a coarse collision grid
//  - colours are read from CSS custom properties (theme tokens) and re-read by `readTokens()` (the app calls it when AppearanceService.revision() changes)
import { EDGE_KINDS, NODE_TYPES } from './gen.mjs';

const TWO_PI = Math.PI * 2;

export class GraphView {
  constructor(canvas, graph, opts = {}) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d', { alpha: false, desynchronized: false });
    this.g = graph; this.n = graph.n; this.m = graph.m;
    this.o = { labelZoom: 1.2, labelCap: 120, nodeRectBelowPx: 1.5, edgeAlphaFar: 0.28, edgeAlphaNear: 0.45, edgePxBudget: 1_200_000, ...opts };
    this.k = 1; this.tx = 0; this.ty = 0; this.cssW = 0; this.cssH = 0; this.dpr = 1;
    this.px = new Float32Array(this.n); this.py = new Float32Array(this.n);
    this.radius = new Float32Array(this.n); for (let i = 0; i < this.n; i++) this.radius[i] = 2 + Math.sqrt(graph.degree[i]) * 0.9 + (graph.memberCount ? Math.sqrt(graph.memberCount[i] - 1) * 2.5 : 0);
    // edges sorted by kind (stable), ranges per kind
    const idx = Array.from({ length: this.m }, (_, e) => e).sort((a, b) => graph.kind[a] - graph.kind[b] || a - b);
    this.es = new Int32Array(this.m); this.ed = new Int32Array(this.m); this.kindStart = new Int32Array(EDGE_KINDS.length + 1);
    for (let j = 0; j < this.m; j++) { this.es[j] = graph.src[idx[j]]; this.ed[j] = graph.dst[idx[j]]; this.kindStart[graph.kind[idx[j]] + 1]++; }
    for (let i = 0; i < EDGE_KINDS.length; i++) this.kindStart[i + 1] += this.kindStart[i];
    this.byDegree = Int32Array.from({ length: this.n }, (_, i) => i).sort((a, b) => graph.degree[b] - graph.degree[a]);
    const T = NODE_TYPES.length + 1; this.bucket = Array.from({ length: T }, () => new Int32Array(this.n)); this.bucketN = new Int32Array(T);
    this.stats = { nodesDrawn: 0, edgesDrawn: 0, labels: 0 }; this.edgePxEstimate = 0;
    this.occ = new Uint8Array(1); this.readTokens(); this.dirty = true;
  }
  readTokens() {
    const cs = getComputedStyle(this.canvas); const v = (n, d) => cs.getPropertyValue(n).trim() || d;
    this.tok = { bg: v('--graph-bg', '#111'), edge: v('--graph-edge', '#888'), label: v('--graph-label', '#ddd'), labelBg: v('--graph-label-bg', '#111'), focus: v('--graph-focus', '#fff'), derived: v('--graph-derived', '#aaa'),
      types: Array.from({ length: NODE_TYPES.length + 1 }, (_, i) => v(`--graph-type-${i}`, '#6af')) };
    this.dirty = true;
  }
  resize(cssW, cssH, dpr) { this.cssW = cssW; this.cssH = cssH; this.dpr = dpr; this.canvas.width = Math.round(cssW * dpr); this.canvas.height = Math.round(cssH * dpr); this.occ = new Uint8Array(Math.ceil(cssW / 80) * Math.ceil(cssH / 14) + 8); }
  setPositions(p) { const n = this.n; for (let i = 0; i < n; i++) { this.px[i] = p[2 * i]; this.py[i] = p[2 * i + 1]; } this.dirty = true; }
  extent() { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (let i = 0; i < this.n; i++) { const x = this.px[i], y = this.py[i]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } return { x0, y0, x1, y1 }; }
  fit(pad = 0.92) { const e = this.extent(); const w = e.x1 - e.x0 || 1, h = e.y1 - e.y0 || 1; this.k = Math.min(this.cssW / w, this.cssH / h) * pad; this.tx = this.cssW / 2 - ((e.x0 + e.x1) / 2) * this.k; this.ty = this.cssH / 2 - ((e.y0 + e.y1) / 2) * this.k; this.dirty = true; return this.k; }
  zoomAt(sx, sy, factor, min = 0.02, max = 12) { const k2 = Math.min(max, Math.max(min, this.k * factor)); const f = k2 / this.k; this.tx = sx - (sx - this.tx) * f; this.ty = sy - (sy - this.ty) * f; this.k = k2; this.dirty = true; }
  panBy(dx, dy) { this.tx += dx; this.ty += dy; this.dirty = true; }
  toWorld(sx, sy) { return [(sx - this.tx) / this.k, (sy - this.ty) / this.k]; }
  /** nearest visible node within `slop` screen px (linear scan over the culled set; 5,000 nodes is microseconds). */
  hit(sx, sy, slop = 6) { let best = -1, bd = Infinity; for (let i = 0; i < this.n; i++) { const x = this.px[i] * this.k + this.tx - sx, y = this.py[i] * this.k + this.ty - sy; const d = x * x + y * y; const r = Math.max(2, this.radius[i] * this.k) + slop; if (d < r * r && d < bd) { bd = d; best = i; } } return best; }

  draw(focus = -1, interacting = false) {
    const { ctx, k, tx, ty, px, py, g } = this; const W = this.cssW, H = this.cssH, o = this.o, tok = this.tok;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); ctx.fillStyle = tok.bg; ctx.fillRect(0, 0, W, H);
    const mx = 40; // cull margin in px
    const far = k < 0.35;
    // --- edges
    ctx.lineWidth = 1; let edgesDrawn = 0, edgePx = 0; // LOD: while interacting, the edge raster work (sum of screen-space segment lengths, the cost driver in software raster) is capped by sampling every `stride`-th edge; at rest everything is drawn.
    const stride = interacting ? Math.max(1, Math.ceil(this.edgePxEstimate / o.edgePxBudget)) : 1;
    for (let kind = 0; kind < EDGE_KINDS.length && !o.skipEdges; kind++) {
      const s = this.kindStart[kind], e = this.kindStart[kind + 1]; if (s === e) continue;
      const dashed = kind === EDGE_KINDS.length - 1;
      ctx.beginPath();
      for (let j = s; j < e; j += stride) {
        const a = this.es[j], b = this.ed[j]; const ax = px[a] * k + tx, ay = py[a] * k + ty, bx = px[b] * k + tx, by = py[b] * k + ty;
        if ((ax < -mx && bx < -mx) || (ax > W + mx && bx > W + mx) || (ay < -mx && by < -mx) || (ay > H + mx && by > H + mx)) continue;
        ctx.moveTo(ax, ay); ctx.lineTo(bx, by); edgesDrawn++; edgePx += Math.abs(ax - bx) + Math.abs(ay - by);
      }
      ctx.globalAlpha = far ? o.edgeAlphaFar : o.edgeAlphaNear; ctx.strokeStyle = dashed ? tok.derived : tok.edge;
      if (dashed) ctx.setLineDash([4, 4]);
      ctx.stroke(); if (dashed) ctx.setLineDash([]);
    }
    ctx.globalAlpha = 1;
    // --- nodes (bucketed by type, one path per bucket)
    this.bucketN.fill(0); let nodesDrawn = 0; const memberTypes = NODE_TYPES.length;
    for (let i = 0; i < this.n && !o.skipNodes; i++) {
      const x = px[i] * k + tx, y = py[i] * k + ty; if (x < -mx || x > W + mx || y < -mx || y > H + mx) continue;
      const t = g.type[i] === 255 ? memberTypes : g.type[i]; this.bucket[t][this.bucketN[t]++] = i; nodesDrawn++;
    }
    for (let t = 0; t < this.bucket.length; t++) {
      const cnt = this.bucketN[t]; if (cnt === 0) continue; const list = this.bucket[t];
      ctx.beginPath();
      for (let q = 0; q < cnt; q++) { const i = list[q]; const x = px[i] * k + tx, y = py[i] * k + ty, r = this.radius[i] * k; if (r < o.nodeRectBelowPx) ctx.rect(x - 1, y - 1, 2, 2); else { ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, TWO_PI); } }
      ctx.fillStyle = tok.types[t]; ctx.fill();
    }
    if (focus >= 0) { const x = px[focus] * k + tx, y = py[focus] * k + ty; ctx.beginPath(); ctx.arc(x, y, Math.max(4, this.radius[focus] * k) + 3, 0, TWO_PI); ctx.strokeStyle = tok.focus; ctx.lineWidth = 2; ctx.stroke(); }
    // --- labels (only when zoomed in)
    let labels = 0;
    if (k >= o.labelZoom && !o.skipLabels) {
      ctx.font = '11px sans-serif'; ctx.textBaseline = 'middle'; ctx.fillStyle = tok.label; this.occ.fill(0); const gw = Math.ceil(W / 80);
      for (let q = 0; q < this.n && labels < o.labelCap; q++) {
        const i = this.byDegree[q]; const x = px[i] * k + tx, y = py[i] * k + ty; if (x < 0 || x > W || y < 0 || y > H) continue;
        const cx = (x / 80) | 0, cy = (y / 14) | 0, cell = cy * gw + cx; if (this.occ[cell]) continue; this.occ[cell] = 1;
        ctx.fillText(g.labels[i], x + Math.max(3, this.radius[i] * k) + 2, y); labels++;
      }
    }
    this.stats.nodesDrawn = nodesDrawn; this.edgePxEstimate = edgePx * stride; this.stats.stride = stride; this.stats.edgesDrawn = edgesDrawn; this.stats.edgePx = Math.round(edgePx); this.stats.labels = labels; this.dirty = false;
  }
}
