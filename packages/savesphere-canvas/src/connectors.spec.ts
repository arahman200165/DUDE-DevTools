import { describe, expect, it } from 'vitest';
import { anchorPoint, resolveConnector, targetBox } from './connectors.js';
import { rotateAbout } from './geometry.js';
import { penStroke } from './__fixtures__/scene.js';
import { packStrokeData } from '@dude-devtools/savesphere-ink';
import type { CanvasElement } from './types.js';

const box = (id: string, x: number, y: number, extra: Partial<CanvasElement> = {}): CanvasElement => ({ id, kind: 'shape', z: 'a0', transform: [1, 0, 0, 1, x, y], w: 100, h: 50, ...extra });
const world = (...els: CanvasElement[]) => (id: string) => els.find((e) => e.id === id);
const conn = (extra: Partial<CanvasElement>): CanvasElement => ({ id: 'c', kind: 'connector', z: 'a1', pointA: [0, 0], pointB: [1, 1], ...extra });

describe('resolving a connector', () => {
  it('a free connector sits at its free points', () => {
    const r = resolveConnector(conn({ pointA: [5, 6], pointB: [7, 8] }), world());
    expect(r).toEqual({ a: [5, 6], b: [7, 8], aBound: false, bBound: false });
    expect(resolveConnector(conn({ pointA: undefined }), world()).a).toEqual([0, 0]);
  });

  it('attaches to the side where the line between the two centres crosses the outline', () => {
    const a = box('a', 0, 0);
    const b = box('b', 300, 0);
    const r = resolveConnector(conn({ bindA: { id: 'a' }, bindB: { id: 'b' } }), world(a, b));
    expect(r.aBound && r.bBound).toBe(true);
    expect(r.a).toEqual([100, 25]);
    expect(r.b).toEqual([300, 25]);
    const below = box('d', 0, 300);
    const v = resolveConnector(conn({ bindA: { id: 'a' }, bindB: { id: 'd' } }), world(a, below));
    expect(v.a[1]).toBeCloseTo(50);
    expect(v.b[1]).toBeCloseTo(300);
  });

  it('honours an explicit side or the centre, on a rotated target', () => {
    const rotated = box('r', 0, 0, { transform: rotateAbout(Math.PI / 2, 0, 0) }); // occupies x -50..0, y 0..100
    for (const [side, want] of [
      ['c', [-25, 50]],
      ['t', [0, 50]],
      ['b', [-50, 50]],
      ['l', [-25, 0]],
      ['r', [-25, 100]],
    ] as const) {
      const p = anchorPoint(targetBox(rotated)!, side);
      expect(p[0]).toBeCloseTo(want[0]);
      expect(p[1]).toBeCloseTo(want[1]);
    }
    const r = resolveConnector(conn({ bindA: { id: 'r', a: 'c' }, pointB: [500, 500] }), world(rotated));
    expect(r.a[0]).toBeCloseTo(-25);
    expect(r.a[1]).toBeCloseTo(50);
  });

  it('falls back to the free point for a missing target, a connector target, a self-binding or a sizeless target', () => {
    const c = conn({ bindA: { id: 'gone' }, bindB: { id: 'c' }, pointA: [3, 3], pointB: [4, 4] });
    const r = resolveConnector(c, world(c));
    expect(r).toEqual({ a: [3, 3], b: [4, 4], aBound: false, bBound: false });
    const text: CanvasElement = { id: 't', kind: 'text', z: 'a0' };
    expect(resolveConnector(conn({ bindA: { id: 't' }, pointA: [9, 9] }), world(text)).a).toEqual([9, 9]);
    const other = conn({ id: 'k' });
    expect(resolveConnector(conn({ bindA: { id: 'k' }, pointA: [9, 9] }), world(other)).aBound).toBe(false);
  });

  it('an ink target is its bounding box', () => {
    const s = penStroke(1, 20);
    const el: CanvasElement = { id: 'i', kind: 'ink', z: 'a0', data: packStrokeData({ tool: s.tool, brush: s.brush, size: s.size, startTime: 0, points: s.points }) };
    const box = targetBox(el)!;
    expect(box.w).toBeGreaterThan(30);
    expect(resolveConnector(conn({ bindA: { id: 'i' } }), world(el)).aBound).toBe(true);
  });

  it('an end inside the other target attaches at the centre instead of flipping', () => {
    const big = box('big', 0, 0, { w: 400, h: 400 });
    const small = box('small', 100, 100, { w: 20, h: 20 });
    const r = resolveConnector(conn({ bindA: { id: 'big' }, bindB: { id: 'small' } }), world(big, small));
    expect(r.a).toEqual([200, 200]);
  });
});
