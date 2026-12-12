import { describe, expect, it } from 'vitest';
import type { Bounds } from '../types.js';
import { computeSnap, constrainToAxis, snapEdgesForHandle } from './snap.js';

const b = (x0: number, y0: number, x1: number, y1: number): Bounds => ({ x0, y0, x1, y1 });

describe('computeSnap', () => {
  it('does nothing without a target in reach', () => {
    const r = computeSnap(b(0, 0, 50, 50), [b(300, 300, 400, 400)], { zoom: 1 });
    expect(r).toMatchObject({ dx: 0, dy: 0, x: 'none', y: 'none', guides: [] });
  });

  it('snaps an edge to an edge within the threshold, on each axis on its own', () => {
    // the moving box's left edge (x = 103) is 3 from the target's left (100); its top (203) is 3 from 200
    const r = computeSnap(b(103, 203, 153, 253), [b(100, 200, 180, 240)], { zoom: 1 });
    expect(r.dx).toBe(-3);
    expect(r.dy).toBe(-3);
    expect(r.x).toBe('element');
  });

  it('snaps centres, and an edge to the opposite edge', () => {
    // centre to centre: moving centre x 75, target centre x 70
    const c = computeSnap(b(50, 0, 100, 10), [b(0, 500, 140, 510)], { zoom: 1, yEdges: [] });
    expect(c.dx).toBe(-5);
    // right edge to the target's left edge
    const e = computeSnap(b(0, 0, 97, 10), [b(100, 500, 200, 510)], { zoom: 1, yEdges: [] });
    expect(e.dx).toBe(3);
  });

  it('measures the threshold in screen pixels: farther in world units when zoomed out', () => {
    const near = b(0, 0, 50, 50);
    const target = b(58, 500, 120, 560); // 8 world units away
    expect(computeSnap(near, [target], { zoom: 1, yEdges: [] }).dx).toBe(0); // 8 px > 6 px
    expect(computeSnap(near, [target], { zoom: 0.5, yEdges: [] }).dx).toBe(8); // 4 px at half zoom
    expect(computeSnap(near, [target], { zoom: 4, yEdges: [] }).dx).toBe(0); // 32 px
    expect(computeSnap(near, [b(51, 500, 120, 560)], { zoom: 4, yEdges: [] }).dx).toBe(1); // 4 px
  });

  it('takes the nearest line when several are in reach', () => {
    const r = computeSnap(b(100, 0, 150, 10), [b(96, 100, 120, 110), b(102, 200, 130, 210)], { zoom: 1, yEdges: [] });
    expect(r.dx).toBe(2);
  });

  it('draws a guide joining the moving box and every box it lines up with', () => {
    const r = computeSnap(b(102, 300, 152, 350), [b(100, 0, 200, 50), b(100, 100, 160, 140)], { zoom: 1, yEdges: [] });
    expect(r.guides).toEqual([{ axis: 'x', at: 100, from: 0, to: 350 }]);
  });

  it('can be limited to the edges a resize drags', () => {
    const only = computeSnap(b(0, 0, 97, 60), [b(100, 200, 300, 260), b(2, 200, 30, 260)], { zoom: 1, ...snapEdgesForHandle([1, 0]) });
    expect(only.dx).toBe(3); // only the right edge snaps (to 100), not the left edge to 2
    expect(snapEdgesForHandle([-1, 1])).toEqual({ xEdges: ['min'], yEdges: ['max'] });
    expect(snapEdgesForHandle([0, 0])).toEqual({ xEdges: [], yEdges: [] });
  });

  it('snaps to a grid on an axis no element took, and elements win over the grid', () => {
    const g = computeSnap(b(101, 203, 151, 253), [], { zoom: 1, grid: 20 });
    expect(g).toMatchObject({ dx: -1, dy: -3, x: 'grid', y: 'grid' });
    const mixed = computeSnap(b(101, 203, 151, 253), [b(104, 500, 180, 560)], { zoom: 1, grid: 20 });
    expect(mixed.x).toBe('element');
    expect(mixed.dx).toBe(3);
    expect(mixed.y).toBe('grid');
    expect(computeSnap(b(110, 110, 150, 150), [], { zoom: 1, grid: 20 })).toMatchObject({ x: 'none', y: 'none' }); // 10 is farther than 6 px
  });

  it('looks at the nearest targets only when there are too many', () => {
    const many = Array.from({ length: 1000 }, (_, i) => b(5000 + i * 3, 5000, 5000 + i * 3 + 2, 5002));
    many.push(b(102, 900, 143, 940));
    const r = computeSnap(b(100, 0, 140, 40), many, { zoom: 1, maxTargets: 10, yEdges: [] });
    expect(r.dx).toBe(2); // the near one is kept, the far ones dropped
  });

  it('survives a nonsense zoom', () => {
    expect(computeSnap(b(0, 0, 10, 10), [b(3, 3, 9, 9)], { zoom: 0 }).guides.length).toBeGreaterThan(0);
  });
});

describe('constrainToAxis', () => {
  it('keeps the larger component', () => {
    expect(constrainToAxis(10, -3)).toEqual([10, 0]);
    expect(constrainToAxis(2, -30)).toEqual([0, -30]);
  });
});
