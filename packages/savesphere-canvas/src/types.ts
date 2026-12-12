/** The element model of a canvas (PD-233), as read from the store. */
import type { Matrix, ShapeKind, Vec } from '@dude-devtools/savesphere-ink';
import type { ELEMENT_KINDS } from './constants.js';
import type { RichText } from './text.js';

export type { Matrix, ShapeKind, Vec };

/** The shape hints an ink element may carry (a snapped stroke), as in the ink store. */
export const INK_SHAPE_HINTS: readonly ShapeKind[] = ['line', 'arrow', 'rectangle', 'ellipse', 'triangle'];

export type ElementKind = (typeof ELEMENT_KINDS)[number];

/** The shapes of a `shape` element, stored as `d.shape`. */
export type CanvasShape = 'rectangle' | 'ellipse' | 'diamond' | 'triangle' | 'line';
export const CANVAS_SHAPES: readonly CanvasShape[] = ['rectangle', 'ellipse', 'diamond', 'triangle', 'line'];

/** The side of a target box a connector end attaches to: centre, top, right, bottom, left. Absent means "auto" (where the line to the other end crosses the box). */
export type AnchorSide = 'c' | 't' | 'r' | 'b' | 'l';
export const ANCHOR_SIDES: readonly AnchorSide[] = ['c', 't', 'r', 'b', 'l'];

/** A connector end binding, stored in `ba` or `bb`. */
export interface Binding {
  id: string;
  a?: AnchorSide;
}

/** `stroke` and `fill` are colours (theme tokens or `#rrggbb[aa]`), `sw` a stroke width, `title` a frame title; other keys are carried untouched. */
export interface ElementStyle {
  stroke?: string;
  fill?: string | null;
  sw?: number;
  title?: string;
  [key: string]: unknown;
}

/** An axis-aligned box in world units. */
export interface Bounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface CanvasElement {
  id: string;
  kind: ElementKind;
  /** Fractional z-index; the draw order is (z, id). */
  z: string;
  /** Full matrix, or `undefined` for identity. Rotation and scale live here, not in `w` and `h`. */
  transform?: Matrix;
  w?: number;
  h?: number;
  style?: ElementStyle;
  /** Ink: the stroke blob (decode with `decodeInkElement`). Other kinds: a plain object (`shape`, `item`, `sha`...). */
  data?: Uint8Array | Record<string, unknown>;
  /** Ink colour (`auto` when absent). */
  color?: string;
  /** Ink: the shape this stroke was snapped to (PD-223); the points are the fitted outline. */
  hint?: ShapeKind;
  /** Ink: the `image` element this stroke annotates. It moves, scales and is deleted with that image; when the image is gone the stroke is ordinary ink. */
  overlayOf?: string;
  /** The frame this element belongs to. May name a frame that no longer exists; use `CanvasStore.parentOf` for a validated parent. */
  parent?: string;
  bindA?: Binding | null;
  bindB?: Binding | null;
  pointA?: Vec;
  pointB?: Vec;
}

/** What `add` and `addMany` take. `z` is assigned above the current top when absent; `text` fills a `text` element's fragment. */
export interface ElementInit {
  id: string;
  kind: ElementKind;
  z?: string;
  transform?: Matrix | readonly number[];
  w?: number;
  h?: number;
  style?: ElementStyle;
  data?: Uint8Array | Record<string, unknown>;
  color?: string;
  /** Ink: the shape hint of a snapped stroke. */
  hint?: ShapeKind;
  /** Ink: the image this stroke annotates (it need not exist yet in the same batch, but must be an `image` element when it does). */
  overlayOf?: string;
  parent?: string;
  text?: string;
  /** The content of a `text` element as formatted runs (marks bold, italic, strike, code and link): used by paste and duplicate. Wins over `text`. */
  richText?: RichText;
  bindA?: Binding | string | null;
  bindB?: Binding | string | null;
  pointA?: Vec;
  pointB?: Vec;
}

/** What one transaction changed, delivered to `CanvasStore.onChange` listeners (local and remote alike). */
export interface ChangeSet {
  added: string[];
  updated: string[];
  removed: string[];
  /** True for a change made through this document instance (not an applied update). */
  local: boolean;
  origin: unknown;
}

/** The canvas against its limits. A merge can push a canvas over a limit (concurrent adds), so `overLimit` flags it instead of rejecting. */
export interface CanvasUsage {
  elements: number;
  inkElements: number;
  /** Sum over ink elements of the blob bytes plus `CANVAS_LIMITS.inkByteOverhead`. */
  inkBytes: number;
  byKind: Record<ElementKind, number>;
}

export interface CanvasStatus extends CanvasUsage {
  elementsRemaining: number;
  inkBytesRemaining: number;
  /** No further element fits: the editor offers "Continue in a new canvas". */
  full: boolean;
  overLimit: boolean;
}
