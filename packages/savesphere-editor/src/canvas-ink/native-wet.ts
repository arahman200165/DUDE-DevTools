/**
 * The Android wet layer on the canvas, page side (32-SS4, Milestone 992 part B; PD-222, PD-233). The canvas is a mode of the editor WebView bundle; the native `androidx.ink` view draws the wet stroke at SCREEN
 * scale over the canvas view and hands the finished stroke back as screen-space columns plus the rect, camera and pixel ratio it drew with (`canvas-ink-stroke`). This module is everything the page does with them:
 *
 *  - `CanvasInkRectReporter`: tells native the canvas view's rect and camera (`canvas-ink-rect`), rAF-throttled and only when the mapping changed, so the wet view is placed and scaled like the canvas.
 *  - `nativeCanvasStrokeToPlaced`: converts the columns to canvas units through `canvasWetLayerMapping` (the one rounding rule: 1/32 unit positions, outward device rect, size to 1/1024), NOT by its own arithmetic.
 *  - `NativeCanvasInkReceiver`: refuses a stroke whose snapshot is not the page's current camera (the viewport rule below), commits the rest through `CanvasInkTool.commitNativeStroke` (the shared commit path:
 *    one ink element or the 12,000-point split, one undo step, the limits, the overlay of a selected image) and acknowledges after two animation frames, or cancels with a closed reason.
 *
 * The viewport rule: a stroke is converted with the viewport captured at pen-down, which native echoes. A pan or zoom during the stroke changes the camera, so the snapshot no longer matches the page's
 * camera and the stroke is cancelled (`gesture`): committing it would place the ink where the screen no longer shows it. Native drops the wet stroke as soon as a different camera arrives, so the user never sees
 * a stroke that the page then refuses. Rotation is 0 only (the canvas has no view rotation). Both sides compare the REPORTED values (`reportedView`: rect and shifts to 1/1000 px, zoom to 1e-6, ratio to 1e-4),
 * because native only ever holds what was reported.
 */
import { canvasWetLayerMapping, sameWetMapping, wetColumnsToCanvas, MAX_CANVAS_BRUSH, MIN_CANVAS_BRUSH, WET_SIZE_STEP, type ToolHost, type WetLayerMapping } from '@dude-devtools/savesphere-canvas';
import type { InkPoint, PlacedStroke } from '@dude-devtools/savesphere-ink';
import type { ToEditorMessage, ToNativeMessage } from '../bridge.js';
import type { CanvasInkTool } from './canvas-ink-tool.js';

export type CanvasInkRectMessage = Extract<ToNativeMessage, { type: 'canvas-ink-rect' }>;
export type NativeCanvasStrokeMessage = Extract<ToEditorMessage, { type: 'canvas-ink-stroke' }>;

/** The canvas view as the page knows it: its rect in the WebView's CSS pixels, the camera and the pixel ratio the wet view works in (device pixel ratio times page zoom). */
export interface CanvasViewSnapshot {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly pixelRatio: number;
  readonly tx: number;
  readonly ty: number;
  readonly zoom: number;
}

const to = (value: number, digits: number): number => {
  const k = 10 ** digits;
  const r = Math.round(value * k) / k;
  return r === 0 ? 0 : r;
};

/** The view as native receives it (and so as it echoes it): the same rounding on both sides keeps "is this the current camera" exact. */
export function reportedView(view: CanvasViewSnapshot): CanvasViewSnapshot {
  return { left: to(view.left, 3), top: to(view.top, 3), width: to(view.width, 3), height: to(view.height, 3), pixelRatio: to(view.pixelRatio, 4), tx: to(view.tx, 3), ty: to(view.ty, 3), zoom: to(view.zoom, 6) };
}

/** The wet-layer mapping of a view, or null for one `canvasWetLayerMapping` refuses (not finite, no area, a ratio outside (0, 8]). */
export function canvasViewMapping(view: CanvasViewSnapshot): WetLayerMapping | null {
  return canvasWetLayerMapping({ left: view.left, top: view.top, width: view.width, height: view.height }, { tx: view.tx, ty: view.ty, zoom: view.zoom }, view.pixelRatio);
}

/** Whether two views are the same camera for the wet layer (rect, ratio and matrix equal at the mapping's own precision). Two unusable views are never the same. */
export function sameCanvasView(a: CanvasViewSnapshot, b: CanvasViewSnapshot): boolean {
  const ma = canvasViewMapping(reportedView(a));
  const mb = canvasViewMapping(reportedView(b));
  return ma !== null && mb !== null && sameWetMapping(ma, mb);
}

/** The `canvas-ink-rect` message for a view (`null` view or `visible` false hides the wet layer). */
export function canvasInkRectMessage(view: CanvasViewSnapshot | null): CanvasInkRectMessage {
  if (view === null || canvasViewMapping(view) === null) return { type: 'canvas-ink-rect', visible: false, x: 0, y: 0, width: 0, height: 0, scale: 1, tx: 0, ty: 0, zoom: 1 };
  const r = reportedView(view);
  return { type: 'canvas-ink-rect', visible: true, x: r.left, y: r.top, width: r.width, height: r.height, scale: r.pixelRatio, tx: r.tx, ty: r.ty, zoom: r.zoom };
}

/** The snapshot a stroke message carries. */
export const snapshotOf = (m: NativeCanvasStrokeMessage): CanvasViewSnapshot => ({ left: m.viewLeft, top: m.viewTop, width: m.viewWidth, height: m.viewHeight, pixelRatio: m.pixelRatio, tx: m.tx, ty: m.ty, zoom: m.zoom });

/**
 * A native stroke as a placed stroke in canvas units, or null when the snapshot has no usable mapping or a value is not finite. Each screen point (CSS pixels from the rect's top-left) becomes a wet-view
 * pixel (times the ratio, plus the sub-pixel residual of the outward-rounded device rect) and goes through `wetColumnsToCanvas`; the size is rounded to 1/1024 canvas unit and kept in the brush range.
 */
export function nativeCanvasStrokeToPlaced(message: NativeCanvasStrokeMessage): PlacedStroke | null {
  const view = snapshotOf(message);
  const mapping = canvasViewMapping(view);
  if (mapping === null || message.count < 1 || message.x.length !== message.count || message.y.length !== message.count) return null;
  const residualX = view.left * view.pixelRatio - Math.floor(view.left * view.pixelRatio);
  const residualY = view.top * view.pixelRatio - Math.floor(view.top * view.pixelRatio);
  const wetX = message.x.map(v => v * view.pixelRatio + residualX);
  const wetY = message.y.map(v => v * view.pixelRatio + residualY);
  const { x, y } = wetColumnsToCanvas(mapping, wetX, wetY);
  const points: InkPoint[] = [];
  for (let i = 0; i < message.count; i++) {
    const px = x[i]!, py = y[i]!;
    if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
    points.push({
      x: px, y: py, t: message.t[i]!, pressure: message.pressure[i]!,
      // Native clamps in float32, which can exceed the exact bounds by a hair.
      tilt: Math.min(Math.PI / 2, message.tilt[i]!), orientation: Math.min(2 * Math.PI, message.orientation[i]!),
    });
  }
  const size = Math.min(MAX_CANVAS_BRUSH, Math.max(MIN_CANVAS_BRUSH, Math.round(message.size / WET_SIZE_STEP) * WET_SIZE_STEP));
  return { id: message.strokeId, tool: message.tool, brush: message.brush, size, color: message.color ?? 'auto', startTime: message.startTime, points };
}

export interface FrameRequester {
  request(callback: () => void): unknown;
  cancel(handle: unknown): void;
}

export interface CanvasInkRectReporterOptions {
  /** The canvas view now, or null while it is not on screen. */
  readonly view: () => CanvasViewSnapshot | null;
  /** Whether native should have a wet layer now (ink mode on, the canvas writable). */
  readonly isActive: () => boolean;
  readonly report: (message: CanvasInkRectMessage) => void;
  readonly frames: FrameRequester;
}

/** Reports the canvas view to native (`canvas-ink-rect`): call `notify()` on every pan, zoom, scroll, resize and layout change; at most one report per animation frame and none when nothing changed. */
export class CanvasInkRectReporter {
  private handle: unknown = null;
  private destroyed = false;
  private last: CanvasInkRectMessage | null = null;

  constructor(private readonly options: CanvasInkRectReporterOptions) {}

  notify(): void {
    if (this.destroyed || this.handle !== null) return;
    this.handle = this.options.frames.request(() => {
      this.handle = null;
      this.flush();
    });
  }

  /** Re-send the current value (a reloaded page, or native asked). */
  resend(): void {
    this.last = null;
    this.notify();
  }

  private flush(): void {
    if (this.destroyed) return;
    const view = this.options.isActive() ? this.options.view() : null;
    const message = canvasInkRectMessage(view);
    const previous = this.last;
    const same = previous !== null && previous.visible === message.visible && (!message.visible || (view !== null && sameCanvasView(view, snapshotFromRect(previous))));
    if (same) return;
    this.last = message;
    this.options.report(message);
  }

  destroy(): void {
    this.destroyed = true;
    if (this.handle !== null) this.options.frames.cancel(this.handle);
    this.handle = null;
  }
}

const snapshotFromRect = (m: CanvasInkRectMessage): CanvasViewSnapshot => ({ left: m.x, top: m.y, width: m.width, height: m.height, pixelRatio: m.scale, tx: m.tx, ty: m.ty, zoom: m.zoom });

export interface NativeCanvasInkOptions {
  readonly tool: Pick<CanvasInkTool, 'commitNativeStroke'>;
  /** The tool host of the canvas controller (the `InteractionController`). */
  readonly host: () => ToolHost;
  /** The camera now. Null while the view is not usable: every stroke is then cancelled `gesture`. */
  readonly view: () => CanvasViewSnapshot | null;
  readonly send: (message: ToNativeMessage) => void;
  readonly frames: FrameRequester;
  /** Whether the dry layer has painted what was committed; the acknowledgement waits for it, and for two frames at least. */
  readonly isPainted?: () => boolean;
}

/** Frames the page waits after a commit before it acknowledges (PD-222: the first frame is before the frame that holds the pixels). */
export const NATIVE_ACK_FRAMES = 2;
/** The acknowledgement is sent after this many frames at the latest, painted or not (a canvas that cannot report painting must not keep the wet copy forever). */
export const NATIVE_ACK_MAX_FRAMES = 12;

export type NativeCanvasStrokeOutcome = { readonly ok: true } | { readonly ok: false; readonly reason: 'gesture' | 'limit' | 'read-only' | 'invalid' };

/** Takes `canvas-ink-stroke` messages. Never throws: every refusal is a `canvas-ink-cancel` with a closed reason. */
export class NativeCanvasInkReceiver {
  private readonly seen = new Set<string>();

  constructor(private readonly options: NativeCanvasInkOptions) {}

  receive(message: NativeCanvasStrokeMessage): NativeCanvasStrokeOutcome {
    const outcome = this.commit(message);
    if (!outcome.ok) this.options.send({ type: 'canvas-ink-cancel', strokeId: message.strokeId, reason: outcome.reason });
    else this.acknowledgeLater(message.strokeId);
    return outcome;
  }

  private commit(message: NativeCanvasStrokeMessage): NativeCanvasStrokeOutcome {
    // a stroke ID the page already committed is never committed twice (a resent frame)
    if (this.seen.has(message.strokeId)) return { ok: false, reason: 'invalid' };
    const current = this.options.view();
    if (current === null || !sameCanvasView(snapshotOf(message), current)) return { ok: false, reason: 'gesture' };
    let placed: PlacedStroke | null;
    try {
      placed = nativeCanvasStrokeToPlaced(message);
    } catch {
      placed = null;
    }
    if (placed === null) return { ok: false, reason: 'invalid' };
    let result: ReturnType<NativeCanvasInkOptions['tool']['commitNativeStroke']>;
    try {
      result = this.options.tool.commitNativeStroke(this.options.host(), placed);
    } catch {
      return { ok: false, reason: 'invalid' };
    }
    if (!result.ok) return result;
    this.seen.add(message.strokeId);
    if (this.seen.size > 256) this.seen.delete(this.seen.values().next().value as string);
    return { ok: true };
  }

  private acknowledgeLater(strokeId: string): void {
    let frames = 0;
    let painted = 0;
    const step = (): void => {
      frames++;
      painted = this.options.isPainted === undefined || this.options.isPainted() ? painted + 1 : 0;
      if (painted >= NATIVE_ACK_FRAMES || frames >= NATIVE_ACK_MAX_FRAMES) this.options.send({ type: 'canvas-ink-ack', strokeId });
      else this.options.frames.request(step);
    };
    this.options.frames.request(step);
  }
}
