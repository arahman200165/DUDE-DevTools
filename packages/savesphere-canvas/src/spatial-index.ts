/**
 * The spatial index of a canvas: an `rbush` tree of element bounds, kept up to date from the store's change notifications
 * (one remove and one insert per changed element, plus the connectors bound to it), with range queries for culling and exact
 * hit tests. Query results are in the draw order (z, ID).
 */
import RBush from 'rbush';
import { CULL_THRESHOLDS } from './constants.js';
import { elementBounds, hitElement, type HitOptions } from './element-geometry.js';
import { boundsContain, boundsIntersect, padBounds } from './geometry.js';
import type { CanvasStore } from './store.js';
import { compareZ } from './order.js';
import type { Bounds, CanvasElement, ChangeSet, ElementKind } from './types.js';

interface Item {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  id: string;
}

/** How much of an element a renderer needs at a zoom: one filled rectangle, a placeholder in the tile (text and cards), or the real thing. */
export type CullDetail = 'dot' | 'placeholder' | 'full';

/** The level of detail for an element of these world bounds at `scale` screen pixels per world unit (PD-233: under 2 px a dot, text and cards under 36 px a placeholder). */
export function cullDetail(kind: ElementKind, bounds: Bounds, scale: number): CullDetail {
  const px = Math.max(bounds.x1 - bounds.x0, bounds.y1 - bounds.y0) * scale;
  if (px < CULL_THRESHOLDS.dotPx) return 'dot';
  if ((kind === 'text' || kind === 'card') && px < CULL_THRESHOLDS.placeholderPx) return 'placeholder';
  return 'full';
}

export interface CullEntry {
  element: CanvasElement;
  bounds: Bounds;
  detail: CullDetail;
}

export interface CullOptions {
  /** Screen pixels of margin around the viewport, so panning does not show an edge (default 64). */
  marginPx?: number;
}

export interface CanvasHitOptions extends HitOptions {
  /** Skip elements for which this returns false (a locked layer, a hidden kind). */
  filter?: (el: CanvasElement) => boolean;
}

const toItem = (id: string, b: Bounds): Item => ({ minX: b.x0, minY: b.y0, maxX: b.x1, maxY: b.y1, id });
const toBounds = (i: Item): Bounds => ({ x0: i.minX, y0: i.minY, x1: i.maxX, y1: i.maxY });

export class CanvasIndex {
  private readonly tree = new RBush<Item>(16);
  private readonly items = new Map<string, Item>();
  /** target element ID to the connectors bound to it, so a moved target re-indexes its connectors */
  private readonly followers = new Map<string, Set<string>>();
  /** connector ID to the targets it was registered under */
  private readonly targetsOf = new Map<string, string[]>();
  private readonly off: () => void;

  constructor(readonly store: CanvasStore) {
    this.rebuild();
    this.off = store.onChange((c) => this.apply(c));
  }

  /** Stop following the store. */
  dispose(): void {
    this.off();
    this.tree.clear();
    this.items.clear();
    this.followers.clear();
    this.targetsOf.clear();
  }

  get size(): number {
    return this.items.size;
  }

  /** Drop everything and bulk-load from the store. */
  rebuild(): void {
    this.tree.clear();
    this.items.clear();
    this.followers.clear();
    this.targetsOf.clear();
    const batch: Item[] = [];
    for (const el of this.store.list()) {
      const b = elementBounds(el, this.store.lookup);
      if (!b) continue;
      const item = toItem(el.id, b);
      this.items.set(el.id, item);
      batch.push(item);
      this.register(el);
    }
    this.tree.load(batch);
  }

  private register(el: CanvasElement): void {
    if (el.kind !== 'connector') return;
    const targets = [el.bindA?.id, el.bindB?.id].filter((t): t is string => !!t);
    this.targetsOf.set(el.id, targets);
    for (const t of targets) {
      const set = this.followers.get(t);
      if (set) set.add(el.id);
      else this.followers.set(t, new Set([el.id]));
    }
  }

  private unregister(id: string): void {
    const targets = this.targetsOf.get(id);
    if (!targets) return;
    for (const t of targets) {
      const set = this.followers.get(t);
      set?.delete(id);
      if (set?.size === 0) this.followers.delete(t);
    }
    this.targetsOf.delete(id);
  }

  private upsert(id: string): void {
    const old = this.items.get(id);
    if (old) {
      this.tree.remove(old);
      this.items.delete(id);
    }
    this.unregister(id);
    const el = this.store.get(id);
    if (!el) return;
    this.register(el);
    const b = elementBounds(el, this.store.lookup);
    if (!b) return;
    const item = toItem(id, b);
    this.items.set(id, item);
    this.tree.insert(item);
  }

  private apply(c: ChangeSet): void {
    const dirty = new Set<string>([...c.added, ...c.updated, ...c.removed]);
    for (const id of [...dirty]) for (const f of this.followers.get(id) ?? []) dirty.add(f);
    for (const id of dirty) this.upsert(id);
  }

  /** The indexed bounds of an element. */
  boundsOf(id: string): Bounds | undefined {
    const i = this.items.get(id);
    return i ? toBounds(i) : undefined;
  }

  /** The IDs of elements whose bounds intersect `rect`, in no particular order. */
  queryIds(rect: Bounds): string[] {
    return this.tree.search({ minX: rect.x0, minY: rect.y0, maxX: rect.x1, maxY: rect.y1 }).map((i) => i.id);
  }

  /** The elements whose bounds intersect `rect`, bottom first in the draw order (z, ID). */
  query(rect: Bounds): CanvasElement[] {
    const out: CanvasElement[] = [];
    for (const id of this.queryIds(rect)) {
      const el = this.store.get(id);
      if (el) out.push(el);
    }
    return out.sort((a, b) => compareZ(a.z, a.id, b.z, b.id));
  }

  /** Marquee selection: elements inside `rect` (`contain`) or touching it (`intersect`), bottom first. */
  select(rect: Bounds, mode: 'contain' | 'intersect' = 'contain'): CanvasElement[] {
    return this.query(rect).filter((el) => {
      const b = this.boundsOf(el.id);
      return !!b && (mode === 'intersect' ? boundsIntersect(rect, b) : boundsContain(rect, b));
    });
  }

  /** Every element hit by the point, topmost first. */
  hitTestAll(x: number, y: number, opt: CanvasHitOptions = {}): CanvasElement[] {
    const tol = opt.tolerance ?? 0;
    const hits: CanvasElement[] = [];
    for (const el of this.query({ x0: x - tol, y0: y - tol, x1: x + tol, y1: y + tol })) {
      if (opt.filter && !opt.filter(el)) continue;
      if (hitElement(el, x, y, this.store.lookup, opt)) hits.push(el);
    }
    return hits.reverse();
  }

  /** The topmost element hit by the point, or undefined. */
  hitTest(x: number, y: number, opt: CanvasHitOptions = {}): CanvasElement | undefined {
    return this.hitTestAll(x, y, opt)[0];
  }

  /**
   * The elements to draw for a viewport in world coordinates at `scale` screen pixels per world unit, bottom first, each
   * with its level of detail. Elements outside the viewport (plus the margin) are culled.
   */
  cull(viewport: Bounds, scale: number, opt: CullOptions = {}): CullEntry[] {
    const margin = (opt.marginPx ?? 64) / Math.max(scale, 1e-6);
    const out: CullEntry[] = [];
    for (const element of this.query(padBounds(viewport, margin))) {
      const bounds = this.boundsOf(element.id);
      if (bounds) out.push({ element, bounds, detail: cullDetail(element.kind, bounds, scale) });
    }
    return out;
  }
}
