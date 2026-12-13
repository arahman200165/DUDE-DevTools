/**
 * `CanvasView`: the canvas renderer (PD-233). It mounts into a host element and owns three layers, bottom to top:
 *
 *  1. the tile canvas: ink, shapes, connectors, frames, images and the placeholders of small text and cards, drawn from cached 512 px tiles (`tile-cache.ts`), rasterised on an 8 ms budget nearest the
 *     centre first while a scaled copy of the previous frame stands in for tiles that are not ready;
 *  2. the DOM layer: text and card nodes under one world transform (`dom-layer.ts`), culled with `rbush` and capped near 260;
 *  3. the overlay canvas: the transient drag layer (the selection while it moves, drawn from cached `Path2D`s and excluded from the tiles, `transient-layer.ts`) and a host-supplied painter for
 *     selection and handles (Milestone 991 part B).
 *
 * The view observes the `CanvasStore` (local and remote changes alike) and invalidates, once, the tiles an element touched at its old and new bounds. It never writes to Yjs: a drag's commit and the
 * order of `commit, then endTransient()` are the caller's. Colours come from the injected `ThemeColors` provider (call `refreshColors()` when the theme changes), with no hex in this package.
 * Pan and zoom input only: wheel, ctrl-wheel pinch, two-finger touch, middle-button or space-drag; a pen never pans.
 */
import type { PointerDetail, PointerFrame } from '../interaction/types.js';
import { CanvasIndex, cullDetail } from '../spatial-index.js';
import { compareZ } from '../order.js';
import type { CanvasStore } from '../store.js';
import { unionBounds } from '../geometry.js';
import type { Bounds, CanvasElement, ChangeSet, Matrix, Vec } from '../types.js';
import { DEFAULT_RENDERERS, DOM_NODE_CAP, DomLayer, type DomLayerRenderers } from './dom-layer.js';
import { PathCache, defaultPathFactory, type ImageResolver, type PaintContext, type PaintEnv, type PathFactory, type ThemeColors } from './element-painters.js';
import { GestureTracker, type PointerKind, type PointerSample } from './gestures.js';
import {
  MAX_TILES,
  SurfacePool,
  TILE_BUDGET_MS,
  TILE_SIZE,
  TileCache,
  planTiles,
  runWithinBudget,
  tileDestination,
  tileLevel,
  tileWorldSize,
  tilesForBounds,
  type TileSurface,
  type TileSurfaceFactory,
} from './tile-cache.js';
import { rasterTile } from './tile-renderer.js';
import { TransientLayer } from './transient-layer.js';
import {
  applyWheel,
  clampZoom,
  fitToContent,
  panBy,
  screenToWorld,
  startFling,
  stepFling,
  visibleBounds,
  wheelGesture,
  worldToScreen,
  zoomAbout,
  zoomTo,
  type Camera,
  type FitOptions,
  type Fling,
  type Size,
} from './viewport.js';

/** What the view draws on the overlay after the transient layer: selection boxes and handles (Milestone 991 part B). Coordinates: `cam` maps world units to CSS pixels, `dpr` scales to the canvas. */
export type OverlayPainter = (ctx: PaintContext, cam: Camera, dpr: number, size: Size) => void;

/**
 * What the view hands pointer and key input to after pan and pinch have had their turn (the interaction controller of Milestone 991 part B, bound by `attachInteraction`). `pointer` returns true
 * when it took the sample (the view captures the pointer and prevents the default); `cancel` abandons a gesture in flight (a second finger arrived, so it is a pinch); `key` returns true when the
 * key was the canvas's. Key events from a text editor or a form field never reach it.
 */
export interface ViewInteraction {
  pointer(sample: PointerSample): boolean;
  cancel(): void;
  key(event: KeyboardEvent): boolean;
}

export interface FrameStats {
  tilesDrawn: number;
  tilesRastered: number;
  tilesMissing: number;
  /** Elements painted into tiles this frame. */
  elementsDrawn: number;
  domNodes: number;
  rasterMs: number;
  /** Elements drawn by the transient layer this frame. */
  transientDrawn: number;
}

/** The browser facilities the view uses, replaceable so a spec (or a worker host) can drive it without a real window. */
export interface CanvasViewPorts {
  requestFrame(cb: (time: number) => void): number;
  cancelFrame(id: number): void;
  now(): number;
  devicePixelRatio(): number;
  prefersReducedMotion(): boolean;
  observeResize(el: HTMLElement, cb: () => void): () => void;
}

export interface CanvasViewOptions {
  store: CanvasStore;
  /** The theme colours; read at mount and again on `refreshColors()`. */
  colors: () => ThemeColors;
  /** A bitmap for an image element's SHA-256, or `undefined` while it loads (then call `invalidateImages()` when it arrives). */
  images?: ImageResolver;
  /** How text and cards fill their DOM nodes (default: plain text and a plain card). */
  domRenderers?: DomLayerRenderers;
  /** Creates a tile's surface (default: an `OffscreenCanvas`, else an `HTMLCanvasElement`). */
  surfaces?: TileSurfaceFactory;
  paths?: PathFactory;
  ports?: Partial<CanvasViewPorts>;
  maxTiles?: number;
  tileBudgetMs?: number;
  maxDomNodes?: number;
  /** One finger pans (a read-only canvas). Default false. A function is asked at each touch-down (the ink tool's palm rejection: false while a pen is down or hovering). */
  oneFingerPan?: boolean | (() => boolean);
  /** Pan, zoom and pinch input handlers (default true; a host that does its own turns them off). */
  input?: boolean;
}

function defaultPorts(win: Window): CanvasViewPorts {
  return {
    requestFrame: (cb) => win.requestAnimationFrame(cb),
    cancelFrame: (id) => win.cancelAnimationFrame(id),
    now: () => win.performance.now(),
    devicePixelRatio: () => win.devicePixelRatio || 1,
    prefersReducedMotion: () => win.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
    observeResize: (el, cb) => {
      const Observer = (win as unknown as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
      if (!Observer) return () => undefined;
      const o = new Observer(() => cb());
      o.observe(el);
      return () => o.disconnect();
    },
  };
}

/** A tile surface on an `OffscreenCanvas` where there is one, else on a detached `<canvas>`. */
export function defaultSurfaceFactory(doc: Document): TileSurfaceFactory {
  const Offscreen = (globalThis as unknown as { OffscreenCanvas?: new (w: number, h: number) => OffscreenCanvas }).OffscreenCanvas;
  return (width, height) => {
    const canvas: OffscreenCanvas | HTMLCanvasElement = Offscreen ? new Offscreen(width, height) : Object.assign(doc.createElement('canvas'), { width, height });
    let ctx: PaintContext | undefined;
    return {
      width,
      height,
      source: canvas,
      context: () => (ctx ??= canvas.getContext('2d') as unknown as PaintContext),
    };
  };
}

export class CanvasView {
  readonly store: CanvasStore;
  readonly index: CanvasIndex;
  readonly stats: FrameStats = { tilesDrawn: 0, tilesRastered: 0, tilesMissing: 0, elementsDrawn: 0, domNodes: 0, rasterMs: 0, transientDrawn: 0 };

  private readonly options: CanvasViewOptions;
  private readonly cache: TileCache<TileSurface>;
  private readonly pool: SurfacePool;
  private readonly paths: PathCache;
  private readonly transient = new TransientLayer();
  private readonly gestures: GestureTracker;
  private readonly cameraListeners = new Set<(cam: Camera) => void>();
  private readonly boundsById = new Map<string, Bounds>();
  private readonly domIds = new Set<string>();
  private readonly connectorIds = new Set<string>();
  private readonly offChange: () => void;

  private ports!: CanvasViewPorts;
  private host: HTMLElement | null = null;
  private root: HTMLElement | null = null;
  private tileCanvas: HTMLCanvasElement | null = null;
  private tileCtx: PaintContext | null = null;
  private overlayCanvas: HTMLCanvasElement | null = null;
  private overlayCtx: PaintContext | null = null;
  private dom: DomLayer | null = null;
  private prev: TileSurface | null = null;
  private prevCam: Camera | null = null;
  private stopObserving: (() => void) | null = null;
  private teardownInput: (() => void) | null = null;

  private cam: Camera = { tx: 0, ty: 0, zoom: 1 };
  private size: Size = { width: 0, height: 0 };
  private dpr = 1;
  private colors!: ThemeColors;
  private overlayPainter: OverlayPainter | null = null;
  private interaction: ViewInteraction | null = null;
  private fling: Fling | null = null;
  private frameNo = 0;
  private frameHandle: number | null = null;
  private lastTick = 0;
  private lastCamKey = '';
  private viewDirty = true;
  private contentDirty = true;
  private overlayDirty = true;
  private domDirty = true;
  private pendingTiles = false;
  private destroyed = false;

  constructor(options: CanvasViewOptions) {
    this.options = options;
    this.store = options.store;
    this.cache = new TileCache<TileSurface>({ maxTiles: options.maxTiles ?? MAX_TILES, release: (s) => this.pool.release(s) });
    this.pool = new SurfacePool((w, h) => this.surfaceFactory()(w, h));
    this.paths = new PathCache(options.paths ?? defaultPathFactory);
    this.gestures = new GestureTracker({ oneFingerPan: options.oneFingerPan ?? false });
    // The index subscribes first, so by the time this view's own listener runs the index already holds the new bounds.
    this.index = new CanvasIndex(this.store);
    for (const el of this.store.list()) this.track(el);
    this.offChange = this.store.onChange((c) => this.onStoreChange(c));
  }

  private factory: TileSurfaceFactory | null = null;
  private surfaceFactory(): TileSurfaceFactory {
    if (this.factory) return this.factory;
    const doc = this.host?.ownerDocument ?? (globalThis as unknown as { document: Document }).document;
    return (this.factory = this.options.surfaces ?? defaultSurfaceFactory(doc));
  }

  // ---------------------------------------------------------------------------------------------------- mounting

  /** Attach to `host`: builds the layers, starts observing the host's size and installs the pan and zoom input. */
  mount(host: HTMLElement): void {
    if (this.host) throw new Error('canvas view: already mounted');
    const doc = host.ownerDocument;
    const win = doc.defaultView as Window;
    this.host = host;
    this.ports = { ...defaultPorts(win), ...this.options.ports };
    this.colors = this.options.colors();
    this.dpr = this.ports.devicePixelRatio();
    const root = doc.createElement('div');
    root.setAttribute('data-canvas-view', '');
    root.tabIndex = 0;
    Object.assign(root.style, { position: 'relative', overflow: 'hidden', width: '100%', height: '100%', touchAction: 'none', contain: 'strict', background: this.colors.bg, outline: 'none' });
    const layer = (z: string): HTMLCanvasElement => {
      const c = doc.createElement('canvas');
      Object.assign(c.style, { position: 'absolute', left: '0', top: '0', zIndex: z, pointerEvents: 'none' });
      return c;
    };
    this.tileCanvas = layer('1');
    this.overlayCanvas = layer('3');
    this.dom = new DomLayer(doc, this.options.domRenderers ?? DEFAULT_RENDERERS);
    this.dom.element.style.zIndex = '2';
    root.append(this.tileCanvas, this.dom.element, this.overlayCanvas);
    host.appendChild(root);
    this.root = root;
    this.tileCtx = this.tileCanvas.getContext('2d') as unknown as PaintContext;
    this.overlayCtx = this.overlayCanvas.getContext('2d') as unknown as PaintContext;
    this.stopObserving = this.ports.observeResize(host, () => this.measure());
    if (this.options.input !== false) this.installInput(root);
    this.measure();
  }

  /** Detach and free everything: observers, listeners, the tile cache and the store subscription. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.frameHandle !== null) this.ports.cancelFrame(this.frameHandle);
    this.stopObserving?.();
    this.teardownInput?.();
    this.offChange();
    this.index.dispose();
    this.cache.clear();
    this.dom?.destroy();
    this.root?.remove();
    this.cameraListeners.clear();
    this.interaction = null;
    this.overlayPainter = null;
    this.host = null;
  }

  /** The view's root element (focusable; the host puts its accessibility attributes on it), or `null` before `mount`. */
  get element(): HTMLElement | null {
    return this.root;
  }

  /** One finger pans (the PD-221 finger toggle, or a read-only canvas); off, one finger is left to the tools. Two fingers always pan and pinch. */
  setOneFingerPan(on: boolean | (() => boolean)): void {
    this.gestures.setOneFingerPan(on);
  }

  /** Where pointer and key input goes after pan and zoom took what is theirs. `null` leaves the view a pan and zoom viewer. */
  setInteraction(interaction: ViewInteraction | null): void {
    this.interaction = interaction;
  }

  /** The pointer cursor of the view (a tool or a handle under the pointer); empty or `default` restores the browser's. Space-drag panning keeps its grab cursor. */
  setCursor(cursor: string): void {
    if (this.root && !this.gestures.spaceHeld) this.root.style.cursor = cursor === 'default' ? '' : cursor;
  }

  /** The host's size (or a size the host gives, for a host with no layout): sets the canvases and redraws. */
  resize(width: number, height: number, dpr: number = this.dpr): void {
    if (!this.root || !this.tileCanvas || !this.overlayCanvas) return;
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    const sameSize = w === this.size.width && h === this.size.height;
    if (sameSize && dpr === this.dpr && this.tileCanvas.width > 0) return;
    this.size = { width: w, height: h };
    if (dpr !== this.dpr) this.cache.clear();
    this.dpr = dpr;
    const pw = Math.max(1, Math.round(w * dpr));
    const ph = Math.max(1, Math.round(h * dpr));
    for (const c of [this.tileCanvas, this.overlayCanvas]) {
      c.width = pw;
      c.height = ph;
      c.style.width = `${w}px`;
      c.style.height = `${h}px`;
    }
    this.prev = null;
    this.prevCam = null;
    this.viewDirty = true;
    this.overlayDirty = true;
    this.domDirty = true;
    this.requestRender();
  }

  private measure(): void {
    if (!this.host) return;
    const rect = this.host.getBoundingClientRect();
    this.resize(rect.width || this.host.clientWidth, rect.height || this.host.clientHeight, this.ports.devicePixelRatio());
  }

  // ---------------------------------------------------------------------------------------------------- camera

  get camera(): Readonly<Camera> {
    return this.cam;
  }

  /** The theme colours the view paints with (the overlay painter reads them). */
  themeColors(): ThemeColors {
    return this.colors;
  }

  get viewSize(): Readonly<Size> {
    return this.size;
  }

  get pixelRatio(): number {
    return this.dpr;
  }

  setCamera(cam: Camera): void {
    const next: Camera = { tx: Number.isFinite(cam.tx) ? cam.tx : 0, ty: Number.isFinite(cam.ty) ? cam.ty : 0, zoom: clampZoom(cam.zoom) };
    if (next.tx === this.cam.tx && next.ty === this.cam.ty && next.zoom === this.cam.zoom) return;
    this.cam = next;
    for (const l of [...this.cameraListeners]) l(next);
    this.requestRender();
  }

  panBy(dx: number, dy: number): void {
    this.setCamera(panBy(this.cam, dx, dy));
  }

  zoomAbout(cx: number, cy: number, factor: number): void {
    this.setCamera(zoomAbout(this.cam, cx, cy, factor));
  }

  zoomTo(zoom: number, cx: number = this.size.width / 2, cy: number = this.size.height / 2): void {
    this.setCamera(zoomTo(this.cam, cx, cy, zoom));
  }

  /** Zoom about the centre of the view by `factor` (the keyboard's + and -). */
  zoomStep(factor: number): void {
    this.zoomAbout(this.size.width / 2, this.size.height / 2, factor);
  }

  /**
   * Pan, without changing the zoom, just far enough to show `bounds` with a margin (keyboard focus moved to an element out of view). Bounds larger than the view show their top left.
   * Never animated, so it needs no reduced-motion variant.
   */
  reveal(bounds: Bounds, marginPx = 48): void {
    this.stopFling();
    const { tx, ty, zoom } = this.cam;
    const axis = (lo: number, hi: number, t: number, extent: number): number => {
      const from = lo * zoom + t;
      const to = hi * zoom + t;
      if (to - from > extent - 2 * marginPx || from < marginPx) return marginPx - from;
      return to > extent - marginPx ? extent - marginPx - to : 0;
    };
    const dx = axis(bounds.x0, bounds.x1, tx, this.size.width);
    const dy = axis(bounds.y0, bounds.y1, ty, this.size.height);
    if (dx !== 0 || dy !== 0) this.panBy(dx, dy);
  }

  /** The union of every element's bounds, or `undefined` for an empty canvas. */
  contentBounds(): Bounds | undefined {
    return unionBounds(Array.from(this.boundsById.values()));
  }

  /** Show all the content, centred (an empty canvas shows its origin at the centre). */
  fit(opt?: FitOptions): void {
    this.stopFling();
    this.setCamera(fitToContent(this.contentBounds(), this.size, opt));
  }

  /** Centre and zoom on `bounds` (a search result's element, Milestone 994): the whole box in view with `padding`, zooming in at most to `maxZoom` (default 1). Never animated. */
  fitBounds(bounds: Bounds, opt?: FitOptions): void {
    this.stopFling();
    this.setCamera(fitToContent(bounds, this.size, opt));
  }

  screenToWorld(sx: number, sy: number): Vec {
    return screenToWorld(this.cam, sx, sy);
  }

  worldToScreen(x: number, y: number): Vec {
    return worldToScreen(this.cam, x, y);
  }

  visibleBounds(): Bounds {
    return visibleBounds(this.cam, this.size);
  }

  /** Listen for camera changes (pan, zoom, fit, fling). Returns the unsubscribe function. */
  onCameraChange(listener: (cam: Camera) => void): () => void {
    this.cameraListeners.add(listener);
    return () => this.cameraListeners.delete(listener);
  }

  /** Start a fling at this velocity (pixels per second) unless the user prefers reduced motion. */
  flingFrom(v: Fling): void {
    this.fling = startFling(v, { disabled: this.ports?.prefersReducedMotion() ?? false });
    if (this.fling) this.requestRender();
  }

  stopFling(): void {
    this.fling = null;
  }

  get flinging(): boolean {
    return this.fling !== null;
  }

  // ---------------------------------------------------------------------------------------------------- appearance and content

  /** The theme changed (`AppearanceService.revision()` ticked): read the colours again and redraw everything. */
  refreshColors(): void {
    this.colors = this.options.colors();
    if (this.root) this.root.style.background = this.colors.bg;
    this.invalidateAll();
    this.dom?.markAllDirty();
    this.domDirty = true;
    this.overlayDirty = true;
    this.requestRender();
  }

  /** Forget every tile (a colour or scale assumption changed). */
  invalidateAll(): void {
    this.cache.clear();
    this.contentDirty = true;
    this.requestRender();
  }

  /** The bitmap of an image arrived (all images, or just this SHA-256): redraw the tiles that show them. */
  invalidateImages(sha?: string): void {
    for (const el of this.store.list()) {
      if (el.kind !== 'image') continue;
      if (sha !== undefined && (el.data as Record<string, unknown> | undefined)?.sha !== sha) continue;
      const b = this.boundsById.get(el.id);
      if (b) this.invalidateBounds(b);
    }
  }

  /** Rebuild the DOM nodes of these elements from the store on the next frame (a text editor closed and its node must show the static content again). */
  markDomDirty(ids: Iterable<string>): void {
    this.dom?.markDirty(ids);
    this.domDirty = true;
    this.requestRender();
  }

  /** The host reports an edit to the overlay (a selection changed): redraw it. */
  invalidateOverlay(): void {
    this.overlayDirty = true;
    this.requestRender();
  }

  setOverlayPainter(painter: OverlayPainter | null): void {
    this.overlayPainter = painter;
    this.invalidateOverlay();
  }

  /** The DOM node of a text or card element, when it is mounted (Milestone 991 part B mounts its editor into it). */
  domNode(id: string): HTMLElement | undefined {
    return this.dom?.nodeFor(id);
  }

  private invalidateBounds(b: Bounds): void {
    this.cache.invalidate(b);
    this.contentDirty = true;
  }

  private track(el: CanvasElement): void {
    if (el.kind === 'text' || el.kind === 'card') this.domIds.add(el.id);
    else this.domIds.delete(el.id);
    if (el.kind === 'connector') this.connectorIds.add(el.id);
    else this.connectorIds.delete(el.id);
    const b = this.index.boundsOf(el.id);
    if (b) this.boundsById.set(el.id, b);
    else this.boundsById.delete(el.id);
  }

  private onStoreChange(c: ChangeSet): void {
    if (this.destroyed) return;
    const touched = new Set<string>([...c.added, ...c.updated, ...c.removed]);
    for (const id of touched) {
      const old = this.boundsById.get(id);
      if (old) this.invalidateBounds(old);
      const el = this.store.get(id);
      if (!el) {
        this.boundsById.delete(id);
        this.domIds.delete(id);
        this.connectorIds.delete(id);
        continue;
      }
      this.track(el);
      const now = this.boundsById.get(id);
      if (now) this.invalidateBounds(now);
    }
    // A connector follows its targets without being in the change set: re-read the ends of the others.
    for (const id of this.connectorIds) {
      if (touched.has(id)) continue;
      const now = this.index.boundsOf(id);
      const old = this.boundsById.get(id);
      if (now && old && now.x0 === old.x0 && now.y0 === old.y0 && now.x1 === old.x1 && now.y1 === old.y1) continue;
      if (old) this.invalidateBounds(old);
      if (now) {
        this.invalidateBounds(now);
        this.boundsById.set(id, now);
      }
    }
    this.dom?.markDirty(touched);
    this.domDirty = true;
    if (this.transient.isActive) {
      this.transient.refresh(this.store);
      this.overlayDirty = true;
    }
    this.requestRender();
  }

  // ---------------------------------------------------------------------------------------------------- transient drag layer

  /**
   * Start a drag, resize or rotate of `ids`: they leave the tiles (those tiles are re-rasterised once, without them) and are drawn on the overlay from their cached paths under the transform
   * set with `setTransientTransform`. Bound connectors follow. The view writes nothing: commit to the store yourself, then call `endTransient()`.
   */
  beginTransient(ids: Iterable<string>): void {
    if (this.transient.isActive) this.endTransient();
    const excluded = this.transient.begin(this.store, ids);
    for (const id of excluded) {
      const b = this.boundsById.get(id);
      if (b) this.invalidateBounds(b);
    }
    this.overlayDirty = true;
    this.domDirty = true;
    this.requestRender();
  }

  /** The matrix applied after each moving element's own transform (world units). Costs one overlay repaint: no tile is touched. */
  setTransientTransform(matrix: Readonly<Matrix>): void {
    if (!this.transient.isActive) return;
    this.transient.setMatrix(matrix);
    this.overlayDirty = true;
    this.domDirty = true;
    this.requestRender();
  }

  /**
   * End the drag after the caller committed the final transform to the store (or abandoned it): the tiles under the elements are invalidated once and the elements stay on the overlay,
   * at their committed place, until the tiles are rasterised again, so nothing blinks.
   */
  endTransient(): void {
    if (!this.transient.isActive) return;
    const ids = [...this.transient.excluded, ...this.transient.moving];
    this.transient.settle(this.store);
    for (const id of ids) {
      const b = this.index.boundsOf(id) ?? this.boundsById.get(id);
      if (b) this.invalidateBounds(b);
    }
    this.overlayDirty = true;
    this.domDirty = true;
    this.requestRender();
  }

  get transientActive(): boolean {
    return this.transient.isActive;
  }

  /** The IDs the tiles are skipping right now (the moving selection and its connectors). */
  get excludedFromTiles(): ReadonlySet<string> {
    return this.transient.excluded;
  }

  // ---------------------------------------------------------------------------------------------------- frames

  get tileCount(): number {
    return this.cache.size;
  }

  get hasPendingTiles(): boolean {
    return this.pendingTiles;
  }

  get domNodeCount(): number {
    return this.dom?.size ?? 0;
  }

  /** Ask for a frame (one `requestAnimationFrame` at a time). */
  requestRender(): void {
    if (this.destroyed || !this.root || this.frameHandle !== null) return;
    this.frameHandle = this.ports.requestFrame((t) => this.tick(t));
  }

  private tick(time: number): void {
    this.frameHandle = null;
    if (this.destroyed) return;
    const dt = this.lastTick === 0 ? 16 : Math.min(100, time - this.lastTick);
    this.lastTick = time;
    this.step(dt);
    if (this.fling || this.pendingTiles) this.requestRender();
    else this.lastTick = 0;
  }

  /** Advance by `dtMs`: one step of a running fling, then a frame. A host with its own frame loop (the benchmark) calls this instead of waiting for `requestAnimationFrame`. Returns true when it drew. */
  step(dtMs: number): boolean {
    if (this.fling) {
      const s = stepFling(this.fling, dtMs);
      this.fling = s.fling;
      this.setCamera(panBy(this.cam, s.dx, s.dy));
    }
    return this.renderFrame();
  }

  private overlayEnv(): PaintEnv {
    return { colors: this.colors, lookup: this.store.lookup, paths: this.paths, ...(this.options.images ? { images: this.options.images } : {}) };
  }

  /** Render one frame if anything changed. Returns true when it drew. A benchmark or a host with its own loop calls this directly. */
  renderFrame(): boolean {
    if (this.destroyed || !this.tileCanvas || !this.tileCtx || !this.overlayCtx || this.size.width === 0) return false;
    this.frameNo++;
    const cam = this.cam;
    const key = `${cam.tx}|${cam.ty}|${cam.zoom}`;
    if (key !== this.lastCamKey) {
      this.lastCamKey = key;
      this.viewDirty = true;
    }
    const movingNow = this.transient.isActive && !this.transient.isSettling;
    if (!this.viewDirty && !this.contentDirty && !this.pendingTiles && !this.overlayDirty && !this.domDirty && !movingNow) return false;
    const st = this.stats;
    st.tilesDrawn = 0;
    st.tilesRastered = 0;
    st.tilesMissing = 0;
    st.elementsDrawn = 0;
    st.rasterMs = 0;
    st.transientDrawn = 0;
    const vis = visibleBounds(cam, this.size);
    let tilesSettled = true;
    if (this.viewDirty || this.contentDirty || this.pendingTiles) tilesSettled = this.drawTiles(vis);
    if (this.viewDirty || this.contentDirty || this.domDirty || movingNow) this.syncDom(vis);
    if (this.viewDirty || this.overlayDirty || movingNow || this.transient.isSettling) this.drawOverlay(vis);
    if (this.transient.isSettling && tilesSettled) {
      this.transient.end();
      this.drawOverlay(vis);
      this.syncDom(vis);
    }
    this.viewDirty = false;
    this.contentDirty = false;
    this.overlayDirty = false;
    this.domDirty = false;
    return true;
  }

  private drawTiles(vis: Bounds): boolean {
    const ctx = this.tileCtx!;
    const cam = this.cam;
    const dpr = this.dpr;
    const L = tileLevel(cam.zoom, dpr);
    const tw = tileWorldSize(L);
    const needed = tilesForBounds(L, vis);
    const plan = planTiles(needed, (k) => this.cache.has(k), { ci: (vis.x0 + vis.x1) / 2 / tw, cj: (vis.y0 + vis.y1) / 2 / tw });
    const st = this.stats;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.tileCanvas!.width, this.tileCanvas!.height);
    if (plan.missing.length > 0 && this.prev && this.prevCam) {
      // The previous frame, scaled and shifted, stands in for tiles that are not ready: blurry for a moment, never a hole.
      const pv = this.prevCam;
      const k = cam.zoom / pv.zoom;
      ctx.drawImage(this.prev.source, (cam.tx - pv.tx * k) * dpr, (cam.ty - pv.ty * k) * dpr, this.prev.width * k, this.prev.height * k);
      for (const t of plan.present) {
        const d = tileDestination(t, cam, dpr);
        ctx.clearRect(d.x, d.y, d.w, d.h);
      }
    }
    for (const t of plan.present) {
      const entry = this.cache.get(`${t.L}:${t.i}:${t.j}`, this.frameNo);
      if (!entry) continue;
      const d = tileDestination(t, cam, dpr);
      ctx.drawImage(entry.surface.source, 0, 0, TILE_SIZE, TILE_SIZE, d.x, d.y, d.w, d.h);
      st.tilesDrawn++;
    }
    if (plan.missing.length > 0) {
      const env = this.overlayEnv();
      const exclude = this.transient.excluded;
      const t0 = this.ports.now();
      const made = runWithinBudget(
        plan.missing,
        (t) => {
          const surface = this.pool.acquire();
          this.cache.put(t, surface, this.frameNo);
          const r = rasterTile(surface, t, this.index, env, { dpr, exclude });
          st.elementsDrawn += r.drawn;
          const d = tileDestination(t, cam, dpr);
          ctx.clearRect(d.x, d.y, d.w, d.h);
          ctx.drawImage(surface.source, 0, 0, TILE_SIZE, TILE_SIZE, d.x, d.y, d.w, d.h);
          st.tilesDrawn++;
        },
        { budgetMs: this.options.tileBudgetMs ?? TILE_BUDGET_MS, now: () => this.ports.now() },
      );
      st.tilesRastered = made;
      st.tilesMissing = plan.missing.length - made;
      st.rasterMs = this.ports.now() - t0;
    }
    this.pendingTiles = st.tilesMissing > 0;
    // Keep this frame as the next frame's backdrop.
    if (!this.prev || this.prev.width !== this.tileCanvas!.width || this.prev.height !== this.tileCanvas!.height) this.prev = this.surfaceFactory()(this.tileCanvas!.width, this.tileCanvas!.height);
    const pctx = this.prev.context();
    pctx.setTransform(1, 0, 0, 1, 0, 0);
    pctx.clearRect(0, 0, this.prev.width, this.prev.height);
    pctx.drawImage(this.tileCanvas, 0, 0);
    this.prevCam = { ...cam };
    return !this.pendingTiles;
  }

  private syncDom(vis: Bounds): void {
    const dom = this.dom;
    if (!dom) return;
    dom.setCamera(this.cam);
    const margin = 64 / this.cam.zoom;
    const rect = { x0: vis.x0 - margin, y0: vis.y0 - margin, x1: vis.x1 + margin, y1: vis.y1 + margin };
    const candidates: { element: CanvasElement; bounds: Bounds }[] = [];
    for (const id of this.index.queryIds(rect)) {
      if (!this.domIds.has(id)) continue;
      const element = this.store.get(id);
      const bounds = this.index.boundsOf(id);
      if (element && bounds && cullDetail(element.kind, bounds, this.cam.zoom) === 'full') candidates.push({ element, bounds });
    }
    candidates.sort((a, b) => compareZ(a.element.z, a.element.id, b.element.z, b.element.id));
    const centre: Vec = [(vis.x0 + vis.x1) / 2, (vis.y0 + vis.y1) / 2];
    const moving = this.transient.isActive ? { ids: this.transient.moving, matrix: this.transient.matrix } : undefined;
    const result = dom.sync(candidates, centre, { colors: this.colors, store: this.store }, { cap: this.options.maxDomNodes ?? DOM_NODE_CAP, ...(moving ? { transient: moving } : {}) });
    this.stats.domNodes = result.mounted;
  }

  private drawOverlay(vis: Bounds): void {
    const ctx = this.overlayCtx!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.overlayCanvas!.width, this.overlayCanvas!.height);
    if (this.transient.isActive) this.stats.transientDrawn = this.transient.paint(ctx, this.cam, this.dpr, vis, (id) => this.index.boundsOf(id), this.overlayEnv());
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    this.overlayPainter?.(ctx, this.cam, this.dpr, this.size);
  }

  // ---------------------------------------------------------------------------------------------------- input

  /** Feed a pointer sample through the pan and pinch tracker (the DOM handlers call this; a host or a benchmark may too). Returns true when the sample was a pan or pinch. */
  pointer(sample: PointerSample): boolean {
    if (sample.type === 'down') this.stopFling();
    const out = this.gestures.handle(sample, this.cam);
    this.setCamera(out.camera);
    if (out.release) this.flingFrom(out.release);
    return out.consumed;
  }

  /** A wheel or trackpad event at the screen point `(x, y)`: ctrl zooms about it, anything else pans. */
  wheel(ev: { deltaX: number; deltaY: number; deltaMode: number; ctrlKey: boolean; shiftKey?: boolean }, x: number, y: number): void {
    this.stopFling();
    this.setCamera(applyWheel(this.cam, wheelGesture(ev, this.size.height), x, y));
  }

  setSpaceHeld(held: boolean): void {
    this.gestures.spaceHeld = held;
    if (this.root) this.root.style.cursor = held ? 'grab' : '';
  }

  private installInput(root: HTMLElement): void {
    const local = (e: { clientX: number; clientY: number }): Vec => {
      const r = root.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    const kindOf = (t: string): PointerKind => (t === 'pen' ? 'pen' : t === 'touch' ? 'touch' : 'mouse');
    const sampleOf = (type: PointerSample['type'], e: PointerEvent): PointerSample => {
      const [x, y] = local(e);
      return { type, id: e.pointerId, kind: kindOf(e.pointerType), x, y, button: e.button, buttons: e.buttons, time: e.timeStamp, shift: e.shiftKey, mod: e.ctrlKey || e.metaKey, alt: e.altKey, detail: pointerDetail(e, root) };
    };
    // a text editor (or any form field) inside the view owns its own pointer and key input
    const editable = (t: EventTarget | null): boolean => !!(t as Element | null)?.closest?.('[contenteditable=""], [contenteditable="true"], input, textarea, select');
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const [x, y] = local(e);
      this.wheel(e, x, y);
    };
    const capture = (e: PointerEvent): void => {
      e.preventDefault();
      try {
        root.setPointerCapture(e.pointerId);
      } catch {
        /* the pointer is gone already */
      }
    };
    const onDown = (e: PointerEvent): void => {
      if (editable(e.target)) return;
      if (e.pointerType !== 'pen') root.focus({ preventScroll: true });
      const sample = sampleOf('down', e);
      if (this.pointer(sample)) {
        this.interaction?.cancel(); // a second finger, a middle button or space-drag: not a tool gesture
        capture(e);
        return;
      }
      if (this.interaction?.pointer(sample)) capture(e);
    };
    const onMove = (e: PointerEvent): void => {
      const sample = sampleOf('move', e);
      if (this.pointer(sample)) {
        e.preventDefault();
        return;
      }
      if (this.interaction?.pointer(sample)) e.preventDefault();
    };
    const onUp = (e: PointerEvent): void => {
      const sample = sampleOf(e.type === 'pointercancel' ? 'cancel' : 'up', e);
      this.pointer(sample);
      this.interaction?.pointer(sample);
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (editable(e.target)) return;
      if (e.code === 'Space' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
        this.setSpaceHeld(true);
        e.preventDefault();
        return;
      }
      if (this.interaction?.key(e)) e.preventDefault();
    };
    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.code === 'Space') this.setSpaceHeld(false);
    };
    const onBlur = (): void => {
      this.setSpaceHeld(false);
      this.gestures.reset();
    };
    root.addEventListener('wheel', onWheel, { passive: false });
    root.addEventListener('pointerdown', onDown);
    root.addEventListener('pointermove', onMove);
    root.addEventListener('pointerup', onUp);
    root.addEventListener('pointercancel', onUp);
    root.addEventListener('keydown', onKeyDown);
    root.addEventListener('keyup', onKeyUp);
    root.addEventListener('blur', onBlur);
    this.teardownInput = () => {
      root.removeEventListener('wheel', onWheel);
      root.removeEventListener('pointerdown', onDown);
      root.removeEventListener('pointermove', onMove);
      root.removeEventListener('pointerup', onUp);
      root.removeEventListener('pointercancel', onUp);
      root.removeEventListener('keydown', onKeyDown);
      root.removeEventListener('keyup', onKeyUp);
      root.removeEventListener('blur', onBlur);
    };
  }
}

/**
 * The raw data of a pointer event for a pen tool (PD-221): pressure and tilt of the event, and lazily every event the browser coalesced into it and its predicted tail, in the view's CSS pixels.
 * The view's rect is read once per event and only when the tail is asked for; nothing is allocated for a tool that never asks.
 */
export function pointerDetail(e: PointerEvent, root: HTMLElement): PointerDetail {
  const frame = (ev: PointerEvent, left: number, top: number): PointerFrame => ({ x: ev.clientX - left, y: ev.clientY - top, pressure: ev.pressure, tiltX: ev.tiltX ?? 0, tiltY: ev.tiltY ?? 0, twist: ev.twist ?? 0, time: ev.timeStamp });
  const origin = (): { left: number; top: number } => {
    const r = root.getBoundingClientRect();
    return { left: r.left, top: r.top };
  };
  return {
    isPrimary: e.isPrimary,
    pressure: e.pressure,
    tiltX: e.tiltX ?? 0,
    tiltY: e.tiltY ?? 0,
    twist: e.twist ?? 0,
    coalesced: () => {
      const { left, top } = origin();
      const list = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
      return (list.length > 0 ? list : [e]).map((ev) => frame(ev, left, top));
    },
    predicted: () => {
      const { left, top } = origin();
      return (typeof e.getPredictedEvents === 'function' ? e.getPredictedEvents() : []).map((ev) => frame(ev, left, top));
    },
  };
}
