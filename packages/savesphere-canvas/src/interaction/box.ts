/**
 * The selection box, its handles and the transform maths of a drag (PD-233, Milestone 991 part B). Pure maths on numbers and elements: no DOM, no store writes.
 *
 * The selection box is oriented when one box element is selected (a text, shape, image, card or frame keeps its own rotation, so the handles turn with it) and axis aligned for anything else
 * (ink, a connector, several elements). A resize or a rotation is a world-space matrix applied after each element's own transform (the same convention as `CanvasStore.transform` and the
 * transient drag layer), so the preview and the commit use one matrix.
 */
import type { ElementLookup } from '../connectors.js';
import { elementBounds, selectionBounds } from '../element-geometry.js';
import { applyToPoint, compose, decompose, IDENTITY, multiply, rotateAbout, scaleAbout, translation } from '../geometry.js';
import type { Bounds, CanvasElement, Matrix, Vec } from '../types.js';

/** A rectangle in world units that may be turned: its centre, size and rotation in radians. */
export interface OrientedBox {
  cx: number;
  cy: number;
  w: number;
  h: number;
  angle: number;
}

export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export type HandleId = ResizeHandle | 'rotate';

export const RESIZE_HANDLES: readonly ResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

/** Which side of the box each handle drags, as (x, y) in {-1, 0, 1}. */
const DIRECTION: Readonly<Record<ResizeHandle, Vec>> = {
  nw: [-1, -1],
  n: [0, -1],
  ne: [1, -1],
  e: [1, 0],
  se: [1, 1],
  s: [0, 1],
  sw: [-1, 1],
  w: [-1, 0],
};

export const handleDirection = (h: ResizeHandle): Vec => DIRECTION[h];

const BOX_KINDS: ReadonlySet<string> = new Set(['text', 'shape', 'image', 'card', 'frame']);

export const isBoxElement = (el: Pick<CanvasElement, 'kind'>): boolean => BOX_KINDS.has(el.kind);

export interface SelectionFrame {
  box: OrientedBox;
  /** Resize handles are offered. A connector alone has none (its ends follow the elements it is bound to). */
  resizable: boolean;
  rotatable: boolean;
  /** Exactly one box element: a resize writes its `w` and `h`, not a scale. */
  single: boolean;
}

export const boxOfBounds = (b: Bounds): OrientedBox => ({ cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2, w: b.x1 - b.x0, h: b.y1 - b.y0, angle: 0 });

/** The box of one box element, from its own matrix: rotation kept, scale folded into the size. */
export function boxOfElement(el: CanvasElement): OrientedBox | undefined {
  if (!isBoxElement(el) || typeof el.w !== 'number' || typeof el.h !== 'number') return undefined;
  const m = el.transform ?? IDENTITY;
  const parts = decompose(m);
  const [cx, cy] = applyToPoint(m, el.w / 2, el.h / 2);
  return { cx, cy, w: el.w * parts.scaleX, h: el.h * Math.abs(parts.scaleY), angle: parts.rotation };
}

/** The frame (box and which handles apply) of a selection, or `undefined` for an empty one. */
export function selectionFrame(els: readonly CanvasElement[], lookup: ElementLookup): SelectionFrame | undefined {
  if (els.length === 0) return undefined;
  if (els.length === 1) {
    const el = els[0]!;
    const own = boxOfElement(el);
    if (own) return { box: own, resizable: true, rotatable: true, single: true };
    const b = elementBounds(el, lookup);
    if (!b) return undefined;
    if (el.kind === 'connector') return { box: boxOfBounds(b), resizable: false, rotatable: false, single: false };
    return { box: boxOfBounds(b), resizable: true, rotatable: true, single: false };
  }
  const b = selectionBounds(els, lookup);
  if (!b) return undefined;
  const movable = els.some((e) => e.kind !== 'connector');
  return { box: boxOfBounds(b), resizable: movable, rotatable: movable, single: false };
}

const turn = (x: number, y: number, angle: number): Vec => {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [x * c - y * s, x * s + y * c];
};

/** The four corners of an oriented box: top-left, top-right, bottom-right, bottom-left (before rotation: the box's own frame). */
export function boxCornerPoints(box: OrientedBox): [Vec, Vec, Vec, Vec] {
  const hw = box.w / 2;
  const hh = box.h / 2;
  return ([[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]] as Vec[]).map(([x, y]) => {
    const [rx, ry] = turn(x, y, box.angle);
    return [box.cx + rx, box.cy + ry] as Vec;
  }) as [Vec, Vec, Vec, Vec];
}

/** The world position of a point of the box given in box-local units from its centre. */
export function boxPoint(box: OrientedBox, lx: number, ly: number): Vec {
  const [rx, ry] = turn(lx, ly, box.angle);
  return [box.cx + rx, box.cy + ry];
}

/** A world point in the box's own frame (origin at its centre, axes along the box). */
export function toBoxLocal(box: OrientedBox, p: Vec): Vec {
  return turn(p[0] - box.cx, p[1] - box.cy, -box.angle);
}

// ---------------------------------------------------------------------------------------------------- handles

export type PointerKind = 'mouse' | 'pen' | 'touch';

/** Handle sizes in screen pixels, by pointer: a finger needs a much bigger target than a mouse. */
export const HANDLE_PX: Readonly<Record<PointerKind, { draw: number; hit: number; rotateOffset: number }>> = {
  mouse: { draw: 8, hit: 9, rotateOffset: 24 },
  pen: { draw: 10, hit: 14, rotateOffset: 28 },
  touch: { draw: 14, hit: 24, rotateOffset: 40 },
};

export interface HandleSpot {
  id: HandleId;
  /** World position of the handle's centre. */
  at: Vec;
}

/** An edge handle is hidden when the box is too short on screen to carry three handles on that side without overlap. */
const EDGE_MIN_PX = 2.5;

/**
 * The handles of a selection frame at `zoom` for a pointer kind: eight resize handles (the four edge handles only when the box is long enough on screen) and the rotation handle above the
 * top edge. Positions are in world units; the offset of the rotation handle is a fixed number of screen pixels.
 */
export function handleSpots(frame: SelectionFrame, zoom: number, kind: PointerKind = 'mouse'): HandleSpot[] {
  const out: HandleSpot[] = [];
  const px = HANDLE_PX[kind];
  const { box } = frame;
  if (frame.resizable) {
    const edgeRoom = px.draw * EDGE_MIN_PX;
    for (const id of RESIZE_HANDLES) {
      const [dx, dy] = DIRECTION[id];
      if (dx === 0 && box.w * zoom < edgeRoom) continue;
      if (dy === 0 && box.h * zoom < edgeRoom) continue;
      out.push({ id, at: boxPoint(box, (dx * box.w) / 2, (dy * box.h) / 2) });
    }
  }
  if (frame.rotatable) out.push({ id: 'rotate', at: boxPoint(box, 0, -box.h / 2 - px.rotateOffset / zoom) });
  return out;
}

/**
 * The handle under a world point, or `undefined`. The hit radius is in screen pixels (so it is the same on a phone and a desktop at any zoom); the rotation handle and the corners win over
 * the edges when they overlap.
 */
export function hitHandle(frame: SelectionFrame, world: Vec, zoom: number, kind: PointerKind = 'mouse'): HandleId | undefined {
  const r = HANDLE_PX[kind].hit / zoom;
  const order: HandleId[] = ['rotate', 'nw', 'ne', 'se', 'sw', 'n', 'e', 's', 'w'];
  const spots = handleSpots(frame, zoom, kind);
  let best: { id: HandleId; d: number } | undefined;
  for (const id of order) {
    const spot = spots.find((s) => s.id === id);
    if (!spot) continue;
    const d = Math.hypot(world[0] - spot.at[0], world[1] - spot.at[1]);
    if (d <= r && (!best || d < best.d - 1e-9)) best = { id, d };
  }
  return best?.id;
}

// ---------------------------------------------------------------------------------------------------- resize

export interface ResizeOptions {
  /** Keep the aspect ratio (Shift). */
  keepAspect?: boolean;
  /** Resize about the centre (Alt). */
  fromCenter?: boolean;
  /** The smallest width or height, in world units (default 4). */
  minSize?: number;
}

export interface ResizeResult {
  /** The new box. */
  box: OrientedBox;
  /** The world matrix that takes the old box onto the new one: apply it after each element's own transform. */
  matrix: Matrix;
  scaleX: number;
  scaleY: number;
}

/**
 * Drag `handle` of `box` to the world point `pointer`. The opposite side (or the centre) stays put. The result never goes below `minSize` and never flips: dragging past the opposite
 * edge holds the box at the minimum. A box with no width (or height) keeps that dimension.
 */
export function resizeBox(box: OrientedBox, handle: ResizeHandle, pointer: Vec, opt: ResizeOptions = {}): ResizeResult {
  const min = opt.minSize ?? 4;
  const [dx, dy] = DIRECTION[handle];
  const [px, py] = toBoxLocal(box, pointer);
  const hw = box.w / 2;
  const hh = box.h / 2;
  // new size along each axis the handle drags
  const extent = (d: number, p: number, half: number): number => (d === 0 ? half * 2 : opt.fromCenter ? Math.max(min, Math.abs(p) * 2) : Math.max(min, (p - -d * half) * d));
  let w = dx === 0 ? box.w : extent(dx, px, hw);
  let h = dy === 0 ? box.h : extent(dy, py, hh);
  if (box.w === 0) w = 0;
  if (box.h === 0) h = 0;
  let sx = box.w > 0 ? w / box.w : 1;
  let sy = box.h > 0 ? h / box.h : 1;
  if (opt.keepAspect && box.w > 0 && box.h > 0) {
    const s = dx !== 0 && dy !== 0 ? Math.max(sx, sy) : dx !== 0 ? sx : sy;
    sx = s;
    sy = s;
    if (box.w * sx < min) sx = sy = min / box.w;
    if (box.h * sy < min) sx = sy = Math.max(sx, min / box.h);
  }
  // the anchor: the opposite side, or the centre
  const ax = opt.fromCenter || dx === 0 ? 0 : (-dx * box.w) / 2;
  const ay = opt.fromCenter || dy === 0 ? 0 : (-dy * box.h) / 2;
  const [awx, awy] = boxPoint(box, ax, ay);
  // scale along the box axes about the anchor: T(anchor) R(angle) S(sx, sy) R(-angle) T(-anchor)
  let m = translation(-awx, -awy);
  m = multiply(m, rotateAbout(-box.angle, 0, 0));
  m = multiply(m, scaleAbout(sx, sy, 0, 0));
  m = multiply(m, rotateAbout(box.angle, 0, 0));
  m = multiply(m, translation(awx, awy));
  const [ncx, ncy] = applyToPoint(m, box.cx, box.cy);
  return { box: { cx: ncx, cy: ncy, w: box.w * sx, h: box.h * sy, angle: box.angle }, matrix: m, scaleX: sx, scaleY: sy };
}

/**
 * What a resize writes for ONE box element: its new `w`, `h` and a transform with no scale, so the size lives in `w` and `h` (the rule of the model). `matrix` is the world matrix of
 * `resizeBox`. The sign of a mirror is kept.
 */
export function resizedBoxElement(el: CanvasElement, matrix: Readonly<Matrix>): { w: number; h: number; transform: Matrix } | undefined {
  if (typeof el.w !== 'number' || typeof el.h !== 'number') return undefined;
  const next = multiply(el.transform ?? IDENTITY, matrix);
  const p = decompose(next);
  const w = el.w * p.scaleX;
  const h = el.h * Math.abs(p.scaleY);
  if (!Number.isFinite(w) || !Number.isFinite(h)) return undefined;
  return { w, h, transform: compose({ x: p.x, y: p.y, rotation: p.rotation, scaleX: 1, scaleY: p.scaleY < 0 ? -1 : 1 }) };
}

// ---------------------------------------------------------------------------------------------------- rotate

/** The angle of the pointer about the box centre, in radians. */
export const pointerAngle = (box: OrientedBox, pointer: Vec): number => Math.atan2(pointer[1] - box.cy, pointer[0] - box.cx);

/**
 * Rotate the selection by the angle the pointer has swept since the drag began. With `snapDegrees` (Shift) the resulting absolute angle of the box is rounded to a multiple. Returns the
 * world matrix and the rotation applied.
 */
export function rotateBox(box: OrientedBox, startAngle: number, pointer: Vec, snapDegrees?: number): { matrix: Matrix; delta: number } {
  let delta = pointerAngle(box, pointer) - startAngle;
  if (snapDegrees && snapDegrees > 0) {
    const step = (snapDegrees * Math.PI) / 180;
    delta = Math.round((box.angle + delta) / step) * step - box.angle;
  }
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  return { matrix: rotateAbout(delta, box.cx, box.cy), delta };
}

/** The box after a world matrix: its centre moves, rotation adds, and a scale (uniform or along the box) grows it. Used to draw the handles while a drag is in flight. */
export function transformBox(box: OrientedBox, m: Readonly<Matrix>): OrientedBox {
  const [cx, cy] = applyToPoint(m, box.cx, box.cy);
  // the box's own axes through the linear part of the matrix
  const linear: Matrix = [m[0], m[1], m[2], m[3], 0, 0];
  const ux = applyToPoint(linear, Math.cos(box.angle), Math.sin(box.angle));
  const uy = applyToPoint(linear, -Math.sin(box.angle), Math.cos(box.angle));
  return { cx, cy, w: box.w * Math.hypot(ux[0], ux[1]), h: box.h * Math.hypot(uy[0], uy[1]), angle: Math.atan2(ux[1], ux[0]) };
}
