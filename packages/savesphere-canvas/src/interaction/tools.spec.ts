import { describe, expect, it } from 'vitest';
import { applyToPoint } from '../geometry.js';
import { boxFromDrag, defaultBox, DEFAULT_SIZES, lineFromDrag } from './tools.js';

describe('tool placement maths', () => {
  it('a box from a drag is normalised in any direction', () => {
    for (const [from, to] of [
      [[10, 20], [110, 90]],
      [[110, 90], [10, 20]],
      [[10, 90], [110, 20]],
      [[110, 20], [10, 90]],
    ] as [[number, number], [number, number]][]) {
      expect(boxFromDrag(from, to)).toEqual({ transform: [1, 0, 0, 1, 10, 20], w: 100, h: 70 });
    }
  });

  it('Shift makes it square and grows it towards the pointer', () => {
    expect(boxFromDrag([0, 0], [100, 40], true)).toEqual({ transform: [1, 0, 0, 1, 0, 0], w: 100, h: 100 });
    expect(boxFromDrag([100, 100], [40, 90], true)).toEqual({ transform: [1, 0, 0, 1, 40, 40], w: 60, h: 60 });
  });

  it('a line is a box that mirrors when it runs up or left, so its ends are where it was drawn', () => {
    for (const to of [
      [80, 60],
      [-80, 60],
      [80, -60],
      [-80, -60],
    ] as [number, number][]) {
      const p = lineFromDrag([100, 100], [100 + to[0], 100 + to[1]]);
      expect(p.w).toBe(80);
      expect(p.h).toBe(60);
      const start = applyToPoint(p.transform, 0, 0);
      const end = applyToPoint(p.transform, p.w, p.h);
      expect(start).toEqual([100, 100]);
      expect(end).toEqual([100 + to[0], 100 + to[1]]);
    }
  });

  it('Shift rounds a line to 15 degrees', () => {
    const p = lineFromDrag([0, 0], [100, 30], true);
    const angle = Math.atan2(p.h * Math.sign(p.transform[3]), p.w * Math.sign(p.transform[0]));
    expect((angle / (Math.PI / 12)) % 1).toBeCloseTo(0, 6);
    expect(Math.hypot(p.w, p.h)).toBeCloseTo(Math.hypot(100, 30), 6);
  });

  it('a click places the default size: boxes and frames centred, a line centred, text at the point', () => {
    expect(defaultBox('box', [200, 100])).toEqual({ transform: [1, 0, 0, 1, 140, 60], w: DEFAULT_SIZES.box[0], h: DEFAULT_SIZES.box[1] });
    expect(defaultBox('frame', [0, 0]).transform).toEqual([1, 0, 0, 1, -200, -150]);
    expect(defaultBox('line', [0, 0])).toEqual({ transform: [1, 0, 0, 1, -60, 0], w: 120, h: 0 });
    expect(defaultBox('text', [50, 60]).transform).toEqual([1, 0, 0, 1, 50, 60]);
  });
});
