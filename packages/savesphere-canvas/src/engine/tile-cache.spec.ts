import { describe, expect, it } from 'vitest';
import { FakeSurface, fakeSurfaceFactory } from './__fixtures__/recording-context.js';
import {
  MAX_TILES,
  SurfacePool,
  TILE_SIZE,
  TileCache,
  levelScale,
  planTiles,
  runWithinBudget,
  tileBounds,
  tileDestination,
  tileKey,
  tileLevel,
  tileWorldSize,
  tilesForBounds,
} from './tile-cache.js';

describe('levels', () => {
  it('are quarter octaves: a level is 19 % more than the one below', () => {
    expect(levelScale(0)).toBe(1);
    expect(levelScale(4)).toBeCloseTo(2);
    expect(levelScale(1) / levelScale(0)).toBeCloseTo(1.1892, 3);
  });

  it('are chosen from the zoom times the pixel ratio, so a tile is about 512 device pixels', () => {
    expect(tileLevel(1, 1)).toBe(0);
    expect(tileLevel(1, 2)).toBe(4);
    expect(tileLevel(0.5, 2)).toBe(0);
    expect(tileLevel(8, 1)).toBe(12);
    expect(tileLevel(0.1, 1)).toBe(-13);
    expect(tileLevel(0, 1)).toBeLessThan(-50);
    // within an eighth of an octave of the zoom, whatever it is
    for (const z of [0.1, 0.13, 0.37, 0.8, 1, 1.9, 3.3, 8]) {
      const ratio = levelScale(tileLevel(z, 1)) / z;
      expect(ratio).toBeGreaterThanOrEqual(Math.pow(2, -1 / 8) - 1e-9);
      expect(ratio).toBeLessThanOrEqual(Math.pow(2, 1 / 8) + 1e-9);
    }
  });

  it('tile world size and bounds follow the level', () => {
    expect(tileWorldSize(0)).toBe(TILE_SIZE);
    expect(tileWorldSize(4)).toBeCloseTo(TILE_SIZE / 2);
    expect(tileBounds(0, 1, -1)).toEqual({ x0: 512, y0: -512, x1: 1024, y1: 0 });
    expect(tileKey(3, -2, 5)).toBe('3:-2:5');
  });

  it('lists the tiles a rectangle touches, row by row, and caps a hostile one', () => {
    const tiles = tilesForBounds(0, { x0: -10, y0: 0, x1: 600, y1: 10 });
    expect(tiles.map((t) => [t.i, t.j])).toEqual([[-1, 0], [0, 0], [1, 0]]);
    expect(tilesForBounds(0, { x0: 0, y0: 0, x1: 1e9, y1: 1e9 }, 10)).toHaveLength(10);
    expect(tilesForBounds(0, { x0: NaN, y0: 0, x1: 1, y1: 1 })).toEqual([]);
  });
});

describe('the tile cache', () => {
  const coord = (i: number, j = 0, L = 0) => ({ L, i, j });
  const make = (max = 4) => {
    const released: string[] = [];
    const cache = new TileCache<string>({ maxTiles: max, release: (s) => released.push(s) });
    return { cache, released };
  };

  it('is capped at 180 tiles by default', () => {
    expect(new TileCache().maxTiles).toBe(180);
    expect(MAX_TILES).toBe(180);
  });

  it('evicts the least recently used tile and releases its surface', () => {
    const { cache, released } = make(3);
    cache.put(coord(0), 'a', 1);
    cache.put(coord(1), 'b', 2);
    cache.put(coord(2), 'c', 3);
    cache.get(tileKey(0, 0, 0), 4); // a is now the newest
    cache.put(coord(3), 'd', 5);
    expect(cache.size).toBe(3);
    expect(cache.has(tileKey(0, 1, 0))).toBe(false);
    expect(released).toEqual(['b']);
    expect(cache.has(tileKey(0, 0, 0))).toBe(true);
  });

  it('never grows past the cap, however many are added', () => {
    const { cache } = make(5);
    for (let i = 0; i < 100; i++) cache.put(coord(i), `s${i}`, i);
    expect(cache.size).toBe(5);
  });

  it('prefers to evict a tile not used this frame, but evicts one used this frame when it must', () => {
    const { cache, released } = make(2);
    cache.put(coord(0), 'old', 1);
    cache.put(coord(1), 'now1', 9);
    cache.put(coord(2), 'now2', 9);
    expect(released).toEqual(['old']);
    cache.put(coord(3), 'now3', 9);
    expect(cache.size).toBe(2);
    expect(released).toHaveLength(2);
  });

  it('replaces a tile with the same key and releases the old surface', () => {
    const { cache, released } = make(3);
    cache.put(coord(0), 'a', 1);
    cache.put(coord(0), 'a2', 2);
    expect(cache.size).toBe(1);
    expect(released).toEqual(['a']);
  });

  it('invalidates by bounds at every cached level, old and new', () => {
    const { cache, released } = make(50);
    // the same world area at three levels, plus a tile far away
    cache.put({ L: 0, i: 0, j: 0 }, 'L0', 1);
    cache.put({ L: 4, i: 0, j: 0 }, 'L4', 1);
    cache.put({ L: -4, i: 0, j: 0 }, 'L-4', 1);
    cache.put({ L: 0, i: 9, j: 9 }, 'far', 1);
    const keys = cache.invalidate({ x0: 10, y0: 10, x1: 20, y1: 20 });
    expect(keys.sort()).toEqual([tileKey(-4, 0, 0), tileKey(0, 0, 0), tileKey(4, 0, 0)].sort());
    expect(released.sort()).toEqual(['L-4', 'L0', 'L4']);
    expect(cache.has(tileKey(0, 9, 9))).toBe(true);
  });

  it('invalidates the neighbour a pixel of bleed reaches into, and only that', () => {
    const { cache } = make(50);
    cache.put({ L: 0, i: 1, j: 0 }, 'right', 1); // x from 512
    cache.put({ L: 0, i: 2, j: 0 }, 'further', 1); // x from 1024
    const gone = cache.invalidate({ x0: 500, y0: 10, x1: 511, y1: 20 });
    expect(gone).toEqual([tileKey(0, 1, 0)]);
  });

  it('clears and releases everything', () => {
    const { cache, released } = make(10);
    cache.put(coord(0), 'a', 1);
    cache.put(coord(1), 'b', 1);
    cache.clear();
    expect(cache.size).toBe(0);
    expect(released.sort()).toEqual(['a', 'b']);
  });
});

describe('scheduling', () => {
  it('splits needed tiles into cached and missing and orders the missing nearest the centre first', () => {
    const needed = tilesForBounds(0, { x0: 0, y0: 0, x1: 2047, y1: 1023 }); // 4 x 2
    const have = new Set([tileKey(0, 0, 0)]);
    const plan = planTiles(needed, (k) => have.has(k), { ci: 2, cj: 0.5 });
    expect(plan.present.map((t) => [t.i, t.j])).toEqual([[0, 0]]);
    expect(plan.missing).toHaveLength(7);
    expect(plan.missing.slice(0, 2).map((t) => t.i).sort()).toEqual([1, 2]);
    expect(plan.missing.slice(0, 4).every((t) => t.i === 1 || t.i === 2)).toBe(true);
    expect(plan.missing[plan.missing.length - 1]!.i).toBe(3);
  });

  it('orders ties deterministically', () => {
    const a = planTiles(tilesForBounds(0, { x0: 0, y0: 0, x1: 1023, y1: 1023 }), () => false, { ci: 1, cj: 1 });
    const b = planTiles([...tilesForBounds(0, { x0: 0, y0: 0, x1: 1023, y1: 1023 })].reverse(), () => false, { ci: 1, cj: 1 });
    expect(a.missing).toEqual(b.missing);
  });

  it('runs within the budget but always makes at least one', () => {
    let clock = 0;
    const now = () => clock;
    const made: number[] = [];
    const slow = (n: number) => {
      made.push(n);
      clock += 5;
    };
    expect(runWithinBudget([1, 2, 3, 4], slow, { budgetMs: 8, now })).toBe(2);
    expect(made).toEqual([1, 2]);
    made.length = 0;
    expect(runWithinBudget([1, 2, 3], slow, { budgetMs: 0, now })).toBe(1);
    expect(runWithinBudget([], slow, { budgetMs: 8, now })).toBe(0);
    clock = 0;
    const fast: number[] = [];
    expect(runWithinBudget([1, 2, 3], (n) => fast.push(n), { budgetMs: 8, now })).toBe(3);
  });

  it('places neighbouring tiles with no seam and no overlap at any zoom', () => {
    for (const zoom of [0.1, 0.37, 1, 1.3, 7.9]) {
      const L = tileLevel(zoom, 2);
      const cam = { tx: 13.3, ty: -7.7, zoom };
      for (let i = -2; i < 3; i++) {
        const a = tileDestination({ L, i, j: 0 }, cam, 2);
        const b = tileDestination({ L, i: i + 1, j: 0 }, cam, 2);
        expect(a.x + a.w).toBe(b.x);
      }
    }
  });
});

describe('the surface pool', () => {
  it('reuses a released surface instead of making another', () => {
    const before = FakeSurface.created;
    const pool = new SurfacePool(fakeSurfaceFactory);
    const a = pool.acquire();
    expect([a.width, a.height]).toEqual([TILE_SIZE, TILE_SIZE]);
    pool.release(a);
    expect(pool.available).toBe(1);
    expect(pool.acquire()).toBe(a);
    expect(pool.created).toBe(1);
    expect(FakeSurface.created - before).toBe(1);
  });
});
