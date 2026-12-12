/**
 * The tile layer's bookkeeping (PD-233, amended by the Milestone 966 spike): 512 px tiles at quarter-octave zoom levels (steps of 19 %), cached per (level, tile) and capped at 180 tiles
 * (180 MiB of raster), invalidated by world bounds at every cached level, and rasterised on a budget (up to 8 ms a frame, at least one tile), the tile nearest the centre of the view first.
 *
 * This file is pure logic over a generic surface handle: the raster itself goes through an injected `TileSurface` factory, so the same code serves an `OffscreenCanvas`, an `HTMLCanvasElement` and the
 * specs' fake. A tile at level `L` maps the world to its surface at `2^(L/4)` surface pixels per world unit, so it covers `512 / 2^(L/4)` world units on a side and tile `(i, j)` starts at `(i, j)` times that.
 */
import type { Bounds } from '../types.js';
import type { PaintContext } from './element-painters.js';

export const TILE_SIZE = 512;
export const MAX_TILES = 180;
/** Milliseconds of tile raster a frame may spend; at least one tile is always made so the view always converges. */
export const TILE_BUDGET_MS = 8;
export const LEVELS_PER_OCTAVE = 4;
/** Surface pixels of bleed around a tile when it picks its elements, so an antialiased edge is never cut at a seam. */
export const TILE_BLEED_PX = 2;
/** The most tiles one frame ever asks for (a 16K view at 2x is about 300), so a hostile size cannot ask for millions. */
export const MAX_NEEDED_TILES = 400;

/** A tile's surface: what `rasterTile` draws on and what the view then copies to the screen. */
export interface TileSurface {
  readonly width: number;
  readonly height: number;
  context(): PaintContext;
  /** What `drawImage` takes (the canvas itself). */
  readonly source: unknown;
}

export type TileSurfaceFactory = (width: number, height: number) => TileSurface;

export interface TileCoord {
  L: number;
  i: number;
  j: number;
}

/** The level for a zoom on a display of `dpr` device pixels per CSS pixel: tiles are about 512 device pixels whatever the zoom. */
export const tileLevel = (zoom: number, dpr: number): number => Math.round(LEVELS_PER_OCTAVE * Math.log2(Math.max(zoom, 1e-6) * Math.max(dpr, 1e-6)));

/** Surface pixels per world unit at a level. */
export const levelScale = (level: number): number => Math.pow(2, level / LEVELS_PER_OCTAVE);

/** World units along one side of a tile at a level. */
export const tileWorldSize = (level: number): number => TILE_SIZE / levelScale(level);

export const tileKey = (L: number, i: number, j: number): string => `${L}:${i}:${j}`;

/** The world rectangle of a tile. */
export function tileBounds(L: number, i: number, j: number): Bounds {
  const tw = tileWorldSize(L);
  return { x0: i * tw, y0: j * tw, x1: (i + 1) * tw, y1: (j + 1) * tw };
}

/** The tiles of a level that a world rectangle touches, row by row. Capped at `MAX_NEEDED_TILES`. */
export function tilesForBounds(L: number, b: Bounds, cap: number = MAX_NEEDED_TILES): TileCoord[] {
  const tw = tileWorldSize(L);
  const i0 = Math.floor(b.x0 / tw);
  const i1 = Math.floor(b.x1 / tw);
  const j0 = Math.floor(b.y0 / tw);
  const j1 = Math.floor(b.y1 / tw);
  const out: TileCoord[] = [];
  if (![i0, i1, j0, j1].every(Number.isFinite)) return out;
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) {
      if (out.length >= cap) return out;
      out.push({ L, i, j });
    }
  return out;
}

export interface TileEntry<S> extends TileCoord {
  key: string;
  surface: S;
  /** The frame number of the last frame that drew it. */
  used: number;
}

export interface TileCacheOptions<S> {
  maxTiles?: number;
  /** Called with a tile's surface when it leaves the cache (evicted, invalidated or cleared), so it can go back to a pool. */
  release?: (surface: S) => void;
}

/** A least-recently-used cache of rasterised tiles. A tile used this frame is the last to go. */
export class TileCache<S> {
  private readonly tiles = new Map<string, TileEntry<S>>();
  readonly maxTiles: number;
  private readonly release: ((surface: S) => void) | undefined;

  constructor(opt: TileCacheOptions<S> = {}) {
    this.maxTiles = Math.max(1, opt.maxTiles ?? MAX_TILES);
    this.release = opt.release;
  }

  get size(): number {
    return this.tiles.size;
  }

  has(key: string): boolean {
    return this.tiles.has(key);
  }

  keys(): string[] {
    return Array.from(this.tiles.keys());
  }

  entries(): TileEntry<S>[] {
    return Array.from(this.tiles.values());
  }

  /** The tile, marking it used in `frame`. */
  get(key: string, frame: number): TileEntry<S> | undefined {
    const t = this.tiles.get(key);
    if (t) t.used = frame;
    return t;
  }

  /** Add a tile, evicting the least recently used first when the cache is full. Replaces a tile with the same key. */
  put(coord: TileCoord, surface: S, frame: number): TileEntry<S> {
    const key = tileKey(coord.L, coord.i, coord.j);
    const old = this.tiles.get(key);
    if (old) this.drop(old);
    while (this.tiles.size >= this.maxTiles) if (!this.evictOne(frame)) break;
    const entry: TileEntry<S> = { key, L: coord.L, i: coord.i, j: coord.j, surface, used: frame };
    this.tiles.set(key, entry);
    return entry;
  }

  private drop(t: TileEntry<S>): void {
    this.tiles.delete(t.key);
    this.release?.(t.surface);
  }

  /** Remove the least recently used tile, preferring one not used in `frame`. Returns false when the cache is empty. */
  private evictOne(frame: number): boolean {
    let victim: TileEntry<S> | undefined;
    for (const t of this.tiles.values()) {
      const better = !victim || (t.used < frame ? (victim.used >= frame || t.used < victim.used) : victim.used >= frame && t.used < victim.used);
      if (better) victim = t;
    }
    if (!victim) return false;
    this.drop(victim);
    return true;
  }

  /**
   * Drop every tile, at every level, that the world rectangle touches (the surfaces are released), and return their keys. A tile is padded by `TILE_BLEED_PX` surface pixels so an element
   * that spills a pixel into the neighbouring tile invalidates it too.
   */
  invalidate(b: Bounds): string[] {
    const gone: TileEntry<S>[] = [];
    for (const t of this.tiles.values()) {
      const tw = tileWorldSize(t.L);
      const pad = TILE_BLEED_PX / levelScale(t.L);
      const x0 = t.i * tw - pad;
      const y0 = t.j * tw - pad;
      if (b.x1 >= x0 && b.x0 <= x0 + tw + 2 * pad && b.y1 >= y0 && b.y0 <= y0 + tw + 2 * pad) gone.push(t);
    }
    for (const t of gone) this.drop(t);
    return gone.map((t) => t.key);
  }

  clear(): void {
    for (const t of Array.from(this.tiles.values())) this.drop(t);
  }
}

/** A pool of surfaces of the tile size, so an evicted tile's raster memory is reused and not garbage collected and re-allocated. */
export class SurfacePool {
  private readonly free: TileSurface[] = [];
  /** Surfaces made by the factory over the pool's life (the allocation count, for the benchmark). */
  created = 0;

  constructor(
    private readonly factory: TileSurfaceFactory,
    private readonly size: number = TILE_SIZE,
  ) {}

  acquire(): TileSurface {
    const reused = this.free.pop();
    if (reused) return reused;
    this.created++;
    return this.factory(this.size, this.size);
  }

  release(surface: TileSurface): void {
    if (this.free.length < 64) this.free.push(surface);
  }

  get available(): number {
    return this.free.length;
  }
}

// ---- scheduling -----------------------------------------------------------------------------------------------------------------------------------------

export interface TilePlan {
  /** The needed tiles that are cached. */
  present: TileCoord[];
  /** The needed tiles that are not, nearest the centre first. */
  missing: TileCoord[];
}

/** Split the needed tiles into the cached and the missing; the missing ones are ordered by their distance (in tile units) from the view centre `(ci, cj)`. */
export function planTiles(needed: readonly TileCoord[], has: (key: string) => boolean, centre: { ci: number; cj: number }): TilePlan {
  const present: TileCoord[] = [];
  const missing: TileCoord[] = [];
  for (const t of needed) (has(tileKey(t.L, t.i, t.j)) ? present : missing).push(t);
  const dist = (t: TileCoord): number => Math.hypot(t.i + 0.5 - centre.ci, t.j + 0.5 - centre.cj);
  missing.sort((a, b) => dist(a) - dist(b) || a.j - b.j || a.i - b.i);
  return { present, missing };
}

export interface BudgetOptions {
  budgetMs: number;
  now: () => number;
}

/**
 * Run `work` over `queue` in order until the budget is spent, always doing at least one item so the view converges even when one tile alone costs more than the budget. Returns how many ran
 * (the caller keeps the rest for the next frame).
 */
export function runWithinBudget<T>(queue: readonly T[], work: (item: T) => void, opt: BudgetOptions): number {
  const start = opt.now();
  let done = 0;
  for (const item of queue) {
    if (done > 0 && opt.now() - start >= opt.budgetMs) break;
    work(item);
    done++;
  }
  return done;
}

/** Where, in the screen's device pixels, a tile lands for a camera: rounded at both edges so neighbouring tiles meet with no seam and no overlap. */
export function tileDestination(coord: TileCoord, cam: { tx: number; ty: number; zoom: number }, dpr: number): { x: number; y: number; w: number; h: number } {
  const tw = tileWorldSize(coord.L);
  const x0 = Math.round((coord.i * tw * cam.zoom + cam.tx) * dpr);
  const y0 = Math.round((coord.j * tw * cam.zoom + cam.ty) * dpr);
  const x1 = Math.round(((coord.i + 1) * tw * cam.zoom + cam.tx) * dpr);
  const y1 = Math.round(((coord.j + 1) * tw * cam.zoom + cam.ty) * dpr);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
