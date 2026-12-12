/**
 * The selection of a canvas (PD-233, Milestone 991 part B): the set of selected element IDs with click, shift-click, marquee, select-all and select-within-frame. The model is plain data with a
 * change listener; the pointer controller drives it and the overlay reads it. It never writes to Yjs.
 */
import type { CanvasIndex } from '../spatial-index.js';
import type { CanvasStore } from '../store.js';
import type { Bounds, CanvasElement } from '../types.js';

export type SelectionListener = (ids: ReadonlySet<string>) => void;

export class SelectionModel {
  private current: ReadonlySet<string> = new Set();
  private order: string[] = [];
  private readonly listeners = new Set<SelectionListener>();

  get ids(): ReadonlySet<string> {
    return this.current;
  }

  get size(): number {
    return this.current.size;
  }

  /** The selected IDs in the order they were selected. */
  list(): readonly string[] {
    return this.order;
  }

  /** The most recently selected element, or undefined. */
  get primary(): string | undefined {
    return this.order[this.order.length - 1];
  }

  has(id: string): boolean {
    return this.current.has(id);
  }

  onChange(listener: SelectionListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private commit(next: string[]): boolean {
    const unique = Array.from(new Set(next));
    if (unique.length === this.order.length && unique.every((id, i) => id === this.order[i])) return false;
    this.order = unique;
    this.current = new Set(unique);
    for (const l of [...this.listeners]) l(this.current);
    return true;
  }

  set(ids: Iterable<string>): boolean {
    return this.commit([...ids]);
  }

  add(ids: Iterable<string>): boolean {
    return this.commit([...this.order, ...ids]);
  }

  remove(ids: Iterable<string>): boolean {
    const drop = new Set(ids);
    return this.commit(this.order.filter((id) => !drop.has(id)));
  }

  toggle(id: string): boolean {
    return this.has(id) ? this.remove([id]) : this.add([id]);
  }

  clear(): boolean {
    return this.commit([]);
  }

  /** Drop the IDs that no longer exist (a remote delete). Returns true when something was dropped. */
  prune(store: Pick<CanvasStore, 'has'>): boolean {
    return this.commit(this.order.filter((id) => store.has(id)));
  }
}

export interface ClickPick {
  /** The element under the pointer, topmost first (what `CanvasIndex.hitTest` found), or undefined for empty space. */
  hit: string | undefined;
  shift: boolean;
}

/**
 * Apply a click to a selection: a plain click selects the one element under it (or clears on empty space), Shift toggles it and keeps the rest (and leaves the selection alone on empty space).
 * Returns what the click did, for the controller to decide whether a drag may start.
 */
export function applyClick(sel: SelectionModel, pick: ClickPick): 'selected' | 'toggled' | 'cleared' | 'kept' {
  if (pick.hit === undefined) {
    if (pick.shift) return 'kept';
    sel.clear();
    return 'cleared';
  }
  if (pick.shift) {
    sel.toggle(pick.hit);
    return 'toggled';
  }
  if (!sel.has(pick.hit)) sel.set([pick.hit]);
  return 'selected';
}

export type MarqueeMode = 'contain' | 'intersect';

/**
 * The marquee's mode follows its direction, as in most editors: dragging left to right selects what the box fully contains, dragging right to left selects whatever it touches.
 */
export const marqueeModeFor = (startX: number, endX: number): MarqueeMode => (endX >= startX ? 'contain' : 'intersect');

/** The box between two world points. */
export const rectBetween = (ax: number, ay: number, bx: number, by: number): Bounds => ({ x0: Math.min(ax, bx), y0: Math.min(ay, by), x1: Math.max(ax, bx), y1: Math.max(ay, by) });

export interface MarqueeOptions {
  /** Skip these (the elements that are not selectable: none today; a locked layer later). */
  filter?: (el: CanvasElement) => boolean;
}

/**
 * The elements a marquee selects, in draw order. A frame is selected only when the box takes in the whole frame (its title strip included), never merely by crossing it, so a marquee started
 * inside a frame picks the frame's children without grabbing the frame.
 */
export function marqueeSelect(index: CanvasIndex, rect: Bounds, mode: MarqueeMode, opt: MarqueeOptions = {}): string[] {
  const out: string[] = [];
  for (const el of index.select(rect, mode)) {
    if (opt.filter && !opt.filter(el)) continue;
    if (el.kind === 'frame' && mode === 'intersect') {
      const b = index.boundsOf(el.id);
      if (!b || !(rect.x0 <= b.x0 && rect.y0 <= b.y0 && rect.x1 >= b.x1 && rect.y1 >= b.y1)) continue;
    }
    out.push(el.id);
  }
  return out;
}

/** Every element, in draw order. */
export function selectAllIds(store: Pick<CanvasStore, 'list'>): string[] {
  return store.list().map((e) => e.id);
}

/** The descendants of a frame (children, their children...) in draw order, not the frame itself. */
export function selectWithinFrame(store: Pick<CanvasStore, 'descendantsOf' | 'list'>, frameId: string): string[] {
  const inside = new Set(store.descendantsOf([frameId]));
  return store.list()
    .filter((e) => inside.has(e.id))
    .map((e) => e.id);
}

/**
 * The elements a drag really moves: the selection, plus the descendants of every selected frame (a frame carries its children) and the overlay ink of every selected or carried image. Connectors are not added here; the transient layer follows them.
 */
export function movingSet(store: Pick<CanvasStore, 'descendantsOf' | 'get' | 'has'> & Partial<Pick<CanvasStore, 'overlaysOf'>>, ids: Iterable<string>): string[] {
  const set = new Set<string>();
  const frames: string[] = [];
  for (const id of ids) {
    if (!store.has(id)) continue;
    set.add(id);
    if (store.get(id)?.kind === 'frame') frames.push(id);
  }
  if (frames.length > 0) for (const d of store.descendantsOf(frames)) set.add(d);
  // an image carries the ink drawn on it (Milestone 992), also when it sits inside a dragged frame
  if (store.overlaysOf) {
    const images = [...set].filter((id) => store.get(id)?.kind === 'image');
    if (images.length > 0) for (const o of store.overlaysOf(images)) set.add(o);
  }
  return [...set];
}
