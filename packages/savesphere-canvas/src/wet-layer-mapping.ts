/**
 * The canvas wet-layer mapping (32-SS4, Milestone 992; PD-222, PD-233): the one pure contract between a host that draws wet ink in its own pixels (the Android `androidx.ink` view laid over the
 * WebView, Milestone 992 part B) and the canvas that stores it in canvas units. No DOM, no Yjs and no host global: numbers in, numbers out, so the web tool, the Android bridge adapter and the
 * specs agree on every rounding.
 *
 * The inputs are what the WebView already knows and reports:
 *  - the **rect** of the canvas view in the host page, in CSS pixels (`left`, `top`, `width`, `height`: what `getBoundingClientRect()` gives; the native wet view is laid over exactly this rect);
 *  - the **viewport** (the camera): `tx` and `ty` in CSS pixels relative to the view's top-left corner and `zoom`, so a canvas point `(cx, cy)` is at `(cx * zoom + tx, cy * zoom + ty)` in the view;
 *  - the **pixel ratio** the wet view works in (device pixels per CSS pixel, which on Android is the display density times the page zoom).
 *
 * The output is a `WetLayerMapping`: the integer device-pixel rect to place and clip the wet view to, the matrix that takes canvas units to wet-view pixels (what the wet view draws with) and its
 * inverse (what converts a finished wet stroke back to canvas units before it is committed), and the conversions of a brush size.
 *
 * Rounding rules (every one is pinned by a spec):
 *  1. The wet rect is rounded OUTWARD to whole device pixels (`floor` the left and top, `ceil` the right and bottom), so the wet view always covers the whole CSS rect and never leaves an uncovered edge.
 *  2. The residual of that rounding (the rect's own sub-pixel offset) is part of the matrix translation, so a wet stroke lands on exactly the pixel the dry canvas will draw it on.
 *  3. The matrix translation is rounded to 1/64 of a device pixel, so the same camera reported twice is the same mapping (`sameWetMapping`) and the host does not repaint for float jitter.
 *  4. The zoom is clamped to the canvas range (10 % to 800 %); a non-finite or non-positive input gives `null`, never a matrix with NaN in it.
 *  5. A point converted back to canvas units is rounded to 1/32 unit, which is the ink codec's own quantum (`QUANT`), so a committed stroke does not carry precision the codec would drop anyway.
 *  6. A brush size converted to canvas units is rounded to 1/1024 unit and kept between `MIN_CANVAS_BRUSH` and `MAX_CANVAS_BRUSH`.
 */
import { applyToPoint, invert, type Matrix } from '@dude-devtools/savesphere-ink';
import { ZOOM_RANGE } from './constants.js';

/** The codec's position quantum: a canvas coordinate keeps 1/32 unit (PD-219). */
export const WET_POSITION_QUANTUM = 1 / 32;
/** The translation of a wet matrix is kept to this fraction of a device pixel. */
export const WET_TRANSLATION_STEP = 1 / 64;
/** The brush size of a stroke in canvas units is kept to this fraction of a unit. */
export const WET_SIZE_STEP = 1 / 1024;
/** Canvas-unit brush sizes outside this range are clamped (a hairline at 800 % zoom, a 64 px pen at 10 %). */
export const MIN_CANVAS_BRUSH = 0.05;
export const MAX_CANVAS_BRUSH = 640;
/** The largest pixel ratio accepted (a display density of 8 does not exist; this stops a damaged report). */
export const MAX_WET_PIXEL_RATIO = 8;

/** The canvas view's rect in the host page, in CSS pixels. */
export interface WetScreenRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** The camera: a canvas point is at `canvas * zoom + (tx, ty)` CSS pixels from the view's top-left corner. */
export interface WetViewport {
  readonly tx: number;
  readonly ty: number;
  readonly zoom: number;
}

/** The rect the native wet view is placed and clipped to, in whole device pixels of the host page. */
export interface WetDeviceRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface WetLayerMapping {
  readonly rect: WetDeviceRect;
  readonly pixelRatio: number;
  /** The zoom actually used (after clamping). */
  readonly zoom: number;
  /** Canvas units to wet-view pixels (draw the wet stroke with this). */
  readonly canvasToWet: Readonly<Matrix>;
  /** Wet-view pixels to canvas units (convert a finished stroke with this). */
  readonly wetToCanvas: Readonly<Matrix>;
  /** Wet-view pixels per canvas unit (the zoom times the pixel ratio): multiply a canvas-unit size by it to get the wet size. */
  readonly scale: number;
}

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const roundTo = (v: number, step: number): number => Math.round(v / step) * step;

/** Round a canvas coordinate to the ink codec's quantum (1/32 unit). `-0` is normalised to `0`. */
export function quantizeCanvasUnit(v: number): number {
  const r = Math.round(v / WET_POSITION_QUANTUM) * WET_POSITION_QUANTUM;
  return r === 0 ? 0 : r;
}

/**
 * The mapping for a wet view over `rect`, with the canvas at `viewport`, in wet pixels of `pixelRatio`. `null` when any input is not finite, the rect has no area, or the ratio is not in
 * `(0, MAX_WET_PIXEL_RATIO]`.
 */
export function canvasWetLayerMapping(rect: WetScreenRect, viewport: WetViewport, pixelRatio: number): WetLayerMapping | null {
  if (!isFiniteNumber(rect.left) || !isFiniteNumber(rect.top) || !isFiniteNumber(rect.width) || !isFiniteNumber(rect.height)) return null;
  if (!isFiniteNumber(viewport.tx) || !isFiniteNumber(viewport.ty) || !isFiniteNumber(viewport.zoom) || viewport.zoom <= 0) return null;
  if (!isFiniteNumber(pixelRatio) || pixelRatio <= 0 || pixelRatio > MAX_WET_PIXEL_RATIO) return null;
  if (rect.width <= 0 || rect.height <= 0) return null;

  const x0 = Math.floor(rect.left * pixelRatio);
  const y0 = Math.floor(rect.top * pixelRatio);
  const x1 = Math.ceil((rect.left + rect.width) * pixelRatio);
  const y1 = Math.ceil((rect.top + rect.height) * pixelRatio);
  const zoom = Math.min(ZOOM_RANGE.max, Math.max(ZOOM_RANGE.min, viewport.zoom));
  const scale = zoom * pixelRatio;
  const e = roundTo(viewport.tx * pixelRatio + (rect.left * pixelRatio - x0), WET_TRANSLATION_STEP);
  const f = roundTo(viewport.ty * pixelRatio + (rect.top * pixelRatio - y0), WET_TRANSLATION_STEP);
  const canvasToWet: Matrix = [scale, 0, 0, scale, e === 0 ? 0 : e, f === 0 ? 0 : f];
  const wetToCanvas = invert(canvasToWet);
  if (wetToCanvas === undefined) return null;
  return { rect: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, pixelRatio, zoom, canvasToWet, wetToCanvas, scale };
}

/** Whether two mappings place the wet view and its matrix identically (the host skips a repaint and a bridge message when they do). */
export function sameWetMapping(a: WetLayerMapping | null, b: WetLayerMapping | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.rect.x === b.rect.x &&
    a.rect.y === b.rect.y &&
    a.rect.width === b.rect.width &&
    a.rect.height === b.rect.height &&
    a.pixelRatio === b.pixelRatio &&
    a.canvasToWet.every((v, i) => v === b.canvasToWet[i])
  );
}

/** A canvas point in wet-view pixels (not rounded: the wet view draws sub-pixel). */
export function canvasToWetPoint(m: WetLayerMapping, x: number, y: number): [number, number] {
  return applyToPoint(m.canvasToWet as Matrix, x, y);
}

/** A wet-view point in canvas units, rounded to the codec's quantum (rule 5). */
export function wetToCanvasPoint(m: WetLayerMapping, x: number, y: number): [number, number] {
  const [cx, cy] = applyToPoint(m.wetToCanvas as Matrix, x, y);
  return [quantizeCanvasUnit(cx), quantizeCanvasUnit(cy)];
}

/** The columns of a finished wet stroke (wet-view pixels) in canvas units. Both columns must have the same length; a shorter one is cut to match. */
export function wetColumnsToCanvas(m: WetLayerMapping, xs: readonly number[], ys: readonly number[]): { x: number[]; y: number[] } {
  const n = Math.min(xs.length, ys.length);
  const x: number[] = new Array<number>(n);
  const y: number[] = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const [cx, cy] = wetToCanvasPoint(m, xs[i]!, ys[i]!);
    x[i] = cx;
    y[i] = cy;
  }
  return { x, y };
}

/** A pointer position in CSS pixels of the host page as a canvas point (the web tool's own path and the check of the wet matrix). Rounded to the codec's quantum. */
export function pageToCanvasPoint(rect: WetScreenRect, viewport: WetViewport, pageX: number, pageY: number): [number, number] | null {
  if (!isFiniteNumber(pageX) || !isFiniteNumber(pageY) || !isFiniteNumber(viewport.zoom) || viewport.zoom <= 0) return null;
  const zoom = Math.min(ZOOM_RANGE.max, Math.max(ZOOM_RANGE.min, viewport.zoom));
  return [quantizeCanvasUnit((pageX - rect.left - viewport.tx) / zoom), quantizeCanvasUnit((pageY - rect.top - viewport.ty) / zoom)];
}

/** The brush size of a stroke in canvas units for a wet size in wet-view pixels (rule 6). */
export function canvasBrushSizeFromWet(m: WetLayerMapping, wetSize: number): number {
  if (!isFiniteNumber(wetSize) || wetSize <= 0) return MIN_CANVAS_BRUSH;
  return Math.min(MAX_CANVAS_BRUSH, Math.max(MIN_CANVAS_BRUSH, roundTo(wetSize / m.scale, WET_SIZE_STEP)));
}

/** The wet size in wet-view pixels for a brush size in canvas units. */
export function wetBrushSizeFromCanvas(m: WetLayerMapping, canvasSize: number): number {
  return isFiniteNumber(canvasSize) && canvasSize > 0 ? canvasSize * m.scale : 0;
}

/**
 * The brush size in canvas units that looks `screenSize` CSS pixels wide at `zoom` (rule 6): the toolbar's widths are screen widths, so a stroke drawn zoomed in is thinner in canvas units and one
 * drawn zoomed out is thicker, and both look the same width on the screen they were drawn on. The web tool and the Android adapter use the same function.
 */
export function canvasBrushSizeForZoom(screenSize: number, zoom: number): number {
  if (!isFiniteNumber(screenSize) || screenSize <= 0 || !isFiniteNumber(zoom) || zoom <= 0) return MIN_CANVAS_BRUSH;
  const z = Math.min(ZOOM_RANGE.max, Math.max(ZOOM_RANGE.min, zoom));
  return Math.min(MAX_CANVAS_BRUSH, Math.max(MIN_CANVAS_BRUSH, roundTo(screenSize / z, WET_SIZE_STEP)));
}
