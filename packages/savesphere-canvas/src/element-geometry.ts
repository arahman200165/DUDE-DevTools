/** Bounds and exact hit tests of elements in world space. Rotation lives in the element's transform, so both account for it. */
import { distToSegment, hitGeometry, pointInPolygon as inkPointInPolygon } from '@dude-devtools/savesphere-ink';
import { connectorBounds, resolveConnector, type ElementLookup } from './connectors.js';
import { applyToPoint, boundsCenter, boundsOfPoints, boxBounds, IDENTITY, invert, isFiniteBounds, multiply, padBounds, pointInBounds, translation, unionBounds } from './geometry.js';
import { decodeInkElement } from './ink-element.js';
import type { Bounds, CanvasElement, CanvasShape, Vec } from './types.js';

/** Extra room around a connector's end points for an arrow head. */
export const CONNECTOR_PAD = 8;

/** The height of a frame's title strip above its box. It is part of the frame's bounds and also hits the frame. */
export const FRAME_TITLE_HEIGHT = 24;

const strokeWidth = (el: CanvasElement, fallback: number): number => (typeof el.style?.sw === 'number' && el.style.sw >= 0 ? el.style.sw : fallback);

/** The shape a `shape` element draws (`rectangle` when unknown). */
export function shapeOf(el: CanvasElement): CanvasShape {
  const s = (el.data as Record<string, unknown> | undefined)?.shape;
  return s === 'ellipse' || s === 'diamond' || s === 'triangle' || s === 'line' ? s : 'rectangle';
}

/** The outline of a shape in its local `w` by `h` box: a closed polygon, or two points for a line. The ellipse is a 48-gon. */
export function shapeOutline(shape: CanvasShape, w: number, h: number): Vec[] {
  switch (shape) {
    case 'line':
      return [
        [0, 0],
        [w, h],
      ];
    case 'diamond':
      return [
        [w / 2, 0],
        [w, h / 2],
        [w / 2, h],
        [0, h / 2],
      ];
    case 'triangle':
      return [
        [w / 2, 0],
        [w, h],
        [0, h],
      ];
    case 'ellipse': {
      const out: Vec[] = [];
      for (let i = 0; i < 48; i++) out.push([w / 2 + (w / 2) * Math.cos((i / 48) * Math.PI * 2), h / 2 + (h / 2) * Math.sin((i / 48) * Math.PI * 2)]);
      return out;
    }
    default:
      return [
        [0, 0],
        [w, 0],
        [w, h],
        [0, h],
      ];
  }
}

/**
 * The world bounds of an element: the rotated box for boxes (text, shape, image, card, frame), the stroke's points widened
 * by half the brush for ink, and the resolved end points for a connector. `undefined` when there is nothing to bound
 * (a damaged ink blob, a missing size).
 */
export function elementBounds(el: CanvasElement, lookup: ElementLookup): Bounds | undefined {
  let b: Bounds | undefined;
  if (el.kind === 'ink') {
    const s = decodeInkElement(el);
    if (!s || s.points.length === 0) return undefined;
    b = hitGeometry(s).bounds;
  } else if (el.kind === 'connector') {
    b = padBounds(connectorBounds(resolveConnector(el, lookup)), CONNECTOR_PAD + strokeWidth(el, 2) / 2);
  } else if (typeof el.w === 'number' && typeof el.h === 'number') {
    b = el.kind === 'frame' ? boxBounds(multiply(translation(0, -FRAME_TITLE_HEIGHT), el.transform ?? IDENTITY), el.w, el.h + FRAME_TITLE_HEIGHT) : boxBounds(el.transform, el.w, el.h);
    if (el.kind === 'shape' || el.kind === 'frame') b = padBounds(b, strokeWidth(el, el.kind === 'frame' ? 1 : 2) / 2);
  } else if (el.transform) {
    b = boundsOfPoints([[el.transform[4], el.transform[5]]]);
  }
  return b && isFiniteBounds(b) ? b : undefined;
}

export const elementCenter = (el: CanvasElement, lookup: ElementLookup): Vec | undefined => {
  const b = elementBounds(el, lookup);
  return b ? boundsCenter(b) : undefined;
};

/** The union of the bounds of several elements (a selection). */
export function selectionBounds(els: readonly CanvasElement[], lookup: ElementLookup): Bounds | undefined {
  const list: Bounds[] = [];
  for (const el of els) {
    const b = elementBounds(el, lookup);
    if (b) list.push(b);
  }
  return unionBounds(list);
}

export interface HitOptions {
  /** World units around the point that still count as a hit (a finger or a pen is not a pixel). */
  tolerance?: number;
  /** A click inside an empty frame hits the frame. Off by default: only its border and title strip hit. */
  frameInterior?: boolean;
}

/** Exact test of one element against a world point. */
export function hitElement(el: CanvasElement, x: number, y: number, lookup: ElementLookup, opt: HitOptions = {}): boolean {
  const tol = opt.tolerance ?? 0;
  const bounds = elementBounds(el, lookup);
  if (!bounds || !pointInBounds(padBounds(bounds, tol), x, y)) return false;
  if (el.kind === 'ink') {
    const s = decodeInkElement(el);
    if (!s) return false;
    const g = hitGeometry(s);
    const reach = g.halfWidth + tol;
    if (g.points.length === 1) return Math.hypot(x - g.points[0]![0], y - g.points[0]![1]) <= reach;
    for (let i = 1; i < g.points.length; i++) {
      const p = g.points[i - 1]!;
      const q = g.points[i]!;
      if (distToSegment(x, y, p[0], p[1], q[0], q[1]) <= reach) return true;
    }
    return false;
  }
  if (el.kind === 'connector') {
    const r = resolveConnector(el, lookup);
    return distToSegment(x, y, r.a[0], r.a[1], r.b[0], r.b[1]) <= strokeWidth(el, 2) / 2 + tol;
  }
  if (typeof el.w !== 'number' || typeof el.h !== 'number') return false;
  const inv = invert(el.transform ?? [1, 0, 0, 1, 0, 0]);
  if (!inv) return false;
  const [lx, ly] = applyToPoint(inv, x, y);
  const scale = Math.hypot(inv[0], inv[1]) || 1;
  const localTol = tol * scale;
  if (el.kind === 'frame') {
    const sw = strokeWidth(el, 1) * scale;
    const inTitle = lx >= -localTol && lx <= el.w + localTol && ly >= -FRAME_TITLE_HEIGHT * scale - localTol && ly <= localTol;
    const inside = lx >= 0 && lx <= el.w && ly >= 0 && ly <= el.h;
    if (opt.frameInterior) return inside || inTitle || pointInBoxBorder(lx, ly, el.w, el.h, localTol);
    return inTitle || pointInBoxBorder(lx, ly, el.w, el.h, Math.max(localTol, sw / 2));
  }
  if (el.kind === 'shape') {
    const shape = shapeOf(el);
    const outline = shapeOutline(shape, el.w, el.h);
    const filled = typeof el.style?.fill === 'string' && el.style.fill !== '' && el.style.fill !== 'none';
    const band = strokeWidth(el, 2) / 2 * scale + localTol;
    if (shape === 'line') return distToSegment(lx, ly, outline[0]![0], outline[0]![1], outline[1]![0], outline[1]![1]) <= band;
    if (filled && inkPointInPolygon(lx, ly, outline)) return true;
    for (let i = 0; i < outline.length; i++) {
      const p = outline[i]!;
      const q = outline[(i + 1) % outline.length]!;
      if (distToSegment(lx, ly, p[0], p[1], q[0], q[1]) <= band) return true;
    }
    return false;
  }
  // text, image and card hit over their whole box
  return lx >= -localTol && lx <= el.w + localTol && ly >= -localTol && ly <= el.h + localTol;
}

function pointInBoxBorder(lx: number, ly: number, w: number, h: number, band: number): boolean {
  const outer = lx >= -band && lx <= w + band && ly >= -band && ly <= h + band;
  const inner = lx > band && lx < w - band && ly > band && ly < h - band;
  return outer && !inner;
}
