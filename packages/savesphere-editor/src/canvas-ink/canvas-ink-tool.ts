/**
 * The canvas ink tool (32-SS4, Milestone 992; PD-219, PD-221, PD-223, PD-233): a `CanvasTool` that writes ink elements onto the infinite canvas. It is registered with
 * `InteractionController.registerTool` and shares the note editor's engine rather than forking it: input classification and palm rejection (`decideInput`, `PenTracker`), the point mapping
 * (`inkPointFromSample`), the wet layer, the frame loop and the tool state (`InkToolState`) are the note editor's own; the stroke geometry, shape fit, erasers and lasso are `savesphere-ink`'s; the
 * rules that are not events (size by zoom, limits and their messages, the snap decision, erase and lasso plans) are `savesphere-canvas`'s `ink-tool-model`, where they are specified.
 *
 * Per gesture (PD-221): the wet stroke (coalesced events plus the browser's predicted tail) is drawn on a `desynchronized` overlay canvas from inside the pointer handler, never in a `requestAnimationFrame`;
 * a frame loop runs while the pen hovers or draws (and lingers a second) so the first frame after idle is not late. On pen-up the stroke is committed as ink element(s) in ONE `CanvasHistory` group
 * (a stroke over 12,000 points becomes several elements in that one transaction), and the wet stroke stays until the view's dry layer has painted it (`isPainted`), so the stroke is never absent.
 *
 * Coordinates: the controller hands this tool view-local screen pixels; points are stored in canvas units through the viewport (`ToolHost.world`), and the width of a stroke and the radius of an eraser are
 * toolbar widths in screen pixels divided by the zoom, so a stroke looks the width it was chosen at on the screen it was drawn on.
 *
 * Browser-only (it creates a canvas); the Android WebView bundle loads it in place of the native wet layer when the native one is absent.
 */
import {
  CONTINUE_IN_NEW_CANVAS,
  INK_TOOL_ID,
  ERASER_CANDIDATE_PAD,
  CANVAS_SNAP_HOLD_MS,
  decideShapeSnap,
  eraserRadiusForZoom,
  inkHitByEraser,
  inkInLasso,
  inkNoticeFor,
  inkStartRefusal,
  overlayTargetAt,
  pathBoundsPadded,
  planPartialErase,
  snapMoveThreshold,
  strokeSizeForZoom,
  type CanvasHistory,
  type CanvasTool,
  type InkNotice,
  type InteractionPointer,
  type PointerFrame,
  type ToolHost,
} from '@dude-devtools/savesphere-canvas';
import { drawInkPaths, parseInkColor, tessellateStroke, toHex6, type InkPath, type InkPoint, type PlacedStroke, type SnapResult, type Vec } from '@dude-devtools/savesphere-ink';
import { decideInput, effectiveTool, type InkToolName } from '../ink-authoring/classify.js';
import { inkPointFromSample, type ContainerFrame, type PointerSample } from '../ink-authoring/pointer-samples.js';
import { FrameLoop, windowScheduler, type InkScheduler } from '../ink-authoring/scheduler.js';
import type { InkToolState } from '../ink-authoring/tool-state.js';
import { WetLayer, createWetContext, type WetContext } from '../ink-authoring/wet-layer.js';

export { INK_TOOL_ID, CONTINUE_IN_NEW_CANVAS };

/** The message when a mouse or a finger presses with the ink tool and "Draw with finger or mouse" is off (PD-221). */
export const PEN_NEEDED_MESSAGE = 'Ink needs a pen. Turn on Finger edits to draw with a finger or mouse.';

/** After a commit the wet stroke is dropped once the dry layer has painted for this many consecutive frames, or after this long at the latest. */
export const WET_HANDOFF_FRAMES = 2;
export const WET_HANDOFF_MAX_MS = 200;

export interface InkCamera {
  readonly tx: number;
  readonly ty: number;
  readonly zoom: number;
}

export interface CanvasInkToolOptions {
  /** The element the wet canvas is appended to: the view's root (positioned, same box as the canvas layers). */
  container: HTMLElement;
  toolState: InkToolState;
  history: CanvasHistory;
  /** The current camera in view-local CSS pixels. */
  camera: () => InkCamera;
  /** What `auto` ink resolves to: the theme foreground as `#rrggbb`. */
  autoColor: () => string;
  /** The colour of the lasso loop and the eraser ring (a token colour, read each time). */
  accentColor: () => string;
  scheduler?: InkScheduler;
  pixelRatio?: () => number;
  /** Whether the dry layer has painted everything it is asked to (no missing tiles). Default: true after one frame. */
  isPainted?: () => boolean;
  /** Ask the view for a redraw (the committed stroke is drawn by its tile layer). */
  requestDraw?: () => void;
  /** A message for the user: a limit reached ("Continue in a new canvas"), or a pen is needed. */
  onNotice?: (notice: InkNotice) => void;
  /** CSS z-index of the wet canvas, above the view's overlay. */
  zIndex?: string;
}

interface DrawGesture {
  readonly mode: 'draw';
  readonly pointerId: number;
  readonly tool: 'pen' | 'highlighter';
  readonly brush: PlacedStroke['brush'];
  readonly size: number;
  readonly color: string;
  readonly hex: string;
  readonly opacity: number;
  readonly id: string;
  readonly startTime: number;
  readonly t0: number;
  readonly points: InkPoint[];
  readonly overlayOf: string | undefined;
  predicted: InkPoint[];
  anchor: Vec;
  anchorIndex: number;
  snapTimer: unknown;
  snapped: SnapResult | null;
  snapTried: boolean;
}
interface EraseGesture {
  readonly mode: 'erase';
  readonly pointerId: number;
  readonly partial: boolean;
  readonly radius: number;
  readonly closeStep: () => void;
  last: Vec | null;
}
interface LassoGesture {
  readonly mode: 'lasso';
  readonly pointerId: number;
  readonly world: Vec[];
  readonly screen: Vec[];
}
/** A gesture the tool took only to keep the pointer from doing anything else (a palm, a press at a limit). */
interface IgnoreGesture {
  readonly mode: 'ignore';
  readonly pointerId: number;
}
type Gesture = DrawGesture | EraseGesture | LassoGesture | IgnoreGesture;

const dist = (a: Vec, b: Vec): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

export class CanvasInkTool implements CanvasTool {
  readonly id = INK_TOOL_ID;
  readonly cursor = 'crosshair';
  readonly writes = true;
  readonly acceptsSecondary = true;

  private readonly scheduler: InkScheduler;
  private readonly wet: WetLayer;
  private readonly loop: FrameLoop;
  private gesture: Gesture | null = null;
  private wetClearPending = false;
  private paintedFrames = 0;
  private handoffAt = 0;
  private detachPen: (() => void) | null = null;
  private lastHost: ToolHost | null = null;
  private destroyed = false;

  constructor(private readonly options: CanvasInkToolOptions) {
    const view = options.container.ownerDocument.defaultView;
    this.scheduler = options.scheduler ?? windowScheduler(view as Window & typeof globalThis);
    this.wet = new WetLayer(options.container);
    this.loop = new FrameLoop(this.scheduler, () => this.onFrame());
    this.detachPen = options.toolState.penTracker.attach(options.container.ownerDocument);
    // a pen that touches the screen anywhere drops a touch stroke that began first: it was a palm
    options.toolState.penTracker.onPenDown(() => {
      const g = this.gesture;
      if (g?.mode === 'draw' && !this.isPenPointer(g)) this.cancelGesture();
    });
  }

  private penPointerIds = new Set<number>();
  private isPenPointer(g: DrawGesture): boolean {
    return this.penPointerIds.has(g.pointerId);
  }

  /** True while a gesture is in progress (specs and the page read it). */
  get active(): boolean {
    return this.gesture !== null;
  }

  // ----- CanvasTool ---------------------------------------------------------------------------------------------------------

  pointerDown(t: ToolHost, p: InteractionPointer): boolean {
    this.lastHost = t;
    const s = this.options.toolState.get();
    const tracker = this.options.toolState.penTracker;
    if (p.kind === 'pen') tracker.observe('down', p.id);
    const decision = decideInput({
      kind: p.kind,
      buttons: p.buttons,
      button: p.button,
      drawWithFingerOrMouse: s.drawWithFingerOrMouse,
      // the pen that is down right now is not "another pen": palm rejection is about touch while a pen is near
      penActive: p.kind === 'pen' ? false : tracker.isActive(),
      ...(p.detail ? { isPrimary: p.detail.isPrimary } : {}),
    });
    if (decision.action === 'page') {
      if (decision.reason === 'view-only') this.options.onNotice?.({ text: PEN_NEEDED_MESSAGE, continueInNewCanvas: false });
      return false;
    }
    if (decision.action === 'ignore') {
      this.gesture = { mode: 'ignore', pointerId: p.id };
      return true;
    }
    const tool: InkToolName = effectiveTool(s.tool, decision.modifiers);
    this.syncSize();
    if (p.kind === 'pen') this.penPointerIds.add(p.id);
    switch (tool) {
      case 'pen':
      case 'highlighter':
        return this.beginDraw(t, p, tool);
      case 'eraser':
      case 'partial-eraser':
        return this.beginErase(t, p, tool === 'partial-eraser');
      case 'lasso': {
        const w = t.world(p);
        this.gesture = { mode: 'lasso', pointerId: p.id, world: [w], screen: [[p.x, p.y]] };
        this.updateLoop();
        return true;
      }
    }
  }

  pointerMove(t: ToolHost, p: InteractionPointer): void {
    this.lastHost = t;
    const g = this.gesture;
    if (!g || g.pointerId !== p.id) return;
    switch (g.mode) {
      case 'draw':
        this.drawMove(t, g, p);
        break;
      case 'erase':
        this.eraseMove(t, g, p);
        break;
      case 'lasso': {
        const w = t.world(p);
        const last = g.world[g.world.length - 1]!;
        if (dist(w, last) * t.host.zoom() >= 2) {
          g.world.push(w);
          g.screen.push([p.x, p.y]);
          this.wet.clear();
          this.wet.loop(g.screen, this.options.accentColor());
        }
        break;
      }
      case 'ignore':
        break;
    }
  }

  pointerUp(t: ToolHost, p: InteractionPointer): void {
    this.lastHost = t;
    const g = this.gesture;
    if (!g || g.pointerId !== p.id) return;
    if (p.kind === 'pen') this.options.toolState.penTracker.observe('up', p.id);
    this.penPointerIds.delete(p.id);
    switch (g.mode) {
      case 'draw':
        this.finishDraw(t, g, p);
        break;
      case 'erase':
        this.eraseMove(t, g, p);
        g.closeStep();
        this.gesture = null;
        this.wet.clear();
        break;
      case 'lasso': {
        this.gesture = null;
        this.wet.clear();
        const loop = g.world;
        if (loop.length >= 3) {
          const b = pathBoundsPadded(loop, 0);
          const ids = inkInLasso(t.host.store, t.host.index.queryIds(b), loop);
          if (ids.length > 0) {
            t.select(ids);
            t.setTool('select');
          }
        }
        break;
      }
      case 'ignore':
        this.gesture = null;
        break;
    }
    this.updateLoop();
  }

  cancel(_t: ToolHost): void {
    this.cancelGesture();
  }

  hover(t: ToolHost, p: InteractionPointer): void {
    this.lastHost = t;
    if (p.kind === 'pen') this.options.toolState.penTracker.observe('hover', p.id);
    this.updateLoop();
  }

  /** Stop listening and remove the wet canvas. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.cancelGesture();
    this.loop.stop();
    this.detachPen?.();
    this.detachPen = null;
    this.wet.destroy();
  }

  // ----- helpers ------------------------------------------------------------------------------------------------------------

  private cancelGesture(): void {
    const g = this.gesture;
    this.gesture = null;
    if (g?.mode === 'draw') this.scheduler.clearTimeout(g.snapTimer);
    if (g?.mode === 'erase') g.closeStep();
    if (g) this.penPointerIds.delete(g.pointerId);
    this.wet.clear();
    this.wetClearPending = false;
    this.updateLoop();
  }

  private ratio = 1;
  private wetCtx: WetContext | null | undefined;

  private syncSize(): void {
    const c = this.options.container;
    const view = c.ownerDocument.defaultView;
    this.ratio = this.options.pixelRatio?.() ?? view?.devicePixelRatio ?? 1;
    this.wet.resize(c.clientWidth, c.clientHeight, this.ratio);
    const canvas = this.wet.canvas;
    // the wet canvas sits above the view's own layers (tiles, DOM, overlay), so a stroke being drawn is never under them
    if (canvas && this.options.zIndex !== undefined) canvas.style.zIndex = this.options.zIndex;
  }

  /** Fill stroke paths given in canvas units through the camera (`world`: canvas units to CSS pixels of the view), at the device pixel ratio. The same 2D context the wet layer draws with. */
  private paintWorld(paths: readonly InkPath[], world: readonly [number, number, number, number, number, number]): void {
    const canvas = this.wet.canvas;
    if (!canvas || paths.length === 0) return;
    if (this.wetCtx === undefined) this.wetCtx = createWetContext(canvas);
    const ctx = this.wetCtx;
    if (!ctx) return;
    const r = this.ratio;
    ctx.save();
    ctx.setTransform(world[0] * r, world[1] * r, world[2] * r, world[3] * r, world[4] * r, world[5] * r);
    drawInkPaths(ctx, paths);
    ctx.restore();
  }

  private updateLoop(): void {
    this.loop.setActive(this.gesture !== null || this.options.toolState.penTracker.isActive());
  }

  private onFrame(): void {
    if (this.destroyed) return;
    this.updateLoop();
    if (!this.wetClearPending) return;
    const painted = this.options.isPainted ? this.options.isPainted() : true;
    this.paintedFrames = painted ? this.paintedFrames + 1 : 0;
    if (this.paintedFrames >= WET_HANDOFF_FRAMES || this.scheduler.now() - this.handoffAt >= WET_HANDOFF_MAX_MS) {
      this.wetClearPending = false;
      this.paintedFrames = 0;
      this.wet.clear();
    } else this.loop.request();
  }

  private framesOf(p: InteractionPointer, which: 'coalesced' | 'predicted'): readonly PointerFrame[] {
    const d = p.detail;
    if (d) return which === 'coalesced' ? d.coalesced() : d.predicted();
    return which === 'coalesced' ? [{ x: p.x, y: p.y, pressure: 0.5, tiltX: 0, tiltY: 0, twist: 0, time: p.time }] : [];
  }

  private frameOf(t: ToolHost): ContainerFrame {
    return { left: 0, top: 0, scaleX: 1, scaleY: 1, map: (x, y) => t.world({ x, y }) };
  }

  private pointFor(t: ToolHost, g: DrawGesture, f: PointerFrame): InkPoint {
    const sample: PointerSample = { clientX: f.x, clientY: f.y, pressure: f.pressure, tiltX: f.tiltX, tiltY: f.tiltY, timeStamp: f.time };
    return inkPointFromSample(sample, this.frameOf(t), g.t0, g.points[g.points.length - 1]?.t ?? 0);
  }

  // ----- drawing ------------------------------------------------------------------------------------------------------------

  private beginDraw(t: ToolHost, p: InteractionPointer, tool: 'pen' | 'highlighter'): boolean {
    const store = t.host.store;
    const refusal = inkStartRefusal(store);
    if (refusal) {
      this.options.onNotice?.(refusal);
      this.gesture = { mode: 'ignore', pointerId: p.id };
      return true;
    }
    const s = this.options.toolState.get();
    const b = s[tool];
    const fill = parseInkColor(b.color, this.options.autoColor());
    const first = this.framesOf(p, 'coalesced')[0] ?? { x: p.x, y: p.y, pressure: 0.5, tiltX: 0, tiltY: 0, twist: 0, time: p.time };
    const world = t.world(p);
    const point = inkPointFromSample(
      { clientX: first.x, clientY: first.y, pressure: p.detail?.pressure ?? first.pressure, tiltX: first.tiltX, tiltY: first.tiltY, timeStamp: p.time },
      this.frameOf(t),
      p.time,
      0,
    );
    const g: DrawGesture = {
      mode: 'draw',
      pointerId: p.id,
      tool,
      brush: b.brush,
      size: strokeSizeForZoom(b.size, t.host.zoom()),
      color: b.color,
      hex: toHex6(fill),
      opacity: fill.a,
      id: t.newId(),
      startTime: this.scheduler.epochMs(),
      t0: p.time,
      points: [{ ...point, t: 0 }],
      overlayOf: overlayTargetAt(store, t.selection.list(), world),
      predicted: [],
      anchor: [point.x, point.y],
      anchorIndex: 0,
      snapTimer: null,
      snapped: null,
      snapTried: false,
    };
    this.wet.clear();
    this.wetClearPending = false;
    this.gesture = g;
    this.armSnap(t, g);
    this.paintWet(g);
    this.updateLoop();
    return true;
  }

  private drawMove(t: ToolHost, g: DrawGesture, p: InteractionPointer): void {
    if (g.snapped) return;
    for (const f of this.framesOf(p, 'coalesced')) {
      const pt = this.pointFor(t, g, f);
      const last = g.points[g.points.length - 1]!;
      if (pt.x !== last.x || pt.y !== last.y || pt.pressure !== last.pressure) g.points.push(pt);
    }
    g.predicted = this.framesOf(p, 'predicted').map((f) => this.pointFor(t, g, f));
    const last = g.points[g.points.length - 1]!;
    if (dist([last.x, last.y], g.anchor) > snapMoveThreshold(t.host.zoom())) {
      g.anchor = [last.x, last.y];
      g.anchorIndex = g.points.length - 1;
      g.snapTried = false;
      this.armSnap(t, g);
    }
    this.paintWet(g);
  }

  private armSnap(t: ToolHost, g: DrawGesture): void {
    this.scheduler.clearTimeout(g.snapTimer);
    g.snapTimer = null;
    if (!this.options.toolState.get().shapeSnapping) return;
    g.snapTimer = this.scheduler.setTimeout(() => this.trySnap(g), CANVAS_SNAP_HOLD_MS);
    void t;
  }

  /** The pen held still: fit the stroke so far (up to where the hold began) to a shape; freehand when the fit misses. */
  private trySnap(g: DrawGesture): void {
    g.snapTimer = null;
    if (this.gesture !== g || g.snapped || g.snapTried) return;
    g.snapTried = true;
    const result = decideShapeSnap(g.points, g.anchorIndex);
    if (!result) return;
    g.snapped = result;
    g.predicted = [];
    this.paintWet(g);
  }

  private worldMatrix(): [number, number, number, number, number, number] {
    const c = this.options.camera();
    return [c.zoom, 0, 0, c.zoom, c.tx, c.ty];
  }

  private paintWet(g: DrawGesture): void {
    const pts = g.snapped ? g.snapped.points : g.predicted.length > 0 ? g.points.concat(g.predicted) : g.points;
    const { outlines } = tessellateStroke({ brush: g.brush, size: g.size, points: pts });
    const path: InkPath = { id: g.id, outlines, color: g.hex, opacity: g.opacity, bounds: [0, 0, 0, 0] };
    this.wet.clear();
    this.paintWorld([path], this.worldMatrix());
  }

  private finishDraw(t: ToolHost, g: DrawGesture, p: InteractionPointer): void {
    this.scheduler.clearTimeout(g.snapTimer);
    this.gesture = null;
    if (!g.snapped) {
      for (const f of this.framesOf(p, 'coalesced')) {
        const pt = this.pointFor(t, g, f);
        const last = g.points[g.points.length - 1]!;
        if (pt.x !== last.x || pt.y !== last.y) g.points.push(pt);
      }
    }
    const stroke: PlacedStroke = {
      id: g.id,
      tool: g.tool,
      brush: g.brush,
      size: g.size,
      color: g.color,
      startTime: g.startTime,
      points: g.snapped ? g.snapped.points : g.points,
      ...(g.snapped ? { shape: g.snapped.shape } : {}),
    };
    const written = this.commitPlaced(t, stroke, g.overlayOf);
    if (written === undefined) {
      this.wet.clear();
      return;
    }
    // the dry layer draws the stroke on its next frame; the wet copy stays until then, so the stroke is never absent
    this.wetClearPending = true;
    this.paintedFrames = 0;
    this.handoffAt = this.scheduler.now();
    this.options.requestDraw?.();
    this.loop.request();
  }

  /**
   * The ONE commit path of an ink stroke on the canvas: `store.addInk` inside `ToolHost.commit` (one undo step; a stroke over 12,000 points becomes several elements in that step; a full canvas is
   * reported as the controller's notice and leaves nothing behind). The pointer path (`finishDraw`) and the Android wet layer (`commitNativeStroke`) both end here. Undefined when refused.
   */
  private commitPlaced(t: ToolHost, stroke: PlacedStroke, overlayOf: string | undefined): unknown {
    const store = t.host.store;
    return t.commit(() => store.addInk(stroke, overlayOf ? { overlayOf } : {}));
  }

  /**
   * A stroke the Android wet layer finished (Milestone 992 part B), already converted to canvas units by `nativeCanvasStrokeToPlaced`. It goes through the same refusals and the same commit as a pen stroke:
   * a canvas that cannot take another element or more ink is refused up front with the closed message, a read-only canvas is refused, a stroke that starts on the selected image is that image's overlay, and the
   * write is one undo step. `refused` carries the bridge cancel reason (`limit`, `read-only`, `invalid`); the notice for a limit has already been given.
   */
  commitNativeStroke(t: ToolHost, stroke: PlacedStroke): { ok: true } | { ok: false; reason: 'limit' | 'read-only' | 'invalid' } {
    if (this.destroyed) return { ok: false, reason: 'invalid' };
    if (!t.canWrite()) return { ok: false, reason: 'read-only' };
    const first = stroke.points[0];
    if (first === undefined) return { ok: false, reason: 'invalid' };
    const refusal = inkStartRefusal(t.host.store);
    if (refusal) {
      this.options.onNotice?.(refusal);
      return { ok: false, reason: 'limit' };
    }
    const overlayOf = overlayTargetAt(t.host.store, t.selection.list(), [first.x, first.y]);
    const written = this.commitPlaced(t, stroke, overlayOf);
    if (written === undefined) return { ok: false, reason: 'limit' };
    this.options.requestDraw?.();
    return { ok: true };
  }

  // ----- erasing ------------------------------------------------------------------------------------------------------------

  private beginErase(t: ToolHost, p: InteractionPointer, partial: boolean): boolean {
    const s = this.options.toolState.get();
    const g: EraseGesture = {
      mode: 'erase',
      pointerId: p.id,
      partial,
      radius: eraserRadiusForZoom(s.eraserRadius, t.host.zoom()),
      // every write of the gesture lands in one undo step, however many pointer events it takes
      closeStep: this.options.history.openStep(),
      last: null,
    };
    this.gesture = g;
    this.eraseMove(t, g, p);
    this.updateLoop();
    return true;
  }

  private eraseMove(t: ToolHost, g: EraseGesture, p: InteractionPointer): void {
    const store = t.host.store;
    const points: Vec[] = this.framesOf(p, 'coalesced').map((f) => t.world(f));
    if (points.length === 0) return;
    const path = g.last ? [g.last, ...points] : points;
    g.last = points[points.length - 1]!;
    const candidates = t.host.index.queryIds(pathBoundsPadded(path, g.radius + ERASER_CANDIDATE_PAD));
    const ids = inkHitByEraser(store, candidates, path, g.radius).filter((id) => store.has(id));
    if (ids.length > 0) {
      try {
        if (!g.partial) this.options.history.group(() => store.remove(ids));
        else {
          for (const id of ids) {
            const plan = planPartialErase(store, id, path, g.radius, () => t.newId());
            if (plan.kind === 'remove') this.options.history.group(() => store.remove([id]));
            else if (plan.kind === 'replace') {
              this.options.history.group(() => {
                store.remove([id]);
                store.addMany(plan.inits);
              });
            }
          }
        }
      } catch (e) {
        this.options.onNotice?.(inkNoticeFor(e));
      }
    }
    // the eraser ring follows the pointer (screen pixels)
    const ringR = this.options.toolState.get().eraserRadius;
    const ring: Vec[] = [];
    for (let i = 0; i <= 24; i++) ring.push([p.x + ringR * Math.cos((i / 24) * Math.PI * 2), p.y + ringR * Math.sin((i / 24) * Math.PI * 2)]);
    this.wet.clear();
    if (p.type !== 'up') this.wet.loop(ring, this.options.accentColor());
  }
}
