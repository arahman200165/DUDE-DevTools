/**
 * `InteractionController` (PD-233, Milestone 991 part B): the pointer and keyboard brain of the editable canvas. It owns the selection, the current tool and style, and the one gesture in
 * flight (a move, a resize, a rotation, a marquee, a pan or a tool's drawing), and it writes to the store only through `CanvasHistory` groups: a drag previews on the renderer's transient layer
 * (`beginTransient`, `setTransientTransform`) and writes to Yjs ONCE on drop, in one undo step, before `endTransient()`.
 *
 * It is DOM-free: pointer events arrive as `InteractionPointer`s, keys as `KeyInput`s, and the renderer is reached through the small `InteractionHost`. `createInteractionHost` in the engine adapts a
 * `CanvasView`. Tools are `CanvasTool`s (`registerTool`), so the ink tool of Milestone 992 adds itself without touching this file.
 */
import { elementBounds } from '../element-geometry.js';
import { boundsCenter, translation } from '../geometry.js';
import { canvasErrorMessage } from '../errors.js';
import type { ReorderMove } from '../order.js';
import type { Bounds, CanvasElement, ElementStyle, Matrix, Vec } from '../types.js';
import { boxOfElement, handleDirection, handleSpots, hitHandle, pointerAngle, resizeBox, rotateBox, selectionFrame, transformBox, type HandleId, type OrientedBox, type ResizeHandle, type SelectionFrame } from './box.js';
import { ClipboardError, PasteError, parseClipboard, planDuplicate, planPaste, serializeSelection, stringifyClipboard } from './clipboard.js';
import { commitAdd, commitBoxResize, commitDelete, commitMatrix, commitReorder, commitRestyle, editableText, frameAtPoint } from './commands.js';
import type { CanvasHistory } from './history.js';
import { accessibleWindow, describeElement, keyToAction, stepFocus, type CanvasAction, type KeyInput, type ToolId } from './keyboard.js';
import { applyClick, marqueeModeFor, marqueeSelect, movingSet, rectBetween, SelectionModel } from './selection.js';
import { computeSnap, constrainToAxis, snapEdgesForHandle, type SnapGuide } from './snap.js';
import { builtInTools } from './tools.js';
import {
  DEFAULT_DRAW_STYLE,
  type CanvasTool,
  type ControllerEvent,
  type Draft,
  type DrawStyle,
  type InteractionHost,
  type InteractionPointer,
  type OverlayModel,
  type PointerKind,
  type SnapSettings,
  type ToolHost,
} from './types.js';

export interface InteractionControllerOptions {
  host: InteractionHost;
  history: CanvasHistory;
  /** The ID of a new element (the web page passes `crypto.randomUUID`). */
  newId: () => string;
  /** False on a read-only canvas (no write access, or the document is not live): selection and the keyboard path still work, nothing can be changed. Default: true. */
  canWrite?: () => boolean;
  style?: Partial<DrawStyle>;
  snap?: Partial<SnapSettings>;
  tools?: readonly CanvasTool[];
}

/** Screen pixels the pointer must travel before a press on an element is a drag, by pointer kind. */
export const DRAG_START_PX: Readonly<Record<PointerKind, number>> = { mouse: 3, pen: 5, touch: 8 };
/** Pointer tolerance for hitting a thin element, in screen pixels. */
export const HIT_TOLERANCE_PX: Readonly<Record<PointerKind, number>> = { mouse: 4, pen: 8, touch: 12 };
const DOUBLE_CLICK_MS = 400;
const DOUBLE_CLICK_PX = 6;
const ZOOM_STEP = 1.25;
const OUTLINE_CAP = 300;
const SNAP_ROTATE_DEGREES = 15;

type Gesture =
  | { kind: 'move'; pointerId: number; pointerKind: PointerKind; startScreen: Vec; startWorld: Vec; ids: string[]; startBounds: Bounds; startFrame: SelectionFrame | undefined; clicked: string; collapseOnUp: boolean; moved: boolean; matrix: Matrix; targets: Bounds[] }
  | { kind: 'resize'; pointerId: number; pointerKind: PointerKind; startScreen: Vec; aspect: boolean; handle: ResizeHandle; frame: SelectionFrame; ids: string[]; transientIds: string[]; moved: boolean; matrix: Matrix; box: OrientedBox; targets: Bounds[] }
  | { kind: 'rotate'; pointerId: number; pointerKind: PointerKind; startScreen: Vec; frame: SelectionFrame; ids: string[]; startAngle: number; moved: boolean; matrix: Matrix }
  | { kind: 'marquee'; pointerId: number; pointerKind: PointerKind; startScreen: Vec; startWorld: Vec; additive: boolean; initial: string[]; moved: boolean }
  | { kind: 'pan'; pointerId: number; pointerKind: PointerKind; startScreen: Vec; last: Vec; moved: boolean }
  | { kind: 'tool'; pointerId: number; tool: CanvasTool };

const IDENT: Matrix = [1, 0, 0, 1, 0, 0];

/** The friendly sentence for a store refusal. */
export function noticeForError(e: unknown): { text: string; limit: boolean } {
  if (e instanceof PasteError || e instanceof ClipboardError) return { text: e.code === 'empty' ? 'Nothing is selected.' : 'That is too many elements to copy or paste at once (300 at most).', limit: false };
  return canvasErrorMessage(e);
}

const WRITE_ACTIONS: ReadonlySet<CanvasAction['type']> = new Set(['nudge', 'delete', 'duplicate', 'cut', 'paste', 'undo', 'redo', 'edit', 'reorder']);

export class InteractionController implements ToolHost {
  readonly selection = new SelectionModel();
  readonly host: InteractionHost;
  readonly history: CanvasHistory;
  private readonly tools = new Map<string, CanvasTool>();
  private readonly listeners = new Set<(e: ControllerEvent) => void>();
  private readonly newIdFn: () => string;
  private readonly writableFn: () => boolean;
  private readonly offStore: () => void;
  private readonly offSelection: () => void;

  private currentTool: ToolId = 'select';
  private currentStyle: DrawStyle;
  private snapSettings: SnapSettings;
  private lastKind: PointerKind = 'mouse';
  private gesture: Gesture | null = null;
  private draftState: Draft | null = null;
  private guideState: SnapGuide[] = [];
  private marqueeRect: Bounds | undefined;
  private lastClick: { id: string; x: number; y: number; time: number } | null = null;
  private editingId: string | null = null;
  private created: { id: string; depth: number } | null = null;
  private lastPaste: { text: string; at: string; count: number } | null = null;
  private lastCursor = '';
  private disposed = false;

  constructor(options: InteractionControllerOptions) {
    this.host = options.host;
    this.history = options.history;
    this.newIdFn = options.newId;
    this.writableFn = options.canWrite ?? (() => true);
    this.currentStyle = { ...DEFAULT_DRAW_STYLE, ...options.style };
    this.snapSettings = { elements: true, grid: 0, ...options.snap };
    for (const t of [...builtInTools(), ...(options.tools ?? [])]) this.tools.set(t.id, t);
    this.offSelection = this.selection.onChange((ids) => {
      this.emit({ type: 'selection', ids: [...ids] });
      this.host.invalidateOverlay();
    });
    this.offStore = this.host.store.onChange((c) => {
      if (this.disposed) return;
      const pruned = this.selection.prune(this.host.store);
      const g = this.gesture;
      if (g && g.kind !== 'tool' && g.kind !== 'pan' && g.kind !== 'marquee' && 'ids' in g && g.ids.some((id) => c.removed.includes(id))) this.cancelGesture();
      if (pruned || this.selection.size > 0) this.host.invalidateOverlay();
    });
  }

  // ---------------------------------------------------------------------------------------------------- state

  get tool(): ToolId {
    return this.currentTool;
  }
  get style(): Readonly<DrawStyle> {
    return this.currentStyle;
  }
  get snap(): Readonly<SnapSettings> {
    return this.snapSettings;
  }
  get editing(): string | null {
    return this.editingId;
  }
  get gestureActive(): boolean {
    return this.gesture !== null;
  }

  canWrite(): boolean {
    return this.writableFn();
  }

  onEvent(listener: (e: ControllerEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(e: ControllerEvent): void {
    for (const l of [...this.listeners]) l(e);
  }

  registerTool(tool: CanvasTool): void {
    this.tools.set(tool.id, tool);
  }

  toolIds(): string[] {
    return ['select', ...this.tools.keys()];
  }

  setTool(tool: ToolId): void {
    if (tool !== 'select' && !this.tools.has(tool)) return;
    const t = tool === 'select' ? undefined : this.tools.get(tool);
    if (t?.writes && !this.canWrite()) return;
    this.cancelGesture();
    this.currentTool = tool;
    this.draftState = null;
    this.guideState = [];
    this.setCursorFor(t?.cursor ?? 'default');
    this.emit({ type: 'tool', tool });
    this.host.invalidateOverlay();
  }

  setSnap(patch: Partial<SnapSettings>): void {
    this.snapSettings = { ...this.snapSettings, ...patch };
  }

  /** Set the style new shapes get and, when something is selected and writable, restyle the selection (one undo step). */
  setStyle(patch: Partial<DrawStyle>): void {
    this.currentStyle = { ...this.currentStyle, ...patch };
    this.emit({ type: 'style', style: this.currentStyle });
    if (this.selection.size === 0 || !this.canWrite() || this.editingId !== null) return;
    const styled: Partial<ElementStyle> = {};
    if (patch.stroke !== undefined) styled.stroke = patch.stroke;
    if (patch.fill !== undefined) styled.fill = patch.fill;
    if (patch.sw !== undefined) styled.sw = patch.sw;
    this.commitStep(() => commitRestyle(this.host.store, this.history, [...this.selection.ids], styled));
  }

  private setCursorFor(cursor: string): void {
    if (cursor === this.lastCursor) return;
    this.lastCursor = cursor;
    this.host.setCursor(cursor);
  }

  // ---------------------------------------------------------------------------------------------------- the ToolHost surface

  world(p: { x: number; y: number }): Vec {
    return this.host.screenToWorld(p.x, p.y);
  }

  tolerance(kind: PointerKind): number {
    return HIT_TOLERANCE_PX[kind] / this.host.zoom();
  }

  frameAt(point: Vec, exclude?: ReadonlySet<string>): string | undefined {
    return frameAtPoint(this.host.store, point, exclude);
  }

  connectorTargetAt(point: Vec, exclude?: string): string | undefined {
    const hit = this.host.index.hitTest(point[0], point[1], { tolerance: this.tolerance('mouse'), frameInterior: true, filter: (el) => el.kind !== 'connector' && el.id !== exclude });
    return hit?.id;
  }

  snapPoint(point: Vec, disabled: boolean): { point: Vec; guides: SnapGuide[] } {
    if (disabled || (!this.snapSettings.elements && this.snapSettings.grid <= 0)) return { point, guides: [] };
    const targets = this.snapTargets(new Set());
    const r = computeSnap({ x0: point[0], y0: point[1], x1: point[0], y1: point[1] }, targets, { zoom: this.host.zoom(), grid: this.snapSettings.grid, xEdges: ['min'], yEdges: ['min'] });
    return { point: [point[0] + r.dx, point[1] + r.dy], guides: r.guides };
  }

  setDraft(draft: Draft | null): void {
    this.draftState = draft;
    this.host.invalidateOverlay();
  }

  setGuides(guides: SnapGuide[]): void {
    this.guideState = guides;
    this.host.invalidateOverlay();
  }

  newId(): string {
    return this.newIdFn();
  }

  select(ids: readonly string[]): void {
    this.selection.set(ids);
  }

  requestEdit(id: string, created: boolean): void {
    if (created) this.created = { id, depth: this.history.undoDepth };
    this.emit({ type: 'edit', id, created });
  }

  /** Run `fn` as one undo step; a store refusal (a full canvas, too many elements) becomes a notice and `undefined`. */
  commit<T>(fn: () => T): T | undefined {
    return this.attempt(() => this.history.group(fn));
  }

  /** One undo step made of several transactions (a big move in chunks, then frame membership): the commands open their own transactions inside it. */
  private commitStep<T>(fn: () => T): T | undefined {
    return this.attempt(() => this.history.step(fn));
  }

  private attempt<T>(fn: () => T): T | undefined {
    try {
      return fn();
    } catch (e) {
      const n = noticeForError(e);
      this.emit({ type: 'notice', text: n.text, limit: n.limit });
      return undefined;
    }
  }

  private snapTargets(exclude: ReadonlySet<string>): Bounds[] {
    const out: Bounds[] = [];
    const idx = this.host.index;
    for (const id of idx.queryIds(this.host.visibleBounds())) {
      if (exclude.has(id)) continue;
      const el = this.host.store.get(id);
      if (!el || el.kind === 'connector') continue;
      const b = idx.boundsOf(id);
      if (b) out.push(b);
    }
    return out;
  }

  // ---------------------------------------------------------------------------------------------------- pointer input

  /** Feed a pointer event. Returns true when the controller took it (the view captures the pointer and prevents the default); false lets the view pan or do nothing. */
  pointer(p: InteractionPointer): boolean {
    if (this.disposed) return false;
    if (p.kind !== this.lastKind && p.type !== 'move') {
      this.lastKind = p.kind;
      if (this.selection.size > 0) this.host.invalidateOverlay(); // the handles change size with the pointer
    }
    if (p.type === 'down') return this.down(p);
    const g = this.gesture;
    if (!g) {
      if (p.type === 'move' && p.buttons === 0) this.hover(p);
      return false;
    }
    if (p.id !== g.pointerId) return false;
    if (p.type === 'move') {
      // a button released outside the window sends no `up`
      if (p.kind === 'mouse' && p.buttons === 0) {
        this.finish(g, p);
        return true;
      }
      this.move(g, p);
      return true;
    }
    if (p.type === 'cancel') {
      this.cancelGesture();
      return true;
    }
    this.finish(g, p);
    return true;
  }

  private down(p: InteractionPointer): boolean {
    if (this.gesture) return false; // a second pointer while one is in flight is the view's (a pinch)
    const current = this.currentTool === 'select' ? undefined : this.tools.get(this.currentTool);
    if (p.button === 2 && current?.acceptsSecondary !== true) return false;
    if (this.currentTool !== 'select') {
      const tool = current;
      if (!tool || (tool.writes && !this.canWrite())) return false;
      if (!tool.pointerDown(this, p)) return false;
      this.gesture = { kind: 'tool', pointerId: p.id, tool };
      this.emit({ type: 'gesture', active: true });
      return true;
    }
    return this.selectDown(p);
  }

  private startGesture(g: Gesture): true {
    this.gesture = g;
    this.emit({ type: 'gesture', active: true });
    return true;
  }

  private selectedElements(): CanvasElement[] {
    const store = this.host.store;
    return [...this.selection.list()].map((id) => store.get(id)).filter((e): e is CanvasElement => !!e);
  }

  private currentFrame(): SelectionFrame | undefined {
    return selectionFrame(this.selectedElements(), this.host.store.lookup);
  }

  private selectDown(p: InteractionPointer): boolean {
    const store = this.host.store;
    const writable = this.canWrite();
    const world = this.world(p);
    const zoom = this.host.zoom();
    if (p.kind === 'touch' && !writable) return false; // one finger pans a read-only canvas
    if (writable && this.selection.size > 0) {
      const frame = this.currentFrame();
      const handle = frame ? hitHandle(frame, world, zoom, p.kind) : undefined;
      if (frame && handle) return this.startHandle(p, frame, handle, world);
    }
    const hit = this.host.index.hitTest(world[0], world[1], { tolerance: this.tolerance(p.kind) });
    if (hit) {
      const isDouble = !!this.lastClick && this.lastClick.id === hit.id && p.time - this.lastClick.time < DOUBLE_CLICK_MS && Math.hypot(p.x - this.lastClick.x, p.y - this.lastClick.y) < DOUBLE_CLICK_PX;
      this.lastClick = { id: hit.id, x: p.x, y: p.y, time: p.time };
      if (isDouble && hit.kind === 'card') {
        this.selection.set([hit.id]);
        this.lastClick = null;
        this.emit({ type: 'open-card', id: hit.id });
        return true;
      }
      if (isDouble && hit.kind === 'text' && writable) {
        this.selection.set([hit.id]);
        this.lastClick = null;
        this.requestEdit(hit.id, false);
        return true;
      }
      const wasSelected = this.selection.has(hit.id);
      const result = applyClick(this.selection, { hit: hit.id, shift: p.shift || p.mod });
      if (result === 'toggled' && !this.selection.has(hit.id)) return true; // removed from the selection: nothing to drag
      if (!writable) return true;
      const ids = [...movingSet(store, this.selection.list())];
      const bounds = this.boundsOfAll(ids);
      return this.startGesture({
        kind: 'move',
        pointerId: p.id,
        pointerKind: p.kind,
        startScreen: [p.x, p.y],
        startWorld: world,
        ids: [...this.selection.list()],
        startBounds: bounds ?? { x0: world[0], y0: world[1], x1: world[0], y1: world[1] },
        startFrame: this.currentFrame(),
        clicked: hit.id,
        collapseOnUp: wasSelected && this.selection.size > 1 && !(p.shift || p.mod),
        moved: false,
        matrix: IDENT,
        targets: [],
      });
    }
    this.lastClick = null;
    if (p.kind === 'touch') return this.startGesture({ kind: 'pan', pointerId: p.id, pointerKind: p.kind, startScreen: [p.x, p.y], last: [p.x, p.y], moved: false });
    const additive = p.shift || p.mod;
    return this.startGesture({ kind: 'marquee', pointerId: p.id, pointerKind: p.kind, startScreen: [p.x, p.y], startWorld: world, additive, initial: [...this.selection.list()], moved: false });
  }

  private boundsOfAll(ids: readonly string[]): Bounds | undefined {
    let out: Bounds | undefined;
    for (const id of ids) {
      const b = this.host.index.boundsOf(id);
      if (!b) continue;
      out = out ? { x0: Math.min(out.x0, b.x0), y0: Math.min(out.y0, b.y0), x1: Math.max(out.x1, b.x1), y1: Math.max(out.y1, b.y1) } : { ...b };
    }
    return out;
  }

  private startHandle(p: InteractionPointer, frame: SelectionFrame, handle: HandleId, world: Vec): true {
    const ids = [...this.selection.list()];
    if (handle === 'rotate') {
      return this.startGesture({ kind: 'rotate', pointerId: p.id, pointerKind: p.kind, startScreen: [p.x, p.y], frame, ids, startAngle: pointerAngle(frame.box, world), moved: false, matrix: IDENT });
    }
    const single = frame.single ? this.host.store.get(ids[0]!) : undefined;
    // resizing one frame changes its box and leaves its children alone: only the frame previews the drag
    const transientIds = single?.kind === 'frame' ? [single.id] : [...movingSet(this.host.store, ids)];
    // a lone drawing keeps its proportions: scaling ink unevenly squashes the pen's line
    const aspect = ids.length === 1 && this.host.store.get(ids[0]!)?.kind === 'ink';
    return this.startGesture({ kind: 'resize', pointerId: p.id, pointerKind: p.kind, startScreen: [p.x, p.y], aspect, handle, frame, ids, transientIds, moved: false, matrix: IDENT, box: frame.box, targets: [] });
  }

  private pastThreshold(g: { startScreen: Vec; pointerKind: PointerKind }, p: InteractionPointer): boolean {
    return Math.hypot(p.x - g.startScreen[0], p.y - g.startScreen[1]) >= DRAG_START_PX[g.pointerKind];
  }

  private move(g: Gesture, p: InteractionPointer): void {
    switch (g.kind) {
      case 'tool':
        g.tool.pointerMove(this, p);
        return;
      case 'pan':
        this.host.panBy(p.x - g.last[0], p.y - g.last[1]);
        g.last = [p.x, p.y];
        g.moved = g.moved || this.pastThreshold(g, p);
        return;
      case 'marquee':
        this.moveMarquee(g, p);
        return;
      case 'move':
        this.moveSelection(g, p);
        return;
      case 'resize':
        this.moveResize(g, p);
        return;
      case 'rotate':
        this.moveRotate(g, p);
        return;
    }
  }

  private moveMarquee(g: Extract<Gesture, { kind: 'marquee' }>, p: InteractionPointer): void {
    if (!g.moved && !this.pastThreshold(g, p)) return;
    g.moved = true;
    const end = this.world(p);
    const rect = rectBetween(g.startWorld[0], g.startWorld[1], end[0], end[1]);
    this.marqueeRect = rect;
    const picked = marqueeSelect(this.host.index, rect, marqueeModeFor(g.startWorld[0], end[0]));
    this.selection.set(g.additive ? [...g.initial, ...picked] : picked);
    this.host.invalidateOverlay();
  }

  private moveSelection(g: Extract<Gesture, { kind: 'move' }>, p: InteractionPointer): void {
    if (!g.moved) {
      if (!this.pastThreshold(g, p)) return;
      g.moved = true;
      const moving = movingSet(this.host.store, g.ids);
      this.host.beginTransient(moving);
      g.targets = this.snapSettings.elements ? this.snapTargets(new Set(moving)) : [];
      this.setCursorFor('move');
    }
    const w = this.world(p);
    let dx = w[0] - g.startWorld[0];
    let dy = w[1] - g.startWorld[1];
    if (p.shift) [dx, dy] = constrainToAxis(dx, dy);
    let guides: SnapGuide[] = [];
    if (!p.alt && (g.targets.length > 0 || this.snapSettings.grid > 0)) {
      const moving: Bounds = { x0: g.startBounds.x0 + dx, y0: g.startBounds.y0 + dy, x1: g.startBounds.x1 + dx, y1: g.startBounds.y1 + dy };
      const r = computeSnap(moving, g.targets, { zoom: this.host.zoom(), grid: this.snapSettings.grid });
      // Shift keeps the drag on its axis: a snap on the other axis would leave it
      if (!p.shift || dx !== 0) dx += r.dx;
      if (!p.shift || dy !== 0) dy += r.dy;
      guides = r.guides;
    }
    g.matrix = translation(dx, dy);
    this.guideState = guides;
    this.host.setTransientTransform(g.matrix);
    this.host.invalidateOverlay();
  }

  private moveResize(g: Extract<Gesture, { kind: 'resize' }>, p: InteractionPointer): void {
    if (!g.moved) {
      if (!this.pastThreshold(g, p)) return;
      g.moved = true;
      this.host.beginTransient(g.transientIds);
      g.targets = this.snapSettings.elements && g.frame.box.angle === 0 ? this.snapTargets(new Set(movingSet(this.host.store, g.ids))) : [];
    }
    let pointer = this.world(p);
    const dir = handleDirection(g.handle);
    const keepAspect = p.shift || g.aspect;
    let result = resizeBox(g.frame.box, g.handle, pointer, { keepAspect, fromCenter: p.alt });
    let guides: SnapGuide[] = [];
    if (!p.alt && !keepAspect && g.frame.box.angle === 0 && (g.targets.length > 0 || this.snapSettings.grid > 0)) {
      const b = boxBounds(result.box);
      const edges = snapEdgesForHandle(dir);
      const r = computeSnap(b, g.targets, { zoom: this.host.zoom(), grid: this.snapSettings.grid, ...edges });
      if (r.dx !== 0 || r.dy !== 0) {
        pointer = [pointer[0] + r.dx, pointer[1] + r.dy];
        result = resizeBox(g.frame.box, g.handle, pointer, { keepAspect, fromCenter: p.alt });
      }
      guides = r.guides;
    }
    g.matrix = result.matrix;
    g.box = result.box;
    this.guideState = guides;
    this.host.setTransientTransform(g.matrix);
    this.host.invalidateOverlay();
  }

  private moveRotate(g: Extract<Gesture, { kind: 'rotate' }>, p: InteractionPointer): void {
    if (!g.moved) {
      if (!this.pastThreshold(g, p)) return;
      g.moved = true;
      this.host.beginTransient(movingSet(this.host.store, g.ids));
    }
    const r = rotateBox(g.frame.box, g.startAngle, this.world(p), p.shift ? SNAP_ROTATE_DEGREES : undefined);
    g.matrix = r.matrix;
    this.host.setTransientTransform(g.matrix);
    this.host.invalidateOverlay();
  }

  private finish(g: Gesture, p: InteractionPointer): void {
    this.gesture = null;
    this.guideState = [];
    this.marqueeRect = undefined;
    try {
      switch (g.kind) {
        case 'tool':
          g.tool.pointerUp(this, p);
          break;
        case 'pan':
          if (!g.moved) this.selection.clear();
          break;
        case 'marquee':
          if (!g.moved && !g.additive) this.selection.clear();
          break;
        case 'move':
          this.finishMove(g);
          break;
        case 'resize':
          this.finishResize(g);
          break;
        case 'rotate':
          this.finishRotate(g);
          break;
      }
    } finally {
      this.emit({ type: 'gesture', active: false });
      this.host.invalidateOverlay();
      this.hover(p);
    }
  }

  private finishMove(g: Extract<Gesture, { kind: 'move' }>): void {
    if (!g.moved) {
      if (g.collapseOnUp) this.selection.set([g.clicked]);
      return;
    }
    // the drop: write to Yjs once, in one undo step, then let the renderer put the elements back in the tiles
    try {
      this.commitStep(() => commitMatrix(this.host.store, this.history, g.ids, g.matrix, { reparent: true }));
    } finally {
      this.host.endTransient();
    }
  }

  private finishResize(g: Extract<Gesture, { kind: 'resize' }>): void {
    if (!g.moved) return;
    try {
      this.commitStep(() => {
        if (g.frame.single && commitBoxResize(this.host.store, this.history, g.ids[0]!, g.matrix)) {
          // the ink drawn on a resized image scales with it (the image's own size is in w and h, so its overlay takes the matrix)
          const overlay = this.host.store.overlaysOf([g.ids[0]!]);
          if (overlay.length > 0) commitMatrix(this.host.store, this.history, overlay, g.matrix);
          return;
        }
        commitMatrix(this.host.store, this.history, g.ids, g.matrix);
      });
    } finally {
      this.host.endTransient();
    }
  }

  private finishRotate(g: Extract<Gesture, { kind: 'rotate' }>): void {
    if (!g.moved) return;
    try {
      this.commitStep(() => commitMatrix(this.host.store, this.history, g.ids, g.matrix));
    } finally {
      this.host.endTransient();
    }
  }

  /** Abandon the gesture in flight with nothing written (Escape, a second finger, a lost pointer). */
  cancelGesture(): void {
    const g = this.gesture;
    if (!g) return;
    this.gesture = null;
    this.guideState = [];
    this.marqueeRect = undefined;
    this.draftState = null;
    if (g.kind === 'tool') g.tool.cancel(this);
    else if (g.kind === 'move' || g.kind === 'resize' || g.kind === 'rotate') {
      if (g.moved) this.host.endTransient();
    } else if (g.kind === 'marquee') this.selection.set(g.initial);
    this.emit({ type: 'gesture', active: false });
    this.host.invalidateOverlay();
  }

  private hover(p: InteractionPointer): void {
    if (this.currentTool !== 'select') {
      const tool = this.tools.get(this.currentTool);
      this.setCursorFor(tool?.cursor ?? 'default');
      tool?.hover?.(this, p);
      return;
    }
    if (p.kind === 'touch') return;
    const world = this.world(p);
    if (this.canWrite() && this.selection.size > 0) {
      const frame = this.currentFrame();
      const h = frame ? hitHandle(frame, world, this.host.zoom(), p.kind) : undefined;
      if (h) {
        this.setCursorFor(h === 'rotate' ? 'grab' : cursorForHandle(h));
        return;
      }
    }
    const hit = this.host.index.hitTest(world[0], world[1], { tolerance: this.tolerance(p.kind) });
    this.setCursorFor(hit ? (this.canWrite() ? 'move' : 'pointer') : 'default');
  }

  // ---------------------------------------------------------------------------------------------------- keyboard and actions

  /** Handle a key press. Returns true when the key was the canvas's (the view prevents the default); false lets the browser have it (Tab past the last element, copy and paste events). */
  keyDown(k: KeyInput, ctx: { inTextField?: boolean } = {}): boolean {
    const action = keyToAction(k, { hasSelection: this.selection.size > 0, editing: this.editingId !== null, inTextField: ctx.inTextField ?? false });
    if (!action) return false;
    if (action.type === 'edit') {
      // Enter on a selected card opens its item: not a write, so a read-only canvas does it too (Milestone 993)
      const only = this.selection.size === 1 ? this.host.store.get(this.selection.primary!) : undefined;
      if (only?.kind === 'card') {
        this.emit({ type: 'open-card', id: only.id });
        return true;
      }
    }
    if (!this.canWrite() && WRITE_ACTIONS.has(action.type)) return false;
    return this.run(action);
  }

  run(action: CanvasAction): boolean {
    const store = this.host.store;
    const ids = [...this.selection.list()];
    switch (action.type) {
      case 'nudge':
        this.cancelGesture();
        this.commitStep(() => commitMatrix(store, this.history, ids, translation(action.dx, action.dy)));
        return true;
      case 'delete':
        this.deleteSelection();
        return true;
      case 'duplicate':
        return this.duplicate();
      case 'copy':
      case 'cut':
      case 'paste':
        return false; // the browser's copy, cut and paste events carry the clipboard
      case 'undo':
        this.undo();
        return true;
      case 'redo':
        this.redo();
        return true;
      case 'select-all':
        this.selection.set(store.list().map((e) => e.id));
        this.emit({ type: 'announce', text: `${this.selection.size} elements selected` });
        return true;
      case 'select-within-frame': {
        const frames = ids.filter((id) => store.get(id)?.kind === 'frame');
        if (frames.length === 0) return false;
        const inside = store.descendantsOf(frames);
        this.selection.set(inside);
        this.emit({ type: 'announce', text: `${inside.length} elements selected inside the frame` });
        return true;
      }
      case 'deselect':
        if (this.gesture) this.cancelGesture();
        else if (this.currentTool !== 'select') this.setTool('select');
        else this.selection.clear();
        return true;
      case 'edit': {
        const el = editableText(store, ids);
        if (!el) return false;
        this.requestEdit(el.id, false);
        return true;
      }
      case 'zoom-in':
        this.host.zoomStep(ZOOM_STEP);
        return true;
      case 'zoom-out':
        this.host.zoomStep(1 / ZOOM_STEP);
        return true;
      case 'zoom-fit':
        this.host.fit();
        return true;
      case 'zoom-actual':
        this.host.zoomActual();
        return true;
      case 'focus-next':
        return this.moveFocus(1);
      case 'focus-previous':
        return this.moveFocus(-1);
      case 'reorder':
        return this.reorder(action.move);
      case 'tool':
        if (!this.canWrite() && action.tool !== 'select' && action.tool !== 'hand') return false;
        this.setTool(action.tool);
        return true;
      case 'help':
        this.emit({ type: 'help' });
        return true;
    }
  }

  /** Move keyboard focus to the next (1) or previous (-1) element in stacking order: select it, scroll it into view and announce it. False past either end, so Tab leaves the canvas. */
  moveFocus(dir: 1 | -1): boolean {
    const store = this.host.store;
    const order = store.list().map((e) => e.id);
    const next = stepFocus(order, this.selection.primary, dir);
    if (next === 'leave') return false;
    this.cancelGesture();
    this.selection.set([next]);
    this.focusElement(next, order);
    return true;
  }

  /** Focus an element (from the accessible list or the keyboard): selected, in view, announced. */
  focusElement(id: string, order: readonly string[] = this.host.store.list().map((e) => e.id)): void {
    const store = this.host.store;
    const el = store.get(id);
    if (!el) return;
    if (this.selection.size !== 1 || this.selection.primary !== id) this.selection.set([id]);
    const b = this.host.index.boundsOf(id);
    if (b) this.host.reveal(b);
    this.emit({ type: 'announce', text: describeElement(store, el, order.indexOf(id) + 1, order.length) });
  }

  /** The window of the accessible list around the focused element. */
  accessibleList(size?: number): ReturnType<typeof accessibleWindow> {
    const order = this.host.store.list().map((e) => e.id);
    return accessibleWindow(this.host.store, order, this.selection.primary, size);
  }

  deleteSelection(): string[] {
    const ids = [...this.selection.list()];
    if (ids.length === 0 || !this.canWrite()) return [];
    this.cancelGesture();
    const removed = this.commitStep(() => commitDelete(this.host.store, this.history, ids)) ?? [];
    this.selection.prune(this.host.store);
    return removed;
  }

  duplicate(): boolean {
    const ids = [...this.selection.list()];
    if (ids.length === 0 || !this.canWrite()) return false;
    try {
      const inits = planDuplicate(this.host.store, ids, () => this.newIdFn());
      const added = this.commitStep(() => commitAdd(this.host.store, this.history, inits));
      if (added) this.selection.set(added);
    } catch (e) {
      const n = noticeForError(e);
      this.emit({ type: 'notice', text: n.text, limit: n.limit });
    }
    return true;
  }

  reorder(move: ReorderMove): boolean {
    const picked = [...this.selection.list()];
    if (picked.length === 0 || !this.canWrite()) return false;
    // an image keeps the ink drawn on it just above it
    const ids = [...new Set([...picked, ...this.host.store.overlaysOf(picked.filter((id) => this.host.store.get(id)?.kind === 'image'))])];
    this.commitStep(() => commitReorder(this.host.store, this.history, ids, move));
    return true;
  }

  /** The text to put on the clipboard for the selection, or undefined (nothing selected, too many elements: the notice says so). */
  copySelection(): string | undefined {
    if (this.selection.size === 0) return undefined;
    try {
      return stringifyClipboard(serializeSelection(this.host.store, this.selection.list()));
    } catch (e) {
      const n = noticeForError(e);
      this.emit({ type: 'notice', text: n.text, limit: n.limit });
      return undefined;
    }
  }

  /** Copy, then delete the selection (one undo step for the delete). */
  cutSelection(): string | undefined {
    if (!this.canWrite()) return this.copySelection();
    const text = this.copySelection();
    if (text !== undefined) this.deleteSelection();
    return text;
  }

  /**
   * Paste clipboard text. `at` is the world point the group is centred on (default: the centre of the view); pasting the same content at the same place again shifts it by 16 units each time.
   * Returns false when the text is not a canvas clipboard payload (nothing happens) or the canvas refused it (the notice says why).
   */
  paste(text: string, at?: Vec): boolean {
    if (!this.canWrite()) return false;
    const parsed = parseClipboard(text);
    if (!parsed.ok) {
      if (parsed.reason !== 'not-canvas-clipboard' && parsed.reason !== 'not-json' && parsed.reason !== 'empty') this.emit({ type: 'notice', text: 'That clipboard content could not be pasted.', limit: false });
      return false;
    }
    const centre = at ?? boundsCenter(this.host.visibleBounds());
    const key = `${centre[0].toFixed(1)},${centre[1].toFixed(1)}`;
    const repeat = this.lastPaste && this.lastPaste.text === text && this.lastPaste.at === key ? this.lastPaste.count + 1 : 0;
    this.lastPaste = { text, at: key, count: repeat };
    const target: Vec = [centre[0] + repeat * 16, centre[1] + repeat * 16];
    try {
      const parent = this.frameAt(target);
      const inits = planPaste(parsed.payload, { at: target, newId: () => this.newIdFn(), ...(parent ? { parent } : {}) });
      const added = this.commitStep(() => commitAdd(this.host.store, this.history, inits));
      if (added) {
        this.cancelGesture();
        this.selection.set(added);
      }
      return added !== undefined;
    } catch (e) {
      const n = noticeForError(e);
      this.emit({ type: 'notice', text: n.text, limit: n.limit });
      return false;
    }
  }

  undo(): boolean {
    this.cancelGesture();
    const did = this.history.undo();
    this.selection.prune(this.host.store);
    return did;
  }

  redo(): boolean {
    this.cancelGesture();
    const did = this.history.redo();
    this.selection.prune(this.host.store);
    return did;
  }

  // ---------------------------------------------------------------------------------------------------- text editing

  /** The page tells the controller which text element is open for editing (or null): while one is, every key but Escape is the editor's. */
  setEditing(id: string | null): void {
    this.editingId = id;
  }

  /**
   * The edit of a text element ended. An element that is still empty is not kept: when it was created for this edit and nothing else happened since, its creation is undone and forgotten
   * (no empty undo step); otherwise it is deleted as one undo step. Returns true when the element was removed.
   */
  finishTextEdit(id: string, created: boolean): boolean {
    this.editingId = null;
    const store = this.host.store;
    if (!store.has(id) || store.text(id).trim() !== '') {
      this.created = null;
      return false;
    }
    const fresh = created && this.created?.id === id && this.history.undoDepth === this.created.depth;
    this.created = null;
    if (fresh && this.history.undoAndForget()) {
      this.selection.prune(store);
      return true;
    }
    this.commitStep(() => commitDelete(store, this.history, [id]));
    this.selection.prune(store);
    return true;
  }

  // ---------------------------------------------------------------------------------------------------- overlay

  /** What the overlay painter draws now: outlines of the selection, the handle box, guides, the marquee and a tool's draft. */
  overlayModel(): OverlayModel {
    const g = this.gesture;
    const store = this.host.store;
    const els = this.selectedElements();
    const model: OverlayModel = { outlines: [], guides: this.guideState };
    const matrix = g && (g.kind === 'move' || g.kind === 'rotate' || g.kind === 'resize') && g.moved ? g.matrix : undefined;
    for (const el of els.slice(0, OUTLINE_CAP)) {
      const own = boxOfElement(el);
      if (own) {
        model.outlines.push({ box: matrix ? transformBox(own, matrix) : own });
        continue;
      }
      if (el.kind === 'connector' && !matrix) {
        const c = store.connector(el.id);
        if (c) {
          model.outlines.push({ line: [c.a, c.b] });
          continue;
        }
      }
      const b = elementBounds(el, store.lookup);
      if (b) model.outlines.push({ bounds: matrix ? transformedBounds(b, matrix) : b });
    }
    let frame = selectionFrame(els, store.lookup);
    if (frame) {
      let box = frame.box;
      if (g && g.kind === 'resize' && g.moved) box = g.box;
      else if (matrix) box = transformBox(frame.box, matrix);
      const writable = this.canWrite();
      const resizable = writable && frame.resizable;
      const rotatable = writable && frame.rotatable;
      frame = { ...frame, box, resizable, rotatable };
      const kind: PointerKind = g?.kind === 'tool' ? 'mouse' : ((g as { pointerKind?: PointerKind } | null)?.pointerKind ?? this.lastKind);
      model.frame = { box, handles: resizable || rotatable ? handleSpots(frame, this.host.zoom(), kind) : [], resizable, rotatable, kind };
    }
    if (this.marqueeRect) model.marquee = this.marqueeRect;
    if (this.draftState) model.draft = this.draftState;
    if (els.length === 1) model.focusId = els[0]!.id;
    return model;
  }

  dispose(): void {
    if (this.disposed) return;
    this.cancelGesture();
    this.disposed = true;
    this.offStore();
    this.offSelection();
    this.listeners.clear();
  }
}

function boxBounds(b: OrientedBox): Bounds {
  const cos = Math.abs(Math.cos(b.angle));
  const sin = Math.abs(Math.sin(b.angle));
  const hw = (b.w * cos + b.h * sin) / 2;
  const hh = (b.w * sin + b.h * cos) / 2;
  return { x0: b.cx - hw, y0: b.cy - hh, x1: b.cx + hw, y1: b.cy + hh };
}

function transformedBounds(b: Bounds, m: Readonly<Matrix>): Bounds {
  const pts: Vec[] = [
    [b.x0, b.y0],
    [b.x1, b.y0],
    [b.x1, b.y1],
    [b.x0, b.y1],
  ].map(([x, y]) => [m[0]! * x! + m[2]! * y! + m[4]!, m[1]! * x! + m[3]! * y! + m[5]!] as Vec);
  return { x0: Math.min(...pts.map((p) => p[0])), y0: Math.min(...pts.map((p) => p[1])), x1: Math.max(...pts.map((p) => p[0])), y1: Math.max(...pts.map((p) => p[1])) };
}

const CURSORS: Record<ResizeHandle, string> = { n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize' };
export const cursorForHandle = (h: HandleId): string => (h === 'rotate' ? 'grab' : CURSORS[h]);
