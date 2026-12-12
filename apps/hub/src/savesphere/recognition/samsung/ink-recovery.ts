/**
 * Vector ink recovery from one PDF page (32-SS4, Milestone 987; PD-231, PD-236). The proven logic of the Milestone 964 spike (`docs/delivery/spikes/ss4/recognition/samsung/recover-lib.mjs`), ported to TypeScript with hard bounds.
 * PURE: it takes the operator list pdf.js already produced and returns plain numbers; no file, no process, no pdf.js import (the caller passes pdf.js's `OPS` table), no clock except the injected one. It runs only inside the
 * recovery worker child (`ink-recovery-worker.ts`) and in specs.
 *
 * - **The walk.** A graphics-state walk (save, restore, transform, the form XObject matrix, fill and stroke colour, line width) over the operator list. pdf.js 6.5 delivers ONE `constructPath` per painted path, already flattened at
 *   8 steps per curve, so a painted path is one item in file order.
 * - **Classes.** A fill covering at least 85 % of the page, or a white fill, is `background`; a stroked straight line longer than 30 % of the shorter page side and under 1 pt wide is a `template-rule`; a light hairline (or a light
 *   fill) is `pale`; everything else is a pen path.
 * - **Strokes.** A stroked pen path IS the stroke. A filled outline is a pen stroke's outline: it is recovered by PAIRING its two edges (`pairCentreline`, the primary method, which survives self-crossing loops) or, when no consistent
 *   pairing exists, by the raster skeleton (Zhang-Suen thinning, the generic fallback). Strokes keep file order. Pressure and time are not in a PDF: the caller gives them a constant 0.5 and synthetic timestamps.
 * - **Bounds (PD-236).** A hostile page cannot make this run away: the operator count, the paint items, the flattened points, the recovered strokes and points (the ink engine's own ceilings), the raster of one outline and
 *   the wall-clock are all capped, and crossing any of them throws `RecoveryLimitError` (one closed type), never a hang or a crash. The caller treats that as "recovery failed for this page" and reads the rendered image instead.
 * - **Known, recorded gaps (spike).** Pen colours are ignored (every dark path is ink), highlighters (wide translucent fills) are read as ink because the fill alpha and blend state are not read, an erasure drawn as a white fill is
 *   `background` and so erases nothing, a clip path (`W n`) is not applied, text mixed into the page is not ink and is not removed from the page's text, a template drawn dark or as filled rectangles reads as ink, and a dab is one short
 *   stroke (grouping is later work).
 */

export type Pt = readonly [number, number];
export type Rgb = readonly [number, number, number];

/** The ceilings of one page's recovery. The stroke and point ceilings are the ink engine's (`WINDOWS_INK_LIMITS`), so a recovered set is always one an engine accepts. */
export const RECOVERY_LIMITS = {
  maxOperators: 2_000_000,
  maxPaintItems: 30_000,
  maxPathPoints: 1_500_000,
  maxStrokes: 4_000,
  maxPointsPerStroke: 12_000,
  maxStrokePoints: 150_000,
  /** The pixels of the raster one filled outline may need (the skeleton fallback). */
  maxSkeletonPixels: 2_000_000,
  /** How many outlines of one page may fall back to the skeleton (each costs raster work). */
  maxSkeletonOutlines: 300,
  timeBudgetMs: 30_000,
} as const;
export type RecoveryLimits = { [K in keyof typeof RECOVERY_LIMITS]: number };

export type RecoveryLimitCode = 'too-many-operators' | 'too-many-paths' | 'too-many-points' | 'too-many-strokes' | 'outline-too-large' | 'timeout';

/** A page crossed one of the ceilings above. */
export class RecoveryLimitError extends Error {
  override readonly name = 'RecoveryLimitError';
  constructor(readonly code: RecoveryLimitCode) {
    super(`recovery-limit: ${code}`);
  }
}

export interface PaintItem {
  kind: 'fill' | 'stroke';
  subs: Array<{ pts: Pt[]; closed: boolean }>;
  color: Rgb;
  /** Line width in page points (stroke items). */
  width: number;
  order: number;
}

export type PaintClass = 'pen' | 'background' | 'template-rule' | 'pale';

export interface RecoveryCounts {
  operators: number;
  paintItems: number;
  penPaths: number;
  fillPaths: number;
  strokePaths: number;
  imageOps: number;
  skippedBackground: number;
  skippedTemplateRule: number;
  skippedPale: number;
  /** Filled outlines recovered by pairing their two edges, and by the skeleton fallback. */
  paired: number;
  skeleton: number;
}

export interface RecoveredPageInk {
  width: number;
  height: number;
  /** Pen strokes in file order, page points, top-left origin. */
  strokes: Pt[][];
  counts: RecoveryCounts;
}

/** The pdf.js operator-list view the walk needs. */
export interface OperatorListLike { fnArray: ArrayLike<number>; argsArray: ArrayLike<unknown> }

// ---- the budget ---------------------------------------------------------------------------------------------------------------------------------------------------

export interface Budget {
  /** Throws `timeout` when the wall-clock is spent. Call it in every loop that can be long. */
  tick(): void;
  points(n: number): void;
  readonly limits: RecoveryLimits;
}

export function createBudget(limits: RecoveryLimits = RECOVERY_LIMITS, now: () => number = Date.now): Budget {
  const started = now();
  let pathPoints = 0;
  return {
    limits,
    tick() { if (now() - started > limits.timeBudgetMs) throw new RecoveryLimitError('timeout'); },
    points(n) { pathPoints += n; if (pathPoints > limits.maxPathPoints) throw new RecoveryLimitError('too-many-points'); },
  };
}

// ---- the walk -----------------------------------------------------------------------------------------------------------------------------------------------------

const SUB = { moveTo: 0, lineTo: 1, curveTo: 2, quadTo: 3, close: 4 } as const;
const hexToRgb = (value: unknown): Rgb => {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(value));
  return m ? [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)] : [0, 0, 0];
};
type Matrix = readonly [number, number, number, number, number, number];
const mulT = (m: Matrix, n: readonly number[]): Matrix => [
  m[0] * n[0]! + m[2] * n[1]!, m[1] * n[0]! + m[3] * n[1]!, m[0] * n[2]! + m[2] * n[3]!, m[1] * n[2]! + m[3] * n[3]!, m[0] * n[4]! + m[2] * n[5]! + m[4], m[1] * n[4]! + m[3] * n[5]! + m[5],
];
const apply = (m: Matrix, x: number, y: number): Pt => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** Flattened subpaths of one constructPath data array, in user space. An unknown opcode ends the path (it cannot resync). */
function subpaths(data: unknown, budget: Budget): Array<{ pts: Array<[number, number]>; closed: boolean }> {
  const out: Array<{ pts: Array<[number, number]>; closed: boolean }> = [];
  let cur: { pts: Array<[number, number]>; closed: boolean } | null = null;
  const flat = (Array.isArray(data) && data.length > 0 && ArrayBuffer.isView(data[0]) ? data[0] : data) as ArrayLike<number> | undefined;
  if (flat === undefined || typeof flat.length !== 'number') return out;
  const open = (): { pts: Array<[number, number]>; closed: boolean } => { if (cur === null) { cur = { pts: [], closed: false }; out.push(cur); } return cur; };
  let i = 0;
  let cx = 0;
  let cy = 0;
  while (i < flat.length) {
    budget.tick();
    const op = flat[i++];
    if (op === SUB.moveTo) { cx = flat[i++]!; cy = flat[i++]!; cur = { pts: [[cx, cy]], closed: false }; out.push(cur); budget.points(1); }
    else if (op === SUB.lineTo) { cx = flat[i++]!; cy = flat[i++]!; open().pts.push([cx, cy]); budget.points(1); }
    else if (op === SUB.curveTo) {
      const x1 = flat[i++]!, y1 = flat[i++]!, x2 = flat[i++]!, y2 = flat[i++]!, x3 = flat[i++]!, y3 = flat[i++]!;
      const path = open();
      for (let k = 1; k <= 8; k++) { const t = k / 8, u = 1 - t; path.pts.push([u * u * u * cx + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3, u * u * u * cy + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3]); }
      budget.points(8);
      cx = x3; cy = y3;
    } else if (op === SUB.quadTo) {
      const x1 = flat[i++]!, y1 = flat[i++]!, x2 = flat[i++]!, y2 = flat[i++]!;
      const path = open();
      for (let k = 1; k <= 6; k++) { const t = k / 6, u = 1 - t; path.pts.push([u * u * cx + 2 * u * t * x1 + t * t * x2, u * u * cy + 2 * u * t * y1 + t * t * y2]); }
      budget.points(6);
      cx = x2; cy = y2;
    } else if (op === SUB.close) { if (cur !== null) (cur as { closed: boolean }).closed = true; }
    else break;
  }
  return out.filter((s) => s.pts.length >= 1);
}

/** Walks a page's operator list and returns its painted paths in page space (top-left origin, because `viewTransform` is the page viewport's). */
export function walkPaintItems(ops: OperatorListLike, OPS: Readonly<Record<string, number>>, viewTransform: readonly number[], budget: Budget): { items: PaintItem[]; imageOps: number; operators: number } {
  const n = ops.fnArray.length;
  if (n > budget.limits.maxOperators) throw new RecoveryLimitError('too-many-operators');
  const fillOps = new Set([OPS['fill'], OPS['eoFill'], OPS['fillStroke'], OPS['eoFillStroke'], OPS['closeFillStroke'], OPS['closeEOFillStroke']]);
  const strokeOps = new Set([OPS['stroke'], OPS['closeStroke'], OPS['fillStroke'], OPS['eoFillStroke'], OPS['closeFillStroke'], OPS['closeEOFillStroke']]);
  const imageOps = new Set([OPS['paintImageXObject'], OPS['paintInlineImageXObject'], OPS['paintImageMaskXObject'], OPS['paintImageXObjectRepeat'], OPS['paintJpegXObject']]);
  let ctm = Array.from(viewTransform) as unknown as Matrix;
  const stack: Array<{ ctm: Matrix; fill: Rgb; stroke: Rgb; lw: number }> = [];
  let fill: Rgb = [0, 0, 0];
  let stroke: Rgb = [0, 0, 0];
  let lw = 1;
  const items: PaintItem[] = [];
  let images = 0;
  for (let k = 0; k < n; k++) {
    if ((k & 1023) === 0) budget.tick();
    const fn = ops.fnArray[k]!;
    const a = ops.argsArray[k] as unknown[] | undefined;
    if (fn === OPS['save'] || fn === OPS['paintFormXObjectBegin']) {
      stack.push({ ctm, fill, stroke, lw });
      if (fn === OPS['paintFormXObjectBegin'] && Array.isArray(a) && Array.isArray(a[0]) && a[0].length === 6) ctm = mulT(ctm, a[0] as number[]);
    } else if (fn === OPS['restore'] || fn === OPS['paintFormXObjectEnd']) { const s = stack.pop(); if (s) ({ ctm, fill, stroke, lw } = s); }
    else if (fn === OPS['transform']) { if (Array.isArray(a) && a.length === 6 && a.every((v) => typeof v === 'number')) ctm = mulT(ctm, a as number[]); }
    else if (fn === OPS['setFillRGBColor']) fill = hexToRgb(a?.[0]);
    else if (fn === OPS['setStrokeRGBColor']) stroke = hexToRgb(a?.[0]);
    else if (fn === OPS['setLineWidth']) lw = typeof a?.[0] === 'number' ? a[0] : 1;
    else if (imageOps.has(fn)) images++;
    else if (fn === OPS['constructPath'] && Array.isArray(a)) {
      const paint = a[0] as number;
      const isFill = fillOps.has(paint);
      const isStroke = strokeOps.has(paint);
      if (!isFill && !isStroke) continue; // a clip or an end-path paints nothing
      if (items.length >= budget.limits.maxPaintItems) throw new RecoveryLimitError('too-many-paths');
      const sub = subpaths(a[1], budget).map((s) => ({ closed: s.closed, pts: s.pts.map(([x, y]) => apply(ctm, x, y)) }));
      const scale = Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]));
      if (isFill) items.push({ kind: 'fill', subs: sub, color: fill, width: 0, order: k });
      if (isStroke) items.push({ kind: 'stroke', subs: sub, color: stroke, width: lw * scale, order: k });
    }
  }
  return { items, imageOps: images, operators: n };
}

// ---- classification -----------------------------------------------------------------------------------------------------------------------------------------------

const bboxOf = (subs: PaintItem['subs']): [number, number, number, number] => {
  let a = 1e9, b = 1e9, c = -1e9, d = -1e9;
  for (const s of subs) for (const [x, y] of s.pts) { a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); }
  return [a, b, c, d];
};
const luma = ([r, g, b]: Rgb): number => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

/** Pen or not pen (`background`, `template-rule`, `pale`). */
export function classifyPaint(item: PaintItem, page: { w: number; h: number }): PaintClass {
  const [a, b, c, d] = bboxOf(item.subs);
  const w = c - a;
  const h = d - b;
  if (item.kind === 'fill' && w >= 0.85 * page.w && h >= 0.85 * page.h) return 'background';
  if (item.kind === 'fill' && luma(item.color) > 0.97) return 'background'; // white fill: paper or eraser
  if (item.kind === 'stroke') {
    const straight = item.subs.every((s) => {
      if (s.pts.length < 2) return false;
      const [x0, y0] = s.pts[0]!;
      const [x1, y1] = s.pts[s.pts.length - 1]!;
      const len = Math.hypot(x1 - x0, y1 - y0) || 1;
      return s.pts.every(([x, y]) => Math.abs((x - x0) * (y1 - y0) - (y - y0) * (x1 - x0)) / len < 0.3);
    });
    if (straight && Math.max(w, h) >= 0.3 * Math.min(page.w, page.h) && Math.min(w, h) < 1) return 'template-rule';
    if (luma(item.color) > 0.72 && item.width < 1.5) return 'pale';
  }
  if (item.kind === 'fill' && luma(item.color) > 0.8) return 'pale';
  return 'pen';
}

// ---- the raster fallback: nonzero polygon fill, Zhang-Suen thinning, tracing ---------------------------------------------------------------------------------------------

function rasterize(subs: PaintItem['subs'], x0: number, y0: number, s: number, W: number, H: number, budget: Budget): Uint8Array {
  const m = new Uint8Array(W * H);
  const edges: number[][] = [];
  for (const sp of subs) {
    const p = sp.pts;
    for (let i = 0; i < p.length; i++) {
      const A = p[i]!;
      const B = p[(i + 1) % p.length]!;
      if (A[1] !== B[1]) edges.push([(A[0] - x0) * s, (A[1] - y0) * s, (B[0] - x0) * s, (B[1] - y0) * s]);
    }
  }
  for (let y = 0; y < H; y++) {
    if ((y & 63) === 0) budget.tick();
    const yc = y + 0.5;
    const xs: Array<[number, number]> = [];
    for (const [ax, ay, bx, by] of edges as Array<[number, number, number, number]>) { if ((ay <= yc) !== (by <= yc)) xs.push([ax + (yc - ay) / (by - ay) * (bx - ax), by > ay ? 1 : -1]); }
    xs.sort((p, q) => p[0] - q[0]);
    let wind = 0;
    for (let i = 0; i < xs.length - 1; i++) {
      wind += xs[i]![1];
      if (wind !== 0) { const xa = Math.max(0, Math.round(xs[i]![0])), xb = Math.min(W, Math.round(xs[i + 1]![0])); for (let x = xa; x < xb; x++) m[y * W + x] = 1; }
    }
  }
  return m;
}

function thin(m: Uint8Array, W: number, H: number, budget: Budget): void { // Zhang-Suen
  const idx = (x: number, y: number): number => y * W + x;
  let changed = true;
  let guard = 0;
  while (changed && guard++ < 200) {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      budget.tick();
      const del: number[] = [];
      for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
        if (!m[idx(x, y)]) continue;
        const p2 = m[idx(x, y - 1)]!, p3 = m[idx(x + 1, y - 1)]!, p4 = m[idx(x + 1, y)]!, p5 = m[idx(x + 1, y + 1)]!, p6 = m[idx(x, y + 1)]!, p7 = m[idx(x - 1, y + 1)]!, p8 = m[idx(x - 1, y)]!, p9 = m[idx(x - 1, y - 1)]!;
        const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
        if (B < 2 || B > 6) continue;
        const A = Number(!p2 && p3) + Number(!p3 && p4) + Number(!p4 && p5) + Number(!p5 && p6) + Number(!p6 && p7) + Number(!p7 && p8) + Number(!p8 && p9) + Number(!p9 && p2);
        if (A !== 1) continue;
        if (pass === 0 ? (p2 * p4 * p6 === 0 && p4 * p6 * p8 === 0) : (p2 * p4 * p8 === 0 && p2 * p6 * p8 === 0)) del.push(idx(x, y));
      }
      if (del.length > 0) { changed = true; for (const i of del) m[i] = 0; }
    }
  }
}

const N8: ReadonlyArray<readonly [number, number]> = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
/** Pixels within this distance of a junction may be passed twice by a self-crossing stroke. */
const JUNCTION_RADIUS = 3;
const JUNCTION_ALIGN = 0.85;

function traceSkeleton(m: Uint8Array, W: number, H: number, startHint: readonly [number, number], minLen: number, budget: Budget): Array<Array<[number, number]>> {
  const visited = new Uint8Array(W * H);
  const strokes: Array<Array<[number, number]>> = [];
  const jz = new Uint8Array(W * H); // junction zone: a crossing is passed twice by a self-crossing stroke
  const degree = (i: number): number => {
    const x = i % W, y = (i / W) | 0;
    let d = 0;
    for (const [dx, dy] of N8) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < W && yy < H && m[yy * W + xx]) d++; }
    return d;
  };
  const px: number[] = [];
  for (let i = 0; i < m.length; i++) if (m[i]) px.push(i);
  {
    const R = JUNCTION_RADIUS;
    for (const i of px) {
      if (degree(i) < 3) continue;
      const x = i % W, y = (i / W) | 0;
      for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < W && yy < H && m[yy * W + xx]) jz[yy * W + xx] = 1; }
    }
  }
  const passes = new Uint8Array(W * H);
  let remaining = px.length;
  let first = true;
  while (remaining > minLen) {
    budget.tick();
    const cand = px.filter((i) => !visited[i]);
    if (cand.length === 0) break;
    const ends = cand.filter((i) => degree(i) <= 1);
    const pool = ends.length > 0 ? ends : cand;
    const [hx, hy] = first ? startHint : [cand[0]! % W, ((cand[0]! / W) | 0)];
    let s = pool[0]!;
    let best = 1e18;
    for (const i of pool) { const d = ((i % W) - hx) ** 2 + (((i / W) | 0) - hy) ** 2; if (d < best) { best = d; s = i; } }
    first = false;
    const path: number[] = [s];
    visited[s] = 1;
    for (;;) {
      if ((path.length & 255) === 0) budget.tick();
      const cur = path[path.length - 1]!;
      const x = cur % W, y = (cur / W) | 0;
      let hxv = 0, hyv = 0;
      if (path.length > 6) { const b = path[path.length - 6]!; hxv = x - (b % W); hyv = y - ((b / W) | 0); }
      let pick = -1;
      let score = -1e9;
      for (const [dx, dy] of N8) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const j = yy * W + xx;
        if (!m[j]) continue;
        if (visited[j] && !(jz[j] && passes[j]! < 2 && (hxv || hyv) && (dx * hxv + dy * hyv) / Math.hypot(hxv, hyv) / Math.hypot(dx, dy) > JUNCTION_ALIGN)) continue;
        const sc = (hxv || hyv) ? (dx * hxv + dy * hyv) / Math.hypot(hxv, hyv) / Math.hypot(dx, dy) : -(dx !== 0 && dy !== 0 ? 0.1 : 0);
        if (sc > score) { score = sc; pick = j; }
      }
      if (pick < 0) break;
      if (path.length > 4 * (W + H)) break;
      passes[pick]!++;
      if (!jz[pick]) {
        for (const [dx, dy] of N8) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
          const j = yy * W + xx;
          if (m[j] && !visited[j] && j !== pick) { const px2 = pick % W, py2 = (pick / W) | 0; if (Math.abs(xx - px2) <= 1 && Math.abs(yy - py2) <= 1) visited[j] = 1; }
        }
      }
      visited[pick] = 1;
      path.push(pick);
    }
    remaining = 0;
    for (const i of px) if (!visited[i]) remaining++;
    if (path.length >= Math.min(minLen, 3)) strokes.push(path.map((i) => [i % W, (i / W) | 0] as [number, number]));
    if (strokes.length > 50) break;
  }
  return strokes;
}

/** A fragment whose two ends both touch the main path close together is the loop of a self-crossing stroke: the pen drew it as part of ONE stroke, so splice it in at the crossing. */
function mergeLoops(strokes: Array<Array<[number, number]>>, tol: number): Array<Array<[number, number]>> {
  if (strokes.length < 2) return strokes;
  const main = strokes[0]!.slice();
  const rest: Array<Array<[number, number]>> = [];
  const near = (pt: readonly [number, number]): [number, number] => {
    let bi = -1, bd = 1e18;
    main.forEach((q, i) => { const d = Math.hypot(q[0] - pt[0], q[1] - pt[1]); if (d < bd) { bd = d; bi = i; } });
    return [bi, Math.sqrt(bd)];
  };
  for (const f of strokes.slice(1)) {
    const [ks, ds] = near(f[0]!);
    const [ke, de] = near(f[f.length - 1]!);
    if (ds <= tol * 2 && de <= tol * 2 && Math.abs(ks - ke) <= Math.max(6, f.length / 2)) { const at = Math.round((ks + ke) / 2); main.splice(at, 0, ...(ks <= ke ? f : f.slice().reverse())); } else rest.push(f);
  }
  return [main, ...rest];
}

const smooth = (p: Array<readonly [number, number]>, k = 2): Pt[] => p.map((_, i) => {
  if (i === 0 || i === p.length - 1) return p[i]!;
  let sx = 0, sy = 0, c = 0;
  for (let j = Math.max(0, i - k); j <= Math.min(p.length - 1, i + k); j++) { sx += p[j]![0]; sy += p[j]![1]; c++; }
  return [sx / c, sy / c] as const;
});

/** Even spacing `d` along a polyline (the last point is kept when it is not within a third of a step). */
export function resample(p: readonly Pt[], d: number): Pt[] {
  if (p.length < 2) return [...p];
  const out: Pt[] = [p[0]!];
  let acc = 0;
  for (let i = 1; i < p.length; i++) {
    let [ax, ay] = p[i - 1]!;
    const [bx, by] = p[i]!;
    let seg = Math.hypot(bx - ax, by - ay);
    while (acc + seg >= d) {
      const t = (d - acc) / seg;
      ax += (bx - ax) * t; ay += (by - ay) * t;
      out.push([ax, ay]);
      seg = Math.hypot(bx - ax, by - ay);
      acc = 0;
    }
    acc += seg;
  }
  const last = p[p.length - 1]!;
  const tail = out[out.length - 1]!;
  if (Math.hypot(tail[0] - last[0], tail[1] - last[1]) > d * 0.3) out.push(last);
  return out;
}

/**
 * Centreline of an offset-style outline, no raster: if the closed outline is [edge A forward, cap, edge B backward, cap] with the same number of vertices on both edges, vertex k pairs with vertex (S - k) mod n for ONE constant S.
 * S is found by search (the S with the smallest median pair distance); the pairs' midpoints from tip to tip are the pen path, self-crossing loops intact. Returns null when no S gives a consistent narrow ribbon (a different
 * outline structure), and the caller falls back to the raster skeleton.
 */
export function pairCentreline(item: PaintItem, widthEstimate: number, budget?: Budget): Pt[] | null {
  if (item.subs.length !== 1) return null;
  let pv: readonly Pt[] = item.subs[0]!.pts;
  if (pv.length < 12) return null;
  if (Math.hypot(pv[0]![0] - pv[pv.length - 1]![0], pv[0]![1] - pv[pv.length - 1]![1]) < 1e-6) pv = pv.slice(0, -1);
  const n = pv.length;
  // coarse search on 32 sampled vertices, then exact median cost for the best candidates (and their neighbours)
  const med = (S: number, ks: readonly number[]): number => {
    const d: number[] = [];
    for (const k of ks) { const q = pv[(((S - k) % n) + n) % n]!; d.push(Math.hypot(pv[k]![0] - q[0], pv[k]![1] - q[1])); }
    d.sort((x, y) => x - y);
    return d[d.length >> 1]!;
  };
  const sample = Array.from({ length: Math.min(n, 32) }, (_, i) => Math.floor((i * n) / Math.min(n, 32)));
  const all = Array.from({ length: n }, (_, i) => i);
  const coarse: Array<[number, number]> = [];
  for (let S = 0; S < n; S++) { if ((S & 255) === 0) budget?.tick(); coarse.push([med(S, sample), S]); }
  coarse.sort((x, y) => x[0] - y[0]);
  let bestS = -1;
  let bestC = 1e18;
  const tried = new Set<number>();
  for (const [, S0] of coarse.slice(0, 6)) {
    for (let dS = -2; dS <= 2; dS++) {
      const S = (((S0 + dS) % n) + n) % n;
      if (tried.has(S)) continue;
      tried.add(S);
      const c = med(S, all);
      if (c < bestC) { bestC = c; bestS = S; }
    }
  }
  const typical = coarse[coarse.length >> 1]![0];
  if (bestC > Math.max(3, 2.5 * widthEstimate) || typical < 1.5 * bestC) return null;
  const t1 = bestS >> 1;
  const t2 = t1 + (n >> 1);
  const mids: Pt[] = [];
  for (let k = t1; k <= t2; k++) {
    const a = pv[k % n]!;
    const b = pv[(((bestS - k) % n) + n) % n]!;
    mids.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
  }
  const cyc = (i: number): number => { const j = ((i % n) + n) % n; return Math.min(j, n - j); };
  return cyc(t2) < cyc(t1) ? mids.reverse() : mids;
}

export interface OutlineOptions {
  /** `auto` pairs the edges and falls back to the skeleton; `pair` and `skeleton` force one method (specs). */
  method?: 'auto' | 'pair' | 'skeleton';
  /** Resampling step in points. */
  step?: number;
  stats?: { paired: number; skeleton: number };
}

/** Centreline strokes (page points) of one filled outline item. */
export function outlineToStrokes(item: PaintItem, budget: Budget, opts: OutlineOptions = {}): Pt[][] {
  const [a, b, c, d] = bboxOf(item.subs);
  const w = c - a;
  const h = d - b;
  if (w <= 0 && h <= 0) return [];
  // stroke width estimate from area / half perimeter (shoelace area, perimeter of all)
  let A = 0;
  let P = 0;
  for (const sp of item.subs) {
    const p = sp.pts;
    for (let i = 0; i < p.length; i++) { const u = p[i]!, v = p[(i + 1) % p.length]!; A += (u[0] * v[1] - v[0] * u[1]) / 2; P += Math.hypot(v[0] - u[0], v[1] - u[1]); }
  }
  A = Math.abs(A);
  const widthEst = A / Math.max(1e-6, P / 2);
  const step = opts.step ?? 1.0;
  if (opts.method !== 'skeleton') {
    const mids = pairCentreline(item, widthEst, budget);
    if (mids !== null) {
      const out = resample(smooth(mids, 2), step);
      if (out.length >= 2) { if (opts.stats) opts.stats.paired++; return [out]; }
    }
    if (opts.method === 'pair') return [];
  }
  if (opts.stats) opts.stats.skeleton++;
  const s = Math.min(14, Math.max(2, 7 / Math.max(0.3, widthEst)));
  const pad = 3;
  const W = Math.ceil(w * s) + 2 * pad;
  const H = Math.ceil(h * s) + 2 * pad;
  if (W * H > budget.limits.maxSkeletonPixels) throw new RecoveryLimitError('outline-too-large');
  const x0 = a - pad / s;
  const y0 = b - pad / s;
  const m = rasterize(item.subs, x0, y0, s, W, H, budget);
  thin(m, W, H, budget);
  const first = item.subs[0]!.pts[0]!;
  const hint: readonly [number, number] = [(first[0] - x0) * s, (first[1] - y0) * s];
  let strokes = traceSkeleton(m, W, H, hint, Math.round(2.5 * 7), budget);
  strokes = mergeLoops(strokes, 4);
  if (strokes.length === 0) return [[[(a + c) / 2, (b + d) / 2], [(a + c) / 2 + 0.2, (b + d) / 2]]]; // a dot: no skeleton path survived
  const arc = (q: readonly Pt[]): number => q.reduce((t, v, i) => (i ? t + Math.hypot(v[0] - q[i - 1]![0], v[1] - q[i - 1]![1]) : 0), 0);
  const out = strokes.map((p) => resample(smooth(p.map(([x, y]) => [x / s + x0, y / s + y0] as const), 2), step));
  if (item.subs[0]!.pts.length > 8) { // direction: an outline path starts at the pen-down end, so the tip nearer vertex index 0 (cyclically) is the start
    const pv = item.subs[0]!.pts;
    const n = pv.length;
    const idxOf = (pt: Pt): number => { let bi = 0, bd = 1e18; pv.forEach((q, i) => { const dd = (q[0] - pt[0]) ** 2 + (q[1] - pt[1]) ** 2; if (dd < bd) { bd = dd; bi = i; } }); return bi; };
    const cyc = (i: number): number => Math.min(i, n - i);
    const m0 = out[0]!;
    if (cyc(idxOf(m0[m0.length - 1]!)) < cyc(idxOf(m0[0]!))) out[0] = m0.slice().reverse();
  }
  const keep = out.filter((q) => arc(q) >= Math.max(1.5, 2.5 * widthEst)); // spurs left by thinning are not strokes
  return keep.length > 0 ? keep : [out.sort((p, q) => arc(q) - arc(p))[0]!];
}

// ---- one page -----------------------------------------------------------------------------------------------------------------------------------------------------

export interface RecoverPageInput {
  ops: OperatorListLike;
  OPS: Readonly<Record<string, number>>;
  /** The page viewport at scale 1 (rotation applied): width, height in points and its transform. */
  viewport: { width: number; height: number; transform: readonly number[] };
  limits?: RecoveryLimits;
  now?: () => number;
  method?: OutlineOptions['method'];
}

/** Everything for one page: the walk, the classes, the strokes. Throws `RecoveryLimitError` past any ceiling. */
export function recoverPageInk(input: RecoverPageInput): RecoveredPageInk {
  const limits = input.limits ?? RECOVERY_LIMITS;
  const budget = createBudget(limits, input.now);
  const page = { w: input.viewport.width, h: input.viewport.height };
  const { items, imageOps, operators } = walkPaintItems(input.ops, input.OPS, input.viewport.transform, budget);
  const counts: RecoveryCounts = { operators, paintItems: items.length, penPaths: 0, fillPaths: 0, strokePaths: 0, imageOps, skippedBackground: 0, skippedTemplateRule: 0, skippedPale: 0, paired: 0, skeleton: 0 };
  const strokes: Pt[][] = [];
  let points = 0;
  const stats = { paired: 0, skeleton: 0 };
  const push = (stroke: Pt[]): void => {
    if (stroke.length > limits.maxPointsPerStroke) stroke = stroke.slice(0, limits.maxPointsPerStroke);
    points += stroke.length;
    if (strokes.length >= limits.maxStrokes) throw new RecoveryLimitError('too-many-strokes');
    if (points > limits.maxStrokePoints) throw new RecoveryLimitError('too-many-points');
    strokes.push(stroke);
  };
  for (const item of items) {
    budget.tick();
    const cls = classifyPaint(item, page);
    if (cls === 'background') { counts.skippedBackground++; continue; }
    if (cls === 'template-rule') { counts.skippedTemplateRule++; continue; }
    if (cls === 'pale') { counts.skippedPale++; continue; }
    counts.penPaths++;
    if (item.kind === 'stroke') {
      counts.strokePaths++;
      for (const sp of item.subs) {
        if (sp.pts.length >= 2) push(resample(sp.pts, 1.0));
        else if (sp.pts.length === 1) push([sp.pts[0]!, [sp.pts[0]![0] + 0.2, sp.pts[0]![1]]]);
      }
    } else {
      counts.fillPaths++;
      if (stats.skeleton >= limits.maxSkeletonOutlines) throw new RecoveryLimitError('too-many-paths');
      for (const stroke of outlineToStrokes(item, budget, { ...(input.method === undefined ? {} : { method: input.method }), stats })) push(stroke);
    }
  }
  counts.paired = stats.paired;
  counts.skeleton = stats.skeleton;
  return { width: page.w, height: page.h, strokes, counts };
}
