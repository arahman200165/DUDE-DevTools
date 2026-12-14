import { GRAPH_EDGE_KINDS, totalEdgeLength } from '@dude-devtools/savesphere';
import {
  extentOf, fitView, hitTestNode, lodPlan, nextEdgePxEstimate, panView, pinchStep, revealPoint, wheelFactor, zoomAt, type Point, type View,
} from './graph-canvas-geometry';
import type { RenderGraph } from './graph-model';

/**
 * The graph canvas (32-SS5, Milestone 1020; PD-251 as amended by spike 1005), ported from the spike's `GraphView`. One canvas, no per-node objects: typed arrays, viewport culling, edges drawn as ONE path per kind
 * (a derived-from link is dashed), nodes as one path and one fill per type, labels from zoom 1.2 (at most 120, one per coarse cell, none while a gesture runs). While the view changes it draws every n-th edge so
 * the drawn line length stays under the budget (`lodPlan`), and every edge at rest. Pan and zoom by drag, wheel and pinch; hit-testing (`hitTestNode`) drives hover, click to select and double click to open.
 *
 * It is a plain class: it owns no Angular state and runs a `requestAnimationFrame` loop only while something changed (a gesture, new positions, a color refresh) and stops when idle. Colors come from theme tokens
 * (`readGraphColors`) and are re-read by `refreshColors()`, which the host calls when `AppearanceService.revision()` changes. Nothing here animates (the layout settle is the host's, and it respects reduced motion).
 */
export interface GraphColors {
  bg: string;
  label: string;
  /** The halo behind a label so it reads on any edge and node color. */
  labelHalo: string;
  focus: string;
  selected: string;
  /** One color per edge kind (`GRAPH_EDGE_KINDS` order). */
  edges: string[];
  /** One color per node type (`GRAPH_TYPES` order, the cluster after them). */
  types: string[];
}

/** The theme token each node type and edge kind is drawn with. Only tokens: every one is defined for every theme, contrast mode and palette set. */
export const TYPE_TOKENS: readonly string[] = [
  '--color-accent', // note
  '--color-cat-documents', // file
  '--color-cat-web', // bookmark
  '--color-cat-developer', // canvas
  '--color-success', // task
  '--color-cat-date-time', // journal
  '--color-warning', // flashcard
  '--color-cat-encoding', // person
  '--color-info', // event
  '--color-text-muted', // cluster
];
export const EDGE_TOKENS: Readonly<Record<(typeof GRAPH_EDGE_KINDS)[number], string>> = {
  wikilink: '--color-text-muted', related: '--color-accent', source: '--color-info', 'conflict-of': '--color-warning', 'derived-from': '--color-cat-text', property: '--color-cat-data',
};

export function readGraphColors(root: HTMLElement = document.documentElement): GraphColors {
  const styles = getComputedStyle(root);
  const read = (name: string): string => styles.getPropertyValue(name).trim() || 'CanvasText';
  return {
    bg: read('--color-bg'), label: read('--color-text'), labelHalo: read('--color-bg'), focus: read('--color-text'), selected: read('--color-accent'),
    edges: GRAPH_EDGE_KINDS.map((kind) => read(EDGE_TOKENS[kind])), types: TYPE_TOKENS.map(read),
  };
}

export interface GraphCanvasHost {
  onHover(index: number): void;
  onSelect(index: number): void;
  onOpen(index: number): void;
  /** The owner moved the camera (a gesture or a zoom button), so a settle no longer re-fits. */
  onUserMoved?(): void;
}

export interface GraphCanvasDeps {
  raf?: (callback: () => void) => number;
  caf?: (handle: number) => void;
  readColors?: () => GraphColors;
}

/** The browser's frame callback; a timer where there is none (a test DOM). */
const defaultRaf = (callback: () => void): number => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(callback) : (setTimeout(callback, 16) as unknown as number));
const defaultCaf = (handle: number): void => (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame(handle) : clearTimeout(handle as unknown as ReturnType<typeof setTimeout>));

const GESTURE_IDLE_MS = 140;
const DRAG_SLOP_PX = 4;
const EDGE_MARGIN_PX = 40;
const FAR_ZOOM = 0.35;

export class GraphCanvas {
  private readonly ctx: CanvasRenderingContext2D | null;
  private graph: RenderGraph | null = null;
  private positions = new Float32Array(0);
  private colors: GraphColors;
  private view: View = { k: 1, tx: 0, ty: 0 };
  private width = 0;
  private height = 0;
  private dpr = 1;
  private focus = -1;
  private selected = -1;
  private hover = -1;
  private highlighted = new Int32Array(0);
  private gesturing = false;
  private gestureTimer: ReturnType<typeof setTimeout> | null = null;
  private frame: number | null = null;
  private edgeOrder = new Int32Array(0);
  private kindStart = new Int32Array(GRAPH_EDGE_KINDS.length + 1);
  private byDegree = new Int32Array(0);
  private occupied = new Uint8Array(1);
  private edgePxEstimate = 0;
  private readonly pointers = new Map<number, Point>();
  private dragStart: Point | null = null;
  private dragged = false;
  private attached = false;
  private moved = false;
  private readonly cleanups: (() => void)[] = [];
  /** What the last frame drew (for specs and the host's status line). */
  readonly stats = { frames: 0, nodesDrawn: 0, edgesDrawn: 0, labels: 0, stride: 1 };

  constructor(private readonly canvas: HTMLCanvasElement, private readonly host: GraphCanvasHost, private readonly deps: GraphCanvasDeps = {}) {
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.colors = (deps.readColors ?? readGraphColors)();
  }

  /** False when the browser gave no 2D context: the host shows the list view instead. */
  get available(): boolean {
    return this.ctx !== null;
  }

  get userMoved(): boolean {
    return this.moved;
  }

  get currentView(): View {
    return this.view;
  }

  // ---- Data ----------------------------------------------------------------------------------------------------------------------------------------

  setGraph(graph: RenderGraph): void {
    this.graph = graph;
    this.positions = new Float32Array(2 * graph.n);
    this.focus = -1; this.selected = -1; this.hover = -1;
    this.highlighted = new Int32Array(0);
    this.moved = false;
    // Edges sorted by kind (stable) so each kind is one batched path.
    const order = Int32Array.from({ length: graph.m }, (_, e) => e).sort((a, b) => (graph.kind[a] as number) - (graph.kind[b] as number) || a - b);
    this.edgeOrder = order;
    this.kindStart = new Int32Array(GRAPH_EDGE_KINDS.length + 1);
    for (let j = 0; j < graph.m; j++) this.kindStart[(graph.kind[order[j] as number] as number) + 1] = (this.kindStart[(graph.kind[order[j] as number] as number) + 1] as number) + 1;
    for (let i = 0; i < GRAPH_EDGE_KINDS.length; i++) this.kindStart[i + 1] = (this.kindStart[i + 1] as number) + (this.kindStart[i] as number);
    this.byDegree = Int32Array.from({ length: graph.n }, (_, i) => i).sort((a, b) => (graph.degree[b] as number) - (graph.degree[a] as number) || a - b);
    this.edgePxEstimate = 0;
    this.invalidate();
  }

  /** New positions (x, y pairs in node order); a frame of the layout or the settled set. */
  setPositions(positions: ArrayLike<number>): void {
    const graph = this.graph;
    if (graph === null || positions.length < 2 * graph.n) return;
    for (let i = 0; i < 2 * graph.n; i++) this.positions[i] = positions[i] as number;
    this.edgePxEstimate = totalEdgeLength(this.positions, graph.src, graph.dst) * this.view.k;
    this.invalidate();
  }

  get positionsView(): Float32Array {
    return this.positions;
  }

  // ---- Camera --------------------------------------------------------------------------------------------------------------------------------------

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    this.width = Math.max(1, Math.round(cssWidth));
    this.height = Math.max(1, Math.round(cssHeight));
    this.dpr = dpr > 0 ? dpr : 1;
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.occupied = new Uint8Array(Math.ceil(this.width / 80) * Math.ceil(this.height / 14) + 8);
    this.invalidate();
  }

  /** Shows the whole graph. Not a user gesture. */
  fit(): void {
    const graph = this.graph;
    if (graph === null) return;
    this.view = fitView(extentOf(this.positions, graph.n), this.width, this.height);
    this.invalidate();
  }

  zoomBy(factor: number, sx = this.width / 2, sy = this.height / 2): void {
    this.view = zoomAt(this.view, sx, sy, factor);
    this.userMoved_();
    this.touchGesture();
  }

  panBy(dx: number, dy: number): void {
    this.view = panView(this.view, dx, dy);
    this.userMoved_();
    this.touchGesture();
  }

  /** Pans so the node is on screen (the keyboard moved to it). */
  reveal(index: number): void {
    if (this.graph === null || index < 0 || index >= this.graph.n) return;
    const next = revealPoint(this.view, this.positions[2 * index] as number, this.positions[2 * index + 1] as number, this.width, this.height);
    if (next !== this.view) {
      this.view = next;
      this.invalidate();
    }
  }

  private userMoved_(): void {
    if (!this.moved) {
      this.moved = true;
      this.host.onUserMoved?.();
    }
  }

  // ---- Focus and selection -------------------------------------------------------------------------------------------------------------------------

  setFocus(index: number): void {
    this.focus = index;
    this.updateHighlight();
    this.invalidate();
  }

  setSelected(index: number): void {
    this.selected = index;
    this.updateHighlight();
    this.invalidate();
  }

  /** The edges that touch the focused (else selected, else hovered) node are drawn on top in the focus color. */
  private updateHighlight(): void {
    const graph = this.graph;
    const node = this.focus >= 0 ? this.focus : this.selected >= 0 ? this.selected : this.hover;
    if (graph === null || node < 0) { this.highlighted = new Int32Array(0); return; }
    const list: number[] = [];
    for (let e = 0; e < graph.m; e++) if (graph.src[e] === node || graph.dst[e] === node) list.push(e);
    this.highlighted = Int32Array.from(list);
  }

  refreshColors(): void {
    this.colors = (this.deps.readColors ?? readGraphColors)();
    this.invalidate();
  }

  // ---- Input ---------------------------------------------------------------------------------------------------------------------------------------

  /** Adds the pointer, wheel and double-click listeners (the keyboard is the host's: it needs the announcements). */
  attach(): void {
    if (this.attached) return;
    this.attached = true;
    const canvas = this.canvas;
    const on = <K extends keyof HTMLElementEventMap>(type: K, handler: (event: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions): void => {
      canvas.addEventListener(type, handler as EventListener, options);
      this.cleanups.push(() => canvas.removeEventListener(type, handler as EventListener, options));
    };
    on('pointerdown', (e) => this.pointerDown(e));
    on('pointermove', (e) => this.pointerMove(e));
    on('pointerup', (e) => this.pointerUp(e));
    on('pointercancel', (e) => this.pointerCancel(e));
    on('pointerleave', () => this.setHover(-1));
    on('wheel', (e) => this.wheel(e), { passive: false });
    on('dblclick', (e) => {
      const i = this.hitAt(e.offsetX, e.offsetY);
      if (i >= 0) this.host.onOpen(i);
    });
  }

  private point(e: PointerEvent): Point {
    return { x: e.offsetX, y: e.offsetY };
  }

  private hitAt(sx: number, sy: number): number {
    const graph = this.graph;
    return graph === null ? -1 : hitTestNode(this.positions, graph.radius, graph.n, this.view, sx, sy);
  }

  private pointerDown(e: PointerEvent): void {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    this.canvas.setPointerCapture?.(e.pointerId);
    this.pointers.set(e.pointerId, this.point(e));
    this.dragStart = this.pointers.size === 1 ? this.point(e) : null;
    this.dragged = false;
  }

  private pointerMove(e: PointerEvent): void {
    const previous = this.pointers.get(e.pointerId);
    const now = this.point(e);
    if (previous === undefined) {
      if (e.pointerType === 'mouse') this.setHover(this.hitAt(now.x, now.y));
      return;
    }
    if (this.pointers.size === 2) {
      const other = [...this.pointers.entries()].find(([id]) => id !== e.pointerId)?.[1];
      if (other !== undefined) {
        const step = pinchStep([previous, other], [now, other]);
        this.view = zoomAt(panView(this.view, step.dx, step.dy), step.cx, step.cy, step.factor);
        this.dragged = true;
        this.userMoved_();
        this.touchGesture();
      }
    } else if (this.dragStart !== null) {
      if (!this.dragged && Math.hypot(now.x - this.dragStart.x, now.y - this.dragStart.y) < DRAG_SLOP_PX) return;
      this.dragged = true;
      this.view = panView(this.view, now.x - previous.x, now.y - previous.y);
      this.userMoved_();
      this.touchGesture();
    }
    this.pointers.set(e.pointerId, now);
  }

  private pointerUp(e: PointerEvent): void {
    const wasDrag = this.dragged;
    this.pointers.delete(e.pointerId);
    this.canvas.releasePointerCapture?.(e.pointerId);
    if (this.pointers.size === 0) {
      if (!wasDrag && this.dragStart !== null) this.host.onSelect(this.hitAt(e.offsetX, e.offsetY));
      this.dragStart = null;
      this.dragged = false;
    }
  }

  private pointerCancel(e: PointerEvent): void {
    this.pointers.delete(e.pointerId);
    if (this.pointers.size === 0) { this.dragStart = null; this.dragged = false; }
  }

  private wheel(e: WheelEvent): void {
    e.preventDefault();
    this.zoomBy(wheelFactor(e.deltaY, e.deltaMode, e.ctrlKey), e.offsetX, e.offsetY);
  }

  private setHover(index: number): void {
    if (index === this.hover) return;
    this.hover = index;
    this.host.onHover(index);
    if (this.focus < 0 && this.selected < 0) this.updateHighlight();
    this.invalidate();
  }

  // ---- The frame loop ------------------------------------------------------------------------------------------------------------------------------

  /** A pan or zoom is in progress: draw with the level of detail now and at full detail once it has been quiet for a moment. */
  private touchGesture(): void {
    this.gesturing = true;
    if (this.gestureTimer !== null) clearTimeout(this.gestureTimer);
    this.gestureTimer = setTimeout(() => {
      this.gestureTimer = null;
      this.gesturing = false;
      this.invalidate();
    }, GESTURE_IDLE_MS);
    this.invalidate();
  }

  /** Asks for one frame (a no-op while one is already requested): the loop stops by itself when nothing changes. */
  invalidate(): void {
    if (this.frame !== null || this.ctx === null) return;
    const raf = this.deps.raf ?? defaultRaf;
    this.frame = raf(() => {
      this.frame = null;
      this.draw();
    });
  }

  /** Draws now (specs call it directly; the loop calls it from a frame). */
  draw(): void {
    const { ctx, graph } = this;
    if (ctx === null) return;
    const { colors, view, width: W, height: H } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, W, H);
    this.stats.frames++;
    if (graph === null || graph.n === 0) return;
    const { positions: p } = this;
    const { k, tx, ty } = view;
    const plan = lodPlan({ edgePxEstimate: this.edgePxEstimate, gesturing: this.gesturing, zoom: k, nodeCount: graph.n });

    // Edges: one path per kind, every n-th while the view changes.
    ctx.lineWidth = 1;
    let edgesDrawn = 0;
    let edgePx = 0;
    ctx.globalAlpha = k < FAR_ZOOM ? 0.28 : 0.45;
    for (let kind = 0; kind < GRAPH_EDGE_KINDS.length; kind++) {
      const from = this.kindStart[kind] as number;
      const to = this.kindStart[kind + 1] as number;
      if (from === to) continue;
      ctx.beginPath();
      for (let j = from; j < to; j += plan.stride) {
        const e = this.edgeOrder[j] as number;
        const a = graph.src[e] as number;
        const b = graph.dst[e] as number;
        const ax = (p[2 * a] as number) * k + tx; const ay = (p[2 * a + 1] as number) * k + ty;
        const bx = (p[2 * b] as number) * k + tx; const by = (p[2 * b + 1] as number) * k + ty;
        if ((ax < -EDGE_MARGIN_PX && bx < -EDGE_MARGIN_PX) || (ax > W + EDGE_MARGIN_PX && bx > W + EDGE_MARGIN_PX) || (ay < -EDGE_MARGIN_PX && by < -EDGE_MARGIN_PX) || (ay > H + EDGE_MARGIN_PX && by > H + EDGE_MARGIN_PX)) continue;
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        edgesDrawn++;
        edgePx += Math.abs(ax - bx) + Math.abs(ay - by);
      }
      const dashed = GRAPH_EDGE_KINDS[kind] === 'derived-from';
      ctx.strokeStyle = colors.edges[kind] as string;
      if (dashed) ctx.setLineDash([4, 4]);
      ctx.stroke();
      if (dashed) ctx.setLineDash([]);
    }
    ctx.globalAlpha = 1;

    // The edges of the focused node, on top.
    if (this.highlighted.length > 0) {
      ctx.beginPath();
      for (const e of this.highlighted) {
        const a = graph.src[e] as number;
        const b = graph.dst[e] as number;
        ctx.moveTo((p[2 * a] as number) * k + tx, (p[2 * a + 1] as number) * k + ty);
        ctx.lineTo((p[2 * b] as number) * k + tx, (p[2 * b + 1] as number) * k + ty);
      }
      ctx.strokeStyle = colors.focus;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.lineWidth = 1;
    }

    // Nodes: bucketed by type, one path and one fill per type; under 1.5 px a node is a 2 px square.
    const buckets: number[][] = colors.types.map(() => []);
    let nodesDrawn = 0;
    for (let i = 0; i < graph.n; i++) {
      const x = (p[2 * i] as number) * k + tx;
      const y = (p[2 * i + 1] as number) * k + ty;
      if (x < -EDGE_MARGIN_PX || x > W + EDGE_MARGIN_PX || y < -EDGE_MARGIN_PX || y > H + EDGE_MARGIN_PX) continue;
      (buckets[graph.types[i] as number] ?? (buckets[0] as number[])).push(i);
      nodesDrawn++;
    }
    buckets.forEach((list, slot) => {
      if (list.length === 0) return;
      ctx.beginPath();
      for (const i of list) {
        const x = (p[2 * i] as number) * k + tx;
        const y = (p[2 * i + 1] as number) * k + ty;
        const r = (graph.radius[i] as number) * k;
        if (r < 1.5) ctx.rect(x - 1, y - 1, 2, 2);
        else { ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, Math.PI * 2); }
      }
      ctx.fillStyle = colors.types[slot] as string;
      ctx.fill();
    });

    // Rings: the selected node in the accent, the focused one in the focus color.
    const ring = (i: number, color: string, extra: number): void => {
      if (i < 0 || i >= graph.n) return;
      ctx.beginPath();
      ctx.arc((p[2 * i] as number) * k + tx, (p[2 * i + 1] as number) * k + ty, Math.max(4, (graph.radius[i] as number) * k) + extra, 0, Math.PI * 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.stroke();
    };
    ring(this.selected, colors.selected, 3);
    ring(this.focus, colors.focus, 6);
    ctx.lineWidth = 1;

    // Labels: highest degree first, at most the budget, one per coarse cell; the focused, selected and hovered node always (when not gesturing).
    let labels = 0;
    ctx.font = '11px sans-serif';
    ctx.textBaseline = 'middle';
    const drawLabel = (i: number): void => {
      const x = (p[2 * i] as number) * k + tx + Math.max(3, (graph.radius[i] as number) * k) + 2;
      const y = (p[2 * i + 1] as number) * k + ty;
      const text = (graph.labels[i] as string).length > 32 ? `${(graph.labels[i] as string).slice(0, 31)}…` : (graph.labels[i] as string);
      ctx.lineWidth = 3;
      ctx.strokeStyle = colors.labelHalo;
      ctx.strokeText(text, x, y);
      ctx.fillStyle = colors.label;
      ctx.fillText(text, x, y);
    };
    if (plan.labels > 0) {
      this.occupied.fill(0);
      const columns = Math.ceil(W / 80);
      for (let q = 0; q < graph.n && labels < plan.labels; q++) {
        const i = this.byDegree[q] as number;
        const x = (p[2 * i] as number) * k + tx;
        const y = (p[2 * i + 1] as number) * k + ty;
        if (x < 0 || x > W || y < 0 || y > H) continue;
        const cell = ((y / 14) | 0) * columns + ((x / 80) | 0);
        if (this.occupied[cell]) continue;
        this.occupied[cell] = 1;
        drawLabel(i);
        labels++;
      }
    }
    if (!this.gesturing) for (const i of new Set([this.hover, this.selected, this.focus])) if (i >= 0 && i < graph.n) { drawLabel(i); labels++; }

    this.stats.nodesDrawn = nodesDrawn;
    this.stats.edgesDrawn = edgesDrawn;
    this.stats.labels = labels;
    this.stats.stride = plan.stride;
    // Only a frame that sampled every edge (or none were culled away) tells the true full length; otherwise scale back up by the stride.
    this.edgePxEstimate = nextEdgePxEstimate(edgePx, plan.stride);
  }

  dispose(): void {
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    if (this.gestureTimer !== null) clearTimeout(this.gestureTimer);
    this.gestureTimer = null;
    if (this.frame !== null) (this.deps.caf ?? defaultCaf)(this.frame);
    this.frame = null;
    this.attached = false;
    this.pointers.clear();
    this.graph = null;
  }
}

