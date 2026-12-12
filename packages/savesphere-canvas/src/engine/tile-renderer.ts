/**
 * Rasterising one tile (PD-233): the elements that touch the tile, in the draw order, each painted at the level of detail the tile's scale calls for. Elements in `exclude` (the selection while it is
 * dragged, resized or rotated: the transient layer draws them, PD-233) are skipped, so a drag never re-rasterises a tile under the moving selection.
 */
import { CULL_THRESHOLDS } from '../constants.js';
import type { CullDetail } from '../spatial-index.js';
import type { Bounds, CanvasElement, ElementKind, Matrix } from '../types.js';
import { paintElement, type PaintEnv } from './element-painters.js';
import { TILE_BLEED_PX, TILE_SIZE, levelScale, tileBounds, type TileCoord, type TileSurface } from './tile-cache.js';

/** A text or card element is a placeholder in the tile up to this factor wider than the DOM threshold, so the zoom levels and the DOM layer never leave it undrawn between them (a level's scale differs from the camera's by up to 9 %). */
export const PLACEHOLDER_SLACK = 1.1;

/** What a tile draws for an element of `bounds` at `cssPerUnit` CSS pixels per world unit: a dot under 2 px, a placeholder for text and cards under 36 px (with `PLACEHOLDER_SLACK`), else the element. */
export function tileDetail(kind: ElementKind, bounds: Bounds, cssPerUnit: number): CullDetail {
  const px = Math.max(bounds.x1 - bounds.x0, bounds.y1 - bounds.y0) * cssPerUnit;
  if (px < CULL_THRESHOLDS.dotPx) return 'dot';
  if ((kind === 'text' || kind === 'card') && px < CULL_THRESHOLDS.placeholderPx * PLACEHOLDER_SLACK) return 'placeholder';
  return 'full';
}

/** What a tile reads: the elements in a rectangle in the draw order, and their bounds. `CanvasIndex` is one. */
export interface TileSource {
  query(rect: Bounds): CanvasElement[];
  boundsOf(id: string): Bounds | undefined;
}

export interface RasterOptions {
  /** Device pixels per CSS pixel (the level is chosen from the zoom times this, so the detail thresholds are in CSS pixels). */
  dpr: number;
  exclude?: ReadonlySet<string>;
}

export interface RasterResult {
  /** The elements the tile's rectangle touches (before exclusion). */
  candidates: number;
  /** The elements actually painted. */
  drawn: number;
}

/** The matrix from world units to a tile's surface pixels. */
export function tileBase(coord: TileCoord): Matrix {
  const s = levelScale(coord.L);
  const b = tileBounds(coord.L, coord.i, coord.j);
  return [s, 0, 0, s, -b.x0 * s, -b.y0 * s];
}

/** Clear a tile's surface and paint it. */
export function rasterTile(surface: TileSurface, coord: TileCoord, source: TileSource, env: PaintEnv, opt: RasterOptions): RasterResult {
  const ctx = surface.context();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, TILE_SIZE, TILE_SIZE);
  const s = levelScale(coord.L);
  const b = tileBounds(coord.L, coord.i, coord.j);
  const bleed = TILE_BLEED_PX / s;
  const items = source.query({ x0: b.x0 - bleed, y0: b.y0 - bleed, x1: b.x1 + bleed, y1: b.y1 + bleed });
  const target = { ctx, base: tileBase(coord), scale: s };
  const cssPerUnit = s / Math.max(opt.dpr, 1e-6);
  let drawn = 0;
  for (const el of items) {
    if (opt.exclude?.has(el.id)) continue;
    const bounds = source.boundsOf(el.id);
    if (!bounds) continue;
    if (paintElement(target, el, bounds, tileDetail(el.kind, bounds, cssPerUnit), env)) drawn++;
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  return { candidates: items.length, drawn };
}
