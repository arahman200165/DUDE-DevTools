/**
 * The transient drag layer (PD-233, required by the Milestone 966 spike): while a selection is dragged, resized or rotated, the selected elements are drawn on the overlay canvas from their cached
 * `Path2D`s under a transform and are excluded from tile rasterisation, so a drag never re-rasterises tiles. The transform is written to Yjs on drop (the caller's job) and the tiles are invalidated once.
 *
 * Connectors bound to a moved element follow it, so they join the layer too (and a selected connector's free ends move with the matrix). The layer owns no pixels: `paintTransient` draws into any
 * `PaintContext`, which is what lets the specs run it against a recording fake.
 */
import { resolveConnector, type ElementLookup } from '../connectors.js';
import { applyToPoint, boundsOfPoints, IDENTITY, multiply, padBounds } from '../geometry.js';
import { cullDetail } from '../spatial-index.js';
import type { CanvasStore } from '../store.js';
import type { Bounds, CanvasElement, Matrix, Vec } from '../types.js';
import { paintElement, type PaintContext, type PaintEnv } from './element-painters.js';
import type { Camera } from './viewport.js';

/** The IDs a transient drag of `selected` must draw on the overlay: the selected elements that exist, and the connectors bound to one of them. */
export function transientIds(store: Pick<CanvasStore, 'has' | 'list'>, selected: Iterable<string>): { moved: Set<string>; followers: Set<string> } {
  const moved = new Set<string>();
  for (const id of selected) if (store.has(id)) moved.add(id);
  const followers = new Set<string>();
  if (moved.size > 0)
    for (const el of store.list()) {
      if (el.kind !== 'connector' || moved.has(el.id)) continue;
      if ((el.bindA && moved.has(el.bindA.id)) || (el.bindB && moved.has(el.bindB.id))) followers.add(el.id);
    }
  return { moved, followers };
}

/** An element as it will be once `m` is applied after its own transform. A connector's free end points move too (a bound end follows its target through the lookup instead). */
export function movedElement(el: CanvasElement, m: Readonly<Matrix>): CanvasElement {
  const out: CanvasElement = { ...el, transform: multiply(el.transform ?? IDENTITY, m) };
  if (el.kind === 'connector') {
    if (el.pointA) out.pointA = applyToPoint(m, el.pointA[0], el.pointA[1]);
    if (el.pointB) out.pointB = applyToPoint(m, el.pointB[0], el.pointB[1]);
  }
  return out;
}

/** The box that holds `b` after `m`. */
export function transformBounds(b: Bounds, m: Readonly<Matrix>): Bounds {
  const pts: Vec[] = [applyToPoint(m, b.x0, b.y0), applyToPoint(m, b.x1, b.y0), applyToPoint(m, b.x0, b.y1), applyToPoint(m, b.x1, b.y1)];
  return { x0: Math.min(...pts.map((p) => p[0])), y0: Math.min(...pts.map((p) => p[1])), x1: Math.max(...pts.map((p) => p[0])), y1: Math.max(...pts.map((p) => p[1])) };
}

export class TransientLayer {
  private selected = new Set<string>();
  private followerIds = new Set<string>();
  private ordered: CanvasElement[] = [];
  private current: Matrix = [...IDENTITY] as Matrix;
  private active = false;
  private settling = false;

  /** The elements drawn on the overlay and skipped by the tiles. */
  get excluded(): ReadonlySet<string> {
    return this.active && !this.settling ? this.all() : NONE;
  }

  /** The selected elements (not the followers). */
  get moving(): ReadonlySet<string> {
    return this.active ? this.selected : NONE;
  }

  get isActive(): boolean {
    return this.active;
  }

  /** The drag ended and the committed elements are still drawn on the overlay (at their committed place, from the store) until the tiles that hold them again are rasterised, so they never blink out. */
  get isSettling(): boolean {
    return this.settling;
  }

  get matrix(): Readonly<Matrix> {
    return this.current;
  }

  private all(): Set<string> {
    return new Set([...this.selected, ...this.followerIds]);
  }

  /** Start a drag of `ids`. Returns the IDs now excluded from the tiles (selected and followers). */
  begin(store: Pick<CanvasStore, 'has' | 'list' | 'get'>, ids: Iterable<string>): ReadonlySet<string> {
    const { moved, followers } = transientIds(store, ids);
    this.selected = moved;
    this.followerIds = followers;
    this.current = [...IDENTITY] as Matrix;
    this.settling = false;
    this.active = moved.size > 0;
    this.refresh(store);
    return this.excluded;
  }

  /** Re-read the elements (a remote change arrived mid-drag) in the draw order. */
  refresh(store: Pick<CanvasStore, 'list'>): void {
    this.ordered = this.active ? store.list().filter((el) => this.selected.has(el.id) || this.followerIds.has(el.id)) : [];
  }

  /** The drag is over and the caller has committed (or abandoned) it: stop excluding the elements from the tiles and draw them from the store, unmoved, until `end()`. */
  settle(store: Pick<CanvasStore, 'list'>): void {
    if (!this.active) return;
    this.settling = true;
    this.current = [...IDENTITY] as Matrix;
    this.refresh(store);
  }

  setMatrix(m: Readonly<Matrix>): void {
    if (this.settling) return;
    if (m.length === 6 && m.every(Number.isFinite)) this.current = [...m] as Matrix;
  }

  end(): void {
    this.active = false;
    this.settling = false;
    this.selected = new Set();
    this.followerIds = new Set();
    this.ordered = [];
    this.current = [...IDENTITY] as Matrix;
  }

  /** The lookup that sees the moving elements where the drag has put them, so a bound connector resolves to the moved target. */
  lookup(base: ElementLookup): ElementLookup {
    if (!this.active) return base;
    const m = this.current;
    return (id) => {
      const el = base(id);
      return el && this.selected.has(id) ? movedElement(el, m) : el;
    };
  }

  /**
   * Draw the moving elements into `ctx` (the overlay) for a camera. `boundsOf` gives each element's committed world bounds (the index's); an element wholly outside `visible` is skipped.
   * Returns how many were drawn.
   */
  paint(ctx: PaintContext, cam: Camera, dpr: number, visible: Bounds, boundsOf: (id: string) => Bounds | undefined, env: PaintEnv): number {
    if (!this.active) return 0;
    const m = this.current;
    const lookup = this.lookup(env.lookup);
    const scaled: PaintEnv = { ...env, lookup };
    const scale = cam.zoom * dpr;
    const target = { ctx, base: [scale, 0, 0, scale, cam.tx * dpr, cam.ty * dpr] as Matrix, scale };
    let drawn = 0;
    for (const el of this.ordered) {
      const isMoving = this.selected.has(el.id);
      const shown = isMoving ? movedElement(el, m) : el;
      let bounds: Bounds;
      if (el.kind === 'connector') bounds = connectorBoundsOf(shown, lookup);
      else {
        const committed = boundsOf(el.id);
        if (!committed) continue;
        bounds = isMoving ? transformBounds(committed, m) : committed;
      }
      if (bounds.x1 < visible.x0 || bounds.x0 > visible.x1 || bounds.y1 < visible.y0 || bounds.y0 > visible.y1) continue;
      if (paintElement(target, shown, bounds, cullDetail(el.kind, bounds, cam.zoom), scaled)) drawn++;
    }
    return drawn;
  }
}

const NONE: ReadonlySet<string> = new Set();

/** A connector's bounds with its ends resolved through the moved lookup (padded for the arrowhead). */
function connectorBoundsOf(el: CanvasElement, lookup: ElementLookup): Bounds {
  const r = resolveConnector(el, lookup);
  return padBounds(boundsOfPoints([r.a, r.b]), 8);
}
