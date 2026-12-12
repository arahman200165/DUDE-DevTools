/**
 * Snapping and alignment guides (PD-233, Milestone 991 part B). `computeSnap` is pure: it takes the bounds that are moving, the bounds of the other elements and a zoom, and answers the
 * nudge that lines the moving box up with them (edges and centres, on both axes) plus the guide lines to draw. The threshold is in screen pixels, so snapping feels the same at every zoom.
 * An optional grid snaps an axis that no element snapped.
 */
import type { Bounds, Vec } from '../types.js';

export type SnapEdge = 'min' | 'mid' | 'max';

/** A guide line to draw, in world units: a vertical line at `at` from `from` to `to` (axis `x`), or a horizontal one (axis `y`). */
export interface SnapGuide {
  axis: 'x' | 'y';
  at: number;
  from: number;
  to: number;
}

export interface SnapOptions {
  /** Screen pixels per world unit. */
  zoom: number;
  /** Snap within this many screen pixels (default 6). */
  thresholdPx?: number;
  /** Which of the moving box's vertical lines may snap (default all three). A resize passes just the edge it drags. */
  xEdges?: readonly SnapEdge[];
  yEdges?: readonly SnapEdge[];
  /** A grid in world units: an axis with no element snap snaps its leading edge to the grid. 0 or absent: no grid. */
  grid?: number;
  /** The most target boxes examined (default 400), nearest first: a dense canvas stays cheap. */
  maxTargets?: number;
}

export interface SnapResult {
  /** Add this to the moving box's position. */
  dx: number;
  dy: number;
  guides: SnapGuide[];
  /** Which kind of snap each axis took. */
  x: 'none' | 'element' | 'grid';
  y: 'none' | 'element' | 'grid';
}

const lines = (b: Bounds, axis: 'x' | 'y', edges: readonly SnapEdge[]): { edge: SnapEdge; at: number }[] => {
  const lo = axis === 'x' ? b.x0 : b.y0;
  const hi = axis === 'x' ? b.x1 : b.y1;
  const at: Record<SnapEdge, number> = { min: lo, mid: (lo + hi) / 2, max: hi };
  return edges.map((edge) => ({ edge, at: at[edge] }));
};

const ALL: readonly SnapEdge[] = ['min', 'mid', 'max'];
const EPS = 1e-6;

interface AxisPick {
  delta: number;
  /** Every target line at the snapped position: the guides join the moving box to all of them. */
  at: number;
  targets: Bounds[];
}

function pickAxis(moving: Bounds, targets: readonly Bounds[], axis: 'x' | 'y', edges: readonly SnapEdge[], threshold: number): AxisPick | undefined {
  const mine = lines(moving, axis, edges);
  let best: { delta: number } | undefined;
  for (const t of targets) {
    for (const theirs of lines(t, axis, ALL)) {
      for (const m of mine) {
        const delta = theirs.at - m.at;
        if (Math.abs(delta) <= threshold && (!best || Math.abs(delta) < Math.abs(best.delta) - EPS)) best = { delta };
      }
    }
  }
  if (!best) return undefined;
  // gather every target line that the shifted box now touches, for the guides
  const hit: Bounds[] = [];
  let at = 0;
  let found = false;
  for (const t of targets) {
    for (const theirs of lines(t, axis, ALL)) {
      for (const m of mine) {
        if (Math.abs(theirs.at - (m.at + best.delta)) <= EPS) {
          hit.push(t);
          if (!found) {
            at = theirs.at;
            found = true;
          }
        }
      }
    }
  }
  return { delta: best.delta, at, targets: hit };
}

/** A move snaps its leading (min) edge to the grid; a resize snaps the edge it drags. */
const gridEdges = (edges: readonly SnapEdge[]): readonly SnapEdge[] => (edges.includes('min') ? ['min'] : edges);

function gridDelta(moving: Bounds, axis: 'x' | 'y', edges: readonly SnapEdge[], grid: number, threshold: number): number | undefined {
  let best: number | undefined;
  for (const m of lines(moving, axis, edges)) {
    const snapped = Math.round(m.at / grid) * grid;
    const delta = snapped - m.at;
    if (Math.abs(delta) <= threshold && (best === undefined || Math.abs(delta) < Math.abs(best))) best = delta;
  }
  return best;
}

/**
 * Snap a moving box to other boxes and to a grid. Elements win over the grid; on each axis the nearest line within the threshold wins. The guides run from the moving box (after the nudge)
 * to every target box that lines up with it.
 */
export function computeSnap(moving: Bounds, targets: readonly Bounds[], opt: SnapOptions): SnapResult {
  const zoom = opt.zoom > 0 && Number.isFinite(opt.zoom) ? opt.zoom : 1;
  const threshold = (opt.thresholdPx ?? 6) / zoom;
  const xEdges = opt.xEdges ?? ALL;
  const yEdges = opt.yEdges ?? ALL;
  let near = targets;
  const cap = opt.maxTargets ?? 400;
  if (targets.length > cap) {
    const cx = (moving.x0 + moving.x1) / 2;
    const cy = (moving.y0 + moving.y1) / 2;
    const d = (b: Bounds): number => Math.hypot((b.x0 + b.x1) / 2 - cx, (b.y0 + b.y1) / 2 - cy);
    near = targets
      .map((b, i) => ({ b, i, d: d(b) }))
      .sort((a, b) => a.d - b.d || a.i - b.i)
      .slice(0, cap)
      .map((x) => x.b);
  }
  const px = xEdges.length > 0 ? pickAxis(moving, near, 'x', xEdges, threshold) : undefined;
  const py = yEdges.length > 0 ? pickAxis(moving, near, 'y', yEdges, threshold) : undefined;
  let dx = px?.delta ?? 0;
  let dy = py?.delta ?? 0;
  let xKind: SnapResult['x'] = px ? 'element' : 'none';
  let yKind: SnapResult['y'] = py ? 'element' : 'none';
  const grid = opt.grid && opt.grid > 0 ? opt.grid : 0;
  if (grid > 0) {
    if (!px && xEdges.length > 0) {
      const g = gridDelta(moving, 'x', gridEdges(xEdges), grid, threshold);
      if (g !== undefined) {
        dx = g;
        xKind = 'grid';
      }
    }
    if (!py && yEdges.length > 0) {
      const g = gridDelta(moving, 'y', gridEdges(yEdges), grid, threshold);
      if (g !== undefined) {
        dy = g;
        yKind = 'grid';
      }
    }
  }
  const shifted: Bounds = { x0: moving.x0 + dx, y0: moving.y0 + dy, x1: moving.x1 + dx, y1: moving.y1 + dy };
  const guides: SnapGuide[] = [];
  if (px) {
    const boxes = [shifted, ...px.targets];
    guides.push({ axis: 'x', at: px.at, from: Math.min(...boxes.map((b) => b.y0)), to: Math.max(...boxes.map((b) => b.y1)) });
  }
  if (py) {
    const boxes = [shifted, ...py.targets];
    guides.push({ axis: 'y', at: py.at, from: Math.min(...boxes.map((b) => b.x0)), to: Math.max(...boxes.map((b) => b.x1)) });
  }
  return { dx, dy, guides, x: xKind, y: yKind };
}

/** The edges of a resize that a handle drags, for `SnapOptions`: dragging the east handle moves the box's right edge. */
export function snapEdgesForHandle(direction: Vec): { xEdges: SnapEdge[]; yEdges: SnapEdge[] } {
  return {
    xEdges: direction[0] > 0 ? ['max'] : direction[0] < 0 ? ['min'] : [],
    yEdges: direction[1] > 0 ? ['max'] : direction[1] < 0 ? ['min'] : [],
  };
}

/** Shift a pointer-driven delta so it moves along one axis only (Shift while dragging): the larger component wins. */
export function constrainToAxis(dx: number, dy: number): Vec {
  return Math.abs(dx) >= Math.abs(dy) ? [dx, 0] : [0, dy];
}
