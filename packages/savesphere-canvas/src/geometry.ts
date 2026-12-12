/** Affine transform and bounds helpers for the canvas. Pure math on numbers; no element or store types. */
import { applyToPoint, IDENTITY, invert, isIdentity, isTranslation, meanScale, multiply, rotation, scaling, translation } from '@dude-devtools/savesphere-ink';
import type { Bounds, Matrix, Vec } from './types.js';

export { applyToPoint, IDENTITY, invert, isIdentity, isTranslation, meanScale, multiply, rotation, scaling, translation };

/** The matrix of a stored `x` field: absent is identity, two numbers a translation, six numbers a full matrix. Anything else (a damaged entry) is identity. */
export function matrixOf(x: readonly number[] | undefined | null): Matrix {
  if (!x) return [1, 0, 0, 1, 0, 0];
  if (x.length === 2 && Number.isFinite(x[0]) && Number.isFinite(x[1])) return [1, 0, 0, 1, x[0]!, x[1]!];
  if (x.length === 6 && x.every(Number.isFinite)) return [x[0]!, x[1]!, x[2]!, x[3]!, x[4]!, x[5]!];
  return [1, 0, 0, 1, 0, 0];
}

/** Rotation by `angle` radians about the point (cx, cy). */
export const rotateAbout = (angle: number, cx: number, cy: number): Matrix => rotation(angle, cx, cy);

/** Scaling by (sx, sy) about the point (cx, cy). */
export const scaleAbout = (sx: number, sy: number, cx: number, cy: number): Matrix => scaling(sx, sy, cx, cy);

export interface MatrixParts {
  x: number;
  y: number;
  /** Radians, from the first column. */
  rotation: number;
  scaleX: number;
  /** Signed: negative for a mirrored element. */
  scaleY: number;
}

/** Split a matrix into translation, rotation and scale (skew is folded into `scaleY`). */
export function decompose(m: Readonly<Matrix>): MatrixParts {
  const scaleX = Math.hypot(m[0], m[1]);
  const det = m[0] * m[3] - m[1] * m[2];
  return { x: m[4], y: m[5], rotation: scaleX === 0 ? 0 : Math.atan2(m[1], m[0]), scaleX, scaleY: scaleX === 0 ? 0 : det / scaleX };
}

/** The matrix with the given translation, rotation and scale (the inverse of `decompose` for a skew-free matrix). */
export function compose(p: MatrixParts): Matrix {
  const c = Math.cos(p.rotation);
  const s = Math.sin(p.rotation);
  return [c * p.scaleX, s * p.scaleX, -s * p.scaleY, c * p.scaleY, p.x, p.y];
}

/** The four corners of a `w` by `h` box placed by `m`: top-left, top-right, bottom-right, bottom-left. */
export function boxCorners(m: Readonly<Matrix> | undefined, w: number, h: number): [Vec, Vec, Vec, Vec] {
  const t = m ?? IDENTITY;
  return [applyToPoint(t, 0, 0), applyToPoint(t, w, 0), applyToPoint(t, w, h), applyToPoint(t, 0, h)];
}

export function boundsOfPoints(points: readonly Vec[]): Bounds {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of points) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1 };
}

/** The axis-aligned bounds of a `w` by `h` box placed by `m`, including rotation. */
export const boxBounds = (m: Readonly<Matrix> | undefined, w: number, h: number): Bounds => boundsOfPoints(boxCorners(m, w, h));

export function unionBounds(list: readonly Bounds[]): Bounds | undefined {
  if (list.length === 0) return undefined;
  const out: Bounds = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const b of list) {
    if (b.x0 < out.x0) out.x0 = b.x0;
    if (b.y0 < out.y0) out.y0 = b.y0;
    if (b.x1 > out.x1) out.x1 = b.x1;
    if (b.y1 > out.y1) out.y1 = b.y1;
  }
  return out;
}

export const padBounds = (b: Bounds, pad: number): Bounds => ({ x0: b.x0 - pad, y0: b.y0 - pad, x1: b.x1 + pad, y1: b.y1 + pad });
export const boundsCenter = (b: Bounds): Vec => [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
export const boundsIntersect = (a: Bounds, b: Bounds): boolean => a.x0 <= b.x1 && a.x1 >= b.x0 && a.y0 <= b.y1 && a.y1 >= b.y0;
export const boundsContain = (outer: Bounds, inner: Bounds): boolean => outer.x0 <= inner.x0 && outer.y0 <= inner.y0 && outer.x1 >= inner.x1 && outer.y1 >= inner.y1;
export const pointInBounds = (b: Bounds, x: number, y: number): boolean => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1;
export const isFiniteBounds = (b: Bounds): boolean => Number.isFinite(b.x0) && Number.isFinite(b.y0) && Number.isFinite(b.x1) && Number.isFinite(b.y1);

/** Point in a closed polygon (even-odd). */
export function pointInPolygon(x: number, y: number, poly: readonly Vec[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Distance from a point to a segment. */
export function distanceToSegment(px: number, py: number, a: Vec, b: Vec): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const u = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l2));
  return Math.hypot(px - (a[0] + u * dx), py - (a[1] + u * dy));
}

/** Distance from a point to a polyline (closed when `closed`). */
export function distanceToPolyline(px: number, py: number, pts: readonly Vec[], closed = false): number {
  if (pts.length === 0) return Infinity;
  if (pts.length === 1) return Math.hypot(px - pts[0]![0], py - pts[0]![1]);
  let best = Infinity;
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) best = Math.min(best, distanceToSegment(px, py, pts[i]!, pts[(i + 1) % pts.length]!));
  return best;
}

/**
 * The first point where the ray from `from` towards `towards` leaves the convex polygon `poly` (which contains `from`), or
 * `undefined` when `towards` lies inside the polygon or the points coincide.
 */
export function rayExit(from: Vec, towards: Vec, poly: readonly Vec[]): Vec | undefined {
  const dx = towards[0] - from[0];
  const dy = towards[1] - from[1];
  if (Math.hypot(dx, dy) < 1e-9) return undefined;
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    const ex = q[0] - p[0];
    const ey = q[1] - p[1];
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((p[0] - from[0]) * ey - (p[1] - from[1]) * ex) / den;
    const s = ((p[0] - from[0]) * dy - (p[1] - from[1]) * dx) / den;
    if (t > 1e-9 && s >= -1e-9 && s <= 1 + 1e-9 && t < best) best = t;
  }
  if (!Number.isFinite(best) || best >= 1) return undefined;
  return [from[0] + best * dx, from[1] + best * dy];
}
