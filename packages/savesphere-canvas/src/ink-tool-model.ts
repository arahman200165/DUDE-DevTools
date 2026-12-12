/**
 * The pure half of the canvas ink tool (32-SS4, Milestone 992; PD-219, PD-221, PD-223, PD-233): the decisions the browser tool and the Android bridge adapter share, with no DOM and no pointer. The
 * tool itself (the wet layer, the pointer handlers, the frame loop) is `savesphere-editor`'s `canvas-ink`, which reuses the note editor's input classification, pen tracker and wet layer rather than
 * copying them; everything that is a rule rather than an event lives here, so a spec can pin it.
 *
 *  - which refusal a store gives a finished stroke, as the user's sentence ("Continue in a new canvas" at a limit);
 *  - the stroke width and the eraser radius in canvas units for the zoom the stroke was drawn at (the toolbar's widths are screen widths);
 *  - whether a pen held still at the end of a stroke snaps it to a shape, and how far the pen may drift and still count as still;
 *  - which image a stroke annotates: the one selected image the stroke starts on;
 *  - the erasers on canvas ink (whole stroke, or cut where the eraser passes) and the lasso, as plans over the store that the tool then writes in one undo step.
 */
import {
  InkIndex,
  hitGeometry,
  partialEraseStroke,
  snapStroke,
  strokesHitByEraser,
  strokesInLasso,
  type InkPoint,
  type PlacedStroke,
  type SnapResult,
  type Vec,
} from '@dude-devtools/savesphere-ink';
import { CANVAS_LIMITS } from './constants.js';
import { CANVAS_LIMIT_MESSAGES, canvasErrorMessage } from './errors.js';
import { inkElements, decodeInkElement } from './ink-element.js';
import { compareZ } from './order.js';
import type { CanvasStore } from './store.js';
import type { Bounds, ElementInit } from './types.js';
import { canvasBrushSizeForZoom } from './wet-layer-mapping.js';

/** The ID the canvas ink tool registers under (`InteractionController.registerTool`). */
export const INK_TOOL_ID = 'ink';

/** The label of the action beside a limit message (Milestone 992: it informs, creating the canvas is the host's). */
export { CONTINUE_IN_NEW_CANVAS } from './errors.js';

/** How long the pen must stay still at the end of a stroke to snap it (PD-223), in milliseconds. */
export const CANVAS_SNAP_HOLD_MS = 500;
/** The pen counts as still while it stays within this many SCREEN pixels of where the hold began. */
export const CANVAS_SNAP_MOVE_PX = 4;
/** The tallest a stroke's piece may be in points before it is split (PD-219, repeated here for the specs and the Android adapter). */
export const CANVAS_STROKE_SPLIT_POINTS = CANVAS_LIMITS.maxPointsPerStroke;

export interface InkNotice {
  readonly text: string;
  /** The "this canvas is full" case: the host offers "Continue in a new canvas". */
  readonly continueInNewCanvas: boolean;
}

/** The user message for a store refusal of a stroke, paste or write (never an error code on screen). */
export function inkNoticeFor(error: unknown): InkNotice {
  const n = canvasErrorMessage(error);
  return { text: n.text, continueInNewCanvas: n.limit };
}

/**
 * The refusal that stops a stroke from STARTING (the check before the pen goes down, PD-221: "at a limit the editor stops new strokes"), or `null` when there is room. The element cap and the
 * encoded-ink cap are checked; the 4 MiB document ceiling is the Hub's gate at sync and the store's `checkDocSize`.
 */
export function inkStartRefusal(store: Pick<CanvasStore, 'status'>): InkNotice | null {
  const s = store.status();
  if (s.elementsRemaining <= 0) return { text: CANVAS_LIMIT_MESSAGES['too-many-elements'], continueInNewCanvas: true };
  if (s.inkBytesRemaining <= CANVAS_LIMITS.inkByteOverhead) return { text: CANVAS_LIMIT_MESSAGES['too-much-encoded-ink'], continueInNewCanvas: true };
  return null;
}

/** The stroke width in canvas units for a toolbar width (CSS pixels at 100 %) drawn at `zoom`: the stroke looks the width it was chosen at on the screen it was drawn on. */
export const strokeSizeForZoom = canvasBrushSizeForZoom;

/** The eraser radius in canvas units for a radius in screen pixels at `zoom`. */
export function eraserRadiusForZoom(screenRadius: number, zoom: number): number {
  if (!Number.isFinite(screenRadius) || screenRadius <= 0 || !Number.isFinite(zoom) || zoom <= 0) return 1;
  return screenRadius / zoom;
}

/** How far (canvas units) the pen may move during the snap hold and still count as still: a few screen pixels, whatever the zoom. */
export const snapMoveThreshold = (zoom: number): number => (Number.isFinite(zoom) && zoom > 0 ? CANVAS_SNAP_MOVE_PX / zoom : CANVAS_SNAP_MOVE_PX);

/**
 * The shape the stroke so far snaps to, or `undefined` (it stays freehand): the points up to where the hold began (`anchorIndex`), at least three, fitted with the ink package's least-squares fit at
 * its default tolerance. The result is a stroke's points with a `shape` hint: on the canvas a snapped stroke stays an ink element for merge and erase, as in a note (PD-223).
 */
export function decideShapeSnap(points: readonly InkPoint[], anchorIndex: number): SnapResult | undefined {
  const kept = points.slice(0, Math.max(0, anchorIndex) + 1);
  if (kept.length < 3) return undefined;
  return snapStroke({ points: kept as InkPoint[] }, { tol: 1 });
}

/**
 * The image a stroke that starts at `at` annotates: exactly one selected element, an `image`, whose bounds hold the point. A stroke on an unselected image, on two selected ones or off the image is
 * ordinary canvas ink. (Choosing the simplest rule consistent with the note `image` node, whose overlay takes the pen only while the image is selected or hovered: here the selection is the choice.)
 */
export function overlayTargetAt(store: Pick<CanvasStore, 'get' | 'bounds'>, selected: readonly string[], at: Vec): string | undefined {
  if (selected.length !== 1) return undefined;
  const id = selected[0]!;
  if (store.get(id)?.kind !== 'image') return undefined;
  const b = store.bounds(id);
  return b && at[0] >= b.x0 && at[0] <= b.x1 && at[1] >= b.y0 && at[1] <= b.y1 ? id : undefined;
}

/** The padded bounds of a path (the eraser's circle swept along it, or a lasso loop): what to ask the spatial index for. */
export function pathBoundsPadded(path: readonly Vec[], pad: number): Bounds {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of path) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad };
}

/** Extra reach when collecting erase candidates: a stroke's own half width counts as a hit, and brushes are at most this wide. */
const BRUSH_REACH = 64;

const strokesOf = (store: Pick<CanvasStore, 'get'>, ids: Iterable<string>): PlacedStroke[] => {
  const out: PlacedStroke[] = [];
  for (const id of ids) {
    const el = store.get(id);
    if (el?.kind !== 'ink') continue;
    const s = decodeInkElement(el);
    if (s) out.push(s);
  }
  return out;
};

/**
 * The ink elements the stroke eraser touches along `path` (canvas units; a point, or the pointer's movement since the last event) with a circle of `radius`. `candidates` are the elements the spatial
 * index returned for the padded bounds of the path (`pathBoundsPadded(path, radius + 64)`); non-ink and damaged entries are ignored.
 */
export function inkHitByEraser(store: Pick<CanvasStore, 'get'>, candidates: Iterable<string>, path: readonly Vec[], radius: number): string[] {
  const strokes = strokesOf(store, candidates);
  if (strokes.length === 0 || path.length === 0) return [];
  return strokesHitByEraser(new InkIndex(strokes), path, radius);
}

export type InkErasePlan =
  | { readonly kind: 'none' }
  /** The eraser took the whole element (no piece survives): remove it. */
  | { readonly kind: 'remove'; readonly id: string }
  /** The eraser cut it: remove it and add the surviving pieces, which keep its z, colour and overlay target. */
  | { readonly kind: 'replace'; readonly id: string; readonly inits: ElementInit[] };

/**
 * The partial eraser on one ink element: cut it where the circle of `radius` passes along `path`. The pieces are new elements with new IDs at the element's own z (so the stacking is kept), with its
 * colour, transform and image overlay; a piece of a snapped shape is plain ink (a cut shape is no longer that shape). Nothing is written here.
 */
export function planPartialErase(store: Pick<CanvasStore, 'get'>, id: string, path: readonly Vec[], radius: number, newId: () => string): InkErasePlan {
  const el = store.get(id);
  if (el?.kind !== 'ink') return { kind: 'none' };
  const stroke = decodeInkElement(el);
  if (!stroke) return { kind: 'none' };
  const result = partialEraseStroke(stroke, path, radius, newId);
  if (result.kind === 'none') return { kind: 'none' };
  if (result.kind === 'erased') return { kind: 'remove', id };
  const inits: ElementInit[] = [];
  for (const piece of result.pieces) inits.push(...inkElements(piece, { z: el.z, newId, ...(el.overlayOf ? { overlayOf: el.overlayOf } : {}) }));
  return { kind: 'replace', id, inits };
}

/**
 * The ink elements a lasso loop (canvas units) selects: those with at least half their points inside it. `candidates` are the elements the spatial index returned for the loop's bounds. A loop of
 * fewer than three points selects nothing.
 */
export function inkInLasso(store: Pick<CanvasStore, 'get'>, candidates: Iterable<string>, loop: readonly Vec[]): string[] {
  if (loop.length < 3) return [];
  const strokes = strokesOf(store, candidates);
  return strokes.length === 0 ? [] : strokesInLasso(new InkIndex(strokes), loop);
}

/** The ink element under a tap (the one drawn last among those within `tolerance` of the point), or none. */
export function inkUnder(store: Pick<CanvasStore, 'get'>, candidates: Iterable<string>, at: Vec, tolerance: number): string | undefined {
  const hits = inkHitByEraser(store, candidates, [at], tolerance);
  let top: { id: string; z: string } | undefined;
  for (const id of hits) {
    const el = store.get(id);
    if (!el) continue;
    if (!top || compareZ(el.z, id, top.z, top.id) > 0) top = { id, z: el.z };
  }
  return top?.id;
}

/** The union bounds of ink elements (their points widened by half the brush), for the lasso's frame and the convert placement. */
export function inkBounds(store: Pick<CanvasStore, 'get'>, ids: Iterable<string>): Bounds | undefined {
  let b: Bounds | undefined;
  for (const s of strokesOf(store, ids)) {
    const g = hitGeometry(s);
    if (g.points.length === 0) continue;
    b = b ? { x0: Math.min(b.x0, g.bounds.x0), y0: Math.min(b.y0, g.bounds.y0), x1: Math.max(b.x1, g.bounds.x1), y1: Math.max(b.y1, g.bounds.y1) } : { ...g.bounds };
  }
  return b;
}

export const ERASER_CANDIDATE_PAD = BRUSH_REACH;
