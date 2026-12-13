// Layout quality and stability metrics (32-SS5 spike 1005). All pure functions over Float32Array/Float64Array positions (x0,y0,x1,y1,...).
import { mulberry32 } from './gen.mjs';

export function edgeLengths(p, g) { const a = new Float64Array(g.m); for (let e = 0; e < g.m; e++) a[e] = Math.hypot(p[2 * g.src[e]] - p[2 * g.dst[e]], p[2 * g.src[e] + 1] - p[2 * g.dst[e] + 1]); return a.sort(); }

/** mean distance of random same-collection pairs divided by mean distance of random different-collection pairs: below 1 means collections form clusters. */
export function separation(p, g, pairs = 20000, seed = 7) {
  const r = mulberry32(seed); let ss = 0, sn = 0, ds = 0, dn = 0;
  for (let k = 0; k < pairs * 6 && (sn < pairs || dn < pairs); k++) {
    const a = (r() * g.n) | 0, b = (r() * g.n) | 0; if (a === b) continue; const d = Math.hypot(p[2 * a] - p[2 * b], p[2 * a + 1] - p[2 * b + 1]);
    if (g.collection[a] === g.collection[b]) { if (sn < pairs) { ss += d; sn++; } } else if (dn < pairs) { ds += d; dn++; }
  }
  return (ss / sn) / (ds / dn);
}

/** share of nodes with another node closer than `eps` world units (hairball overlap). Grid hash, O(n). */
export function overlapShare(p, g, eps = 2) {
  const cell = new Map(); const key = (i, j) => i * 73856093 ^ j * 19349663; let bad = 0;
  for (let i = 0; i < g.n; i++) { const cx = Math.floor(p[2 * i] / eps), cy = Math.floor(p[2 * i + 1] / eps); const k = key(cx, cy); (cell.get(k) ?? cell.set(k, []).get(k)).push(i); }
  const hit = new Uint8Array(g.n);
  for (let i = 0; i < g.n; i++) { const cx = Math.floor(p[2 * i] / eps), cy = Math.floor(p[2 * i + 1] / eps); for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { const l = cell.get(key(cx + dx, cy + dy)); if (!l) continue; for (const j of l) if (j !== i && Math.hypot(p[2 * i] - p[2 * j], p[2 * i + 1] - p[2 * j + 1]) < eps) hit[i] = 1; } }
  for (let i = 0; i < g.n; i++) bad += hit[i]; return bad / g.n;
}

export function radius95(p, n) { const r = new Float64Array(n); for (let i = 0; i < n; i++) r[i] = Math.hypot(p[2 * i], p[2 * i + 1]); r.sort(); return r[Math.floor(n * 0.95)]; }

export function q(sorted, f) { return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * f))]; }

/** mean displacement of the first `n` nodes between two position sets after removing the centroid (the layouts recentre, so a pure translation is not movement). */
export function displacement(a, b, n) {
  let ax = 0, ay = 0, bx = 0, by = 0; for (let i = 0; i < n; i++) { ax += a[2 * i]; ay += a[2 * i + 1]; bx += b[2 * i]; by += b[2 * i + 1]; } ax /= n; ay /= n; bx /= n; by /= n;
  let sum = 0, max = 0; for (let i = 0; i < n; i++) { const d = Math.hypot(a[2 * i] - ax - (b[2 * i] - bx), a[2 * i + 1] - ay - (b[2 * i + 1] - by)); sum += d; if (d > max) max = d; }
  return { mean: sum / n, max };
}

export function hashPositions(p) { let h = 2166136261 >>> 0; const f = new Float32Array(p); const u = new Uint32Array(f.buffer); for (let i = 0; i < u.length; i++) { h ^= u[i]; h = Math.imul(h, 16777619) >>> 0; } return h.toString(16); }
