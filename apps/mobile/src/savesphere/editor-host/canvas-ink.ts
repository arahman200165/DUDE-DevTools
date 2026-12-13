import { BRIDGE_CANVAS_BRUSH_MAX, BRIDGE_CANVAS_BRUSH_MIN, BRIDGE_CANVAS_MAX_PIXEL_RATIO, BRIDGE_CANVAS_MAX_TRANSLATION, BRIDGE_CANVAS_ZOOM_MAX, BRIDGE_CANVAS_ZOOM_MIN, type ToEditorMessage, type ToNativeMessage } from '@dude-devtools/savesphere/bridge/index';
import type { InkRect, NativeStrokeEvent } from './controller';

/**
 * Ink on the infinite canvas, the Android host side (32-SS4, Milestone 992 part B, PD-222, PD-233). Pure: no React Native import, so a node spec pins it. The canvas is a mode of the editor WebView bundle
 * (the controller's `containerKind: 'canvas'`); the page reports the canvas view's rect AND its camera (`canvas-ink-rect`), native draws the wet stroke at screen scale with the brush `size * zoom`, and the
 * finished stroke goes back to the page once as `canvas-ink-stroke`: screen-space columns plus the rect, camera and pixel ratio native captured at PEN-DOWN. The page converts them with
 * `canvasWetLayerMapping` (Hermes never holds a committed canvas coordinate; `apps/mobile` may not import the canvas package). The rule: the stroke uses the viewport captured at pen-down, and a gesture that
 * changes the viewport cancels the wet stroke (native on a new camera, this module on a snapshot that is not the current camera, the page on the same test). Two-finger gestures belong to the WebView.
 */

/** The camera the native container needs (`canvasView` prop). */
export interface CanvasCamera {
  readonly tx: number;
  readonly ty: number;
  readonly zoom: number;
}

/** What the page last reported for the canvas: the view rect, the wet pixel ratio and the camera. */
export interface CanvasInkView {
  readonly rect: InkRect;
  readonly scale: number;
  readonly camera: CanvasCamera;
}

export type CanvasInkRectMessage = Extract<ToNativeMessage, { type: 'canvas-ink-rect' }>;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * The view of a `canvas-ink-rect` report, or null when it hides the wet layer (`visible: false`, no area) or any number is out of range. The bridge parser already refuses these frames; the check is
 * repeated so a controller driven by anything else (a spec, a future transport) cannot hand native an unusable camera.
 */
export function canvasInkViewOf(message: CanvasInkRectMessage): CanvasInkView | null {
  if (!message.visible) return null;
  const { x, y, width, height, scale, tx, ty, zoom } = message;
  if (![x, y, width, height, scale, tx, ty, zoom].every(finite)) return null;
  if (width <= 0 || height <= 0 || width > 1e6 || height > 1e6 || Math.abs(x) > 1e6 || Math.abs(y) > 1e6) return null;
  if (scale <= 0.09 || scale > BRIDGE_CANVAS_MAX_PIXEL_RATIO) return null;
  if (zoom < BRIDGE_CANVAS_ZOOM_MIN || zoom > BRIDGE_CANVAS_ZOOM_MAX) return null;
  if (Math.abs(tx) > BRIDGE_CANVAS_MAX_TRANSLATION || Math.abs(ty) > BRIDGE_CANVAS_MAX_TRANSLATION) return null;
  return { rect: { x, y, width, height }, scale, camera: { tx, ty, zoom } };
}

const roundTo = (value: number, step: number): number => Math.round(value / step) * step;

/**
 * The brush size in canvas units that looks `screenWidth` CSS pixels wide at `zoom`: the palette's widths are screen widths (as the web toolbar's), so a stroke drawn zoomed in is thinner in canvas units and one
 * drawn zoomed out thicker, and both look the same width on the screen they were drawn on. Mirrors `canvasBrushSizeForZoom` of the canvas package (rounded to 1/1024, kept in 0.05 to 640, zoom clamped to
 * 10 to 800 %); the editor package's spec pins the two together on shared vectors.
 */
export function canvasBrushSizeForZoom(screenWidth: number, zoom: number): number {
  if (!finite(screenWidth) || screenWidth <= 0 || !finite(zoom) || zoom <= 0) return BRIDGE_CANVAS_BRUSH_MIN;
  const z = Math.min(BRIDGE_CANVAS_ZOOM_MAX, Math.max(BRIDGE_CANVAS_ZOOM_MIN, zoom));
  return Math.min(BRIDGE_CANVAS_BRUSH_MAX, Math.max(BRIDGE_CANVAS_BRUSH_MIN, roundTo(screenWidth / z, 1 / 1024)));
}

/** The wet brush width in container CSS pixels for a canvas-unit size (what native computes itself: `size * zoom`); used to check that the two agree. */
export const wetWidthFor = (canvasSize: number, zoom: number): number => canvasSize * Math.min(BRIDGE_CANVAS_ZOOM_MAX, Math.max(BRIDGE_CANVAS_ZOOM_MIN, zoom));

/** Whether a snapshot echoed by native is exactly the view the page last reported (native only ever holds what was reported, as doubles, so equality is exact). */
export function sameCanvasInkView(a: CanvasInkView, b: CanvasInkView): boolean {
  return a.rect.x === b.rect.x && a.rect.y === b.rect.y && a.rect.width === b.rect.width && a.rect.height === b.rect.height && a.scale === b.scale
    && a.camera.tx === b.camera.tx && a.camera.ty === b.camera.ty && a.camera.zoom === b.camera.zoom;
}

/** The snapshot a native stroke event carries (`viewLeft` ... `zoom`), or null when a field is missing or not a number. */
export function snapshotOfEvent(event: NativeStrokeEvent): CanvasInkView | null {
  const e = event as Record<string, unknown>;
  const { viewLeft, viewTop, viewWidth, viewHeight, pixelRatio, tx, ty, zoom } = e;
  if (![viewLeft, viewTop, viewWidth, viewHeight, pixelRatio, tx, ty, zoom].every(finite)) return null;
  return { rect: { x: viewLeft as number, y: viewTop as number, width: viewWidth as number, height: viewHeight as number }, scale: pixelRatio as number, camera: { tx: tx as number, ty: ty as number, zoom: zoom as number } };
}

/**
 * The bridge message for a canvas stroke native finished, or null when the event is not a well-formed stroke or its snapshot is not `current` (a camera that moved since the stroke began: it is cancelled, never
 * committed under another viewport). The columns are validated and rounded exactly as a note stroke's; only the container differs (no block) and the snapshot rides along.
 */
export function canvasStrokeMessage(event: NativeStrokeEvent, current: CanvasInkView, columns: (event: NativeStrokeEvent) => ToEditorMessage | null): ToEditorMessage | null {
  const snapshot = snapshotOfEvent(event);
  if (snapshot === null || !sameCanvasInkView(snapshot, current)) return null;
  if (typeof event.size !== 'number' || !(event.size >= BRIDGE_CANVAS_BRUSH_MIN && event.size <= BRIDGE_CANVAS_BRUSH_MAX)) return null;
  // `columns` is the controller's `strokeColumnsMessage` for a note stroke (it validates and rounds the columns); the canvas size range is wider than a note's, so it is given a size it accepts and the real one is put back.
  const base = columns({ ...event, size: 1 });
  if (base === null || base.type !== 'ink-stroke-columns') return null;
  const { type: _type, blockId: _block, size: _size, ...rest } = base;
  return {
    type: 'canvas-ink-stroke', ...rest, size: event.size,
    viewLeft: snapshot.rect.x, viewTop: snapshot.rect.y, viewWidth: snapshot.rect.width, viewHeight: snapshot.rect.height, pixelRatio: snapshot.scale, tx: snapshot.camera.tx, ty: snapshot.camera.ty, zoom: snapshot.camera.zoom,
  };
}
