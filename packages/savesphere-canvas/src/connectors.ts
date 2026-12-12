/**
 * Resolving the end points of a connector (PD-233). An end bound to a live element follows it: it attaches at a side
 * (`t`, `r`, `b`, `l`), at the centre (`c`), or, with no side, where the line to the other end crosses the target's outline.
 * An end that is unbound, or whose target no longer exists (or is not a box), is at its free point.
 */
import { applyToPoint, boxCorners, boundsOfPoints, rayExit } from './geometry.js';
import { decodeInkElement } from './ink-element.js';
import { hitGeometry } from '@dude-devtools/savesphere-ink';
import type { AnchorSide, Binding, CanvasElement, Matrix, Vec } from './types.js';

export type ElementLookup = (id: string) => CanvasElement | undefined;

export interface ResolvedConnector {
  a: Vec;
  b: Vec;
  /** True when the end follows a live target; false when it is at its free point. */
  aBound: boolean;
  bBound: boolean;
}

/** The box a connector can attach to: a local `w` by `h` rectangle placed by `m`. */
export interface TargetBox {
  m: Matrix;
  w: number;
  h: number;
}

/** The attachable box of an element, or `undefined` (connectors cannot be targets; an ink target is its bounding box). */
export function targetBox(el: CanvasElement): TargetBox | undefined {
  if (el.kind === 'connector') return undefined;
  if (el.kind === 'ink') {
    const s = decodeInkElement(el);
    if (!s || s.points.length === 0) return undefined;
    const b = hitGeometry(s).bounds;
    return { m: [1, 0, 0, 1, b.x0, b.y0], w: b.x1 - b.x0, h: b.y1 - b.y0 };
  }
  if (typeof el.w !== 'number' || typeof el.h !== 'number' || !Number.isFinite(el.w) || !Number.isFinite(el.h)) return undefined;
  return { m: el.transform ?? [1, 0, 0, 1, 0, 0], w: el.w, h: el.h };
}

const SIDE_POINT: Record<AnchorSide, (w: number, h: number) => Vec> = {
  c: (w, h) => [w / 2, h / 2],
  t: (w) => [w / 2, 0],
  r: (w, h) => [w, h / 2],
  b: (w, h) => [w / 2, h],
  l: (_w, h) => [0, h / 2],
};

/** A side of the box in world space. */
export const anchorPoint = (box: TargetBox, side: AnchorSide): Vec => {
  const [x, y] = SIDE_POINT[side](box.w, box.h);
  return applyToPoint(box.m, x, y);
};

interface End {
  free: Vec;
  box?: TargetBox;
  side?: AnchorSide;
}

function endOf(binding: Binding | null | undefined, free: Vec | undefined, lookup: ElementLookup, self: string): End {
  const f: Vec = free ?? [0, 0];
  if (!binding || binding.id === self) return { free: f };
  const target = lookup(binding.id);
  const box = target ? targetBox(target) : undefined;
  return box ? { free: f, box, side: binding.a } : { free: f };
}

const reference = (e: End): Vec => (e.box ? anchorPoint(e.box, 'c') : e.free);

function pointOf(e: End, other: Vec): Vec {
  if (!e.box) return e.free;
  if (e.side) return anchorPoint(e.box, e.side);
  const centre = anchorPoint(e.box, 'c');
  return rayExit(centre, other, boxCorners(e.box.m, e.box.w, e.box.h)) ?? centre;
}

/** The world-space end points of a connector. `lookup` finds the bound targets. */
export function resolveConnector(c: CanvasElement, lookup: ElementLookup): ResolvedConnector {
  const a = endOf(c.bindA, c.pointA, lookup, c.id);
  const b = endOf(c.bindB, c.pointB, lookup, c.id);
  return { a: pointOf(a, reference(b)), b: pointOf(b, reference(a)), aBound: !!a.box, bBound: !!b.box };
}

/** The bounds of the end points, as the culling and hit-test code uses them for a connector. */
export const connectorBounds = (r: ResolvedConnector) => boundsOfPoints([r.a, r.b]);
