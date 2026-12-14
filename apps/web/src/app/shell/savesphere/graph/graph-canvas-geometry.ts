import { LOD, edgeStride, labelBudget } from '@dude-devtools/savesphere';

/**
 * The pure parts of the graph canvas (32-SS5, Milestone 1020; PD-251): the camera, node hit-testing, the level-of-detail choice and the pinch arithmetic. No DOM and no canvas, so a spec can assert every one of
 * them; `GraphCanvas` only draws with the answers. A view maps a world point (x, y) to the screen as `x * k + tx`, `y * k + ty`.
 */
export interface View { readonly k: number; readonly tx: number; readonly ty: number }
export interface Extent { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number }
export interface Point { readonly x: number; readonly y: number }

export const ZOOM_MIN = 0.02;
export const ZOOM_MAX = 12;
/** The farthest `fit` zooms in (a graph of one or two nodes is not blown up to the whole canvas). */
export const FIT_ZOOM_MAX = 2.5;

export function extentOf(positions: ArrayLike<number>, n: number): Extent | null {
  if (n === 0) return null;
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = positions[2 * i] as number;
    const y = positions[2 * i + 1] as number;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return Number.isFinite(x0) && Number.isFinite(y0) && Number.isFinite(x1) && Number.isFinite(y1) ? { x0, y0, x1, y1 } : null;
}

/** The view that shows the whole extent centered with a margin (`pad` is the share of the canvas used). */
export function fitView(extent: Extent | null, width: number, height: number, pad = 0.9): View {
  if (extent === null || !(width > 0) || !(height > 0)) return { k: 1, tx: width / 2, ty: height / 2 };
  const w = Math.max(extent.x1 - extent.x0, 1);
  const h = Math.max(extent.y1 - extent.y0, 1);
  const k = Math.min(FIT_ZOOM_MAX, Math.max(ZOOM_MIN, Math.min(width / w, height / h) * pad));
  return { k, tx: width / 2 - ((extent.x0 + extent.x1) / 2) * k, ty: height / 2 - ((extent.y0 + extent.y1) / 2) * k };
}

/** Zooms by `factor` keeping the world point under screen point (sx, sy) fixed. */
export function zoomAt(view: View, sx: number, sy: number, factor: number, min = ZOOM_MIN, max = ZOOM_MAX): View {
  const k = Math.min(max, Math.max(min, view.k * factor));
  const f = k / view.k;
  return { k, tx: sx - (sx - view.tx) * f, ty: sy - (sy - view.ty) * f };
}

export const panView = (view: View, dx: number, dy: number): View => ({ k: view.k, tx: view.tx + dx, ty: view.ty + dy });
export const toWorld = (view: View, sx: number, sy: number): Point => ({ x: (sx - view.tx) / view.k, y: (sy - view.ty) / view.k });
export const toScreen = (view: View, x: number, y: number): Point => ({ x: x * view.k + view.tx, y: y * view.k + view.ty });

/** The view panned (not zoomed) so that world point (x, y) is at least `margin` px inside a canvas of this size; unchanged when it already is. */
export function revealPoint(view: View, x: number, y: number, width: number, height: number, margin = 48): View {
  const s = toScreen(view, x, y);
  let dx = 0;
  let dy = 0;
  if (s.x < margin) dx = margin - s.x;
  else if (s.x > width - margin) dx = width - margin - s.x;
  if (s.y < margin) dy = margin - s.y;
  else if (s.y > height - margin) dy = height - margin - s.y;
  return dx === 0 && dy === 0 ? view : panView(view, dx, dy);
}

/** The drawn radius of a node in world units: grows with its links, and with its members for a cluster node. */
export const nodeRadius = (degree: number, memberCount = 1): number => 2 + Math.sqrt(Math.max(0, degree)) * 0.9 + Math.sqrt(Math.max(0, memberCount - 1)) * 2.5;

/**
 * The node under a screen point: the nearest one whose drawn disc, grown by `slop` px, contains it (a small node is still 2 px wide on screen, so it is always hittable). A linear scan over the typed arrays:
 * 5,000 nodes are microseconds, so no index is kept in step with the moving layout. Returns -1 for none.
 */
export function hitTestNode(positions: ArrayLike<number>, radii: ArrayLike<number>, n: number, view: View, sx: number, sy: number, slop = 6): number {
  let best = -1;
  let bestDistance = Infinity;
  for (let i = 0; i < n; i++) {
    const dx = (positions[2 * i] as number) * view.k + view.tx - sx;
    const dy = (positions[2 * i + 1] as number) * view.k + view.ty - sy;
    const d = dx * dx + dy * dy;
    const r = Math.max(2, (radii[i] as number) * view.k) + slop;
    if (d < r * r && d < bestDistance) {
      bestDistance = d;
      best = i;
    }
  }
  return best;
}

export interface LodInput {
  /** The on-screen length of the edges drawn in the previous frame at full detail (or the estimate for the first frame), in px. */
  edgePxEstimate: number;
  gesturing: boolean;
  zoom: number;
  nodeCount: number;
}

export interface LodPlan {
  /** Draw every n-th edge: 1 at rest, else the stride that brings the drawn length under the budget. */
  stride: number;
  /** How many labels to draw (0 while a gesture runs or below the label zoom). */
  labels: number;
}

/** A graph this small is labelled at any zoom at rest: the labels are the point of a local graph or a handful of cluster nodes. */
export const effectiveLabelZoom = (nodeCount: number, zoom: number): number => (nodeCount <= LOD.labelCap ? Math.max(zoom, LOD.labelZoom) : zoom);

export function lodPlan(input: LodInput): LodPlan {
  return {
    stride: edgeStride({ totalEdgeLengthPx: input.edgePxEstimate, gesturing: input.gesturing }),
    labels: labelBudget({ zoom: effectiveLabelZoom(input.nodeCount, input.zoom), gesturing: input.gesturing }),
  };
}

/** The full-detail edge length the next frame should assume: what this frame drew, scaled back up by the stride it sampled with. */
export const nextEdgePxEstimate = (drawnPx: number, stride: number): number => drawnPx * stride;

export interface PinchStep {
  /** The zoom factor between the two finger spans. */
  factor: number;
  /** The midpoint of the new fingers (the zoom center). */
  cx: number;
  cy: number;
  /** How far the midpoint moved (the pan that goes with the pinch). */
  dx: number;
  dy: number;
}

/** The change between two positions of a two-finger gesture. A zero span gives a factor of 1. */
export function pinchStep(before: readonly [Point, Point], after: readonly [Point, Point]): PinchStep {
  const span = (pair: readonly [Point, Point]): number => Math.hypot(pair[0].x - pair[1].x, pair[0].y - pair[1].y);
  const a = span(before);
  const b = span(after);
  const mid = (pair: readonly [Point, Point]): Point => ({ x: (pair[0].x + pair[1].x) / 2, y: (pair[0].y + pair[1].y) / 2 });
  const m0 = mid(before);
  const m1 = mid(after);
  return { factor: a > 0 && b > 0 ? b / a : 1, cx: m1.x, cy: m1.y, dx: m1.x - m0.x, dy: m1.y - m0.y };
}

/** A wheel delta (pixels, lines or pages) as a zoom factor: a notch is about 10 %, a trackpad pinch (ctrlKey) is finer. */
export function wheelFactor(deltaY: number, deltaMode: number, ctrlKey: boolean): number {
  const pixels = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  const clamped = Math.max(-240, Math.min(240, pixels));
  return Math.exp(-clamped * (ctrlKey ? 0.01 : 0.0015));
}
