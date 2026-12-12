import { describe, expect, it } from 'vitest';
import {
  applyToPoint,
  boundsCenter,
  boundsContain,
  boundsIntersect,
  boundsOfPoints,
  boxBounds,
  boxCorners,
  compose,
  decompose,
  distanceToPolyline,
  invert,
  matrixOf,
  multiply,
  padBounds,
  pointInPolygon,
  rayExit,
  rotateAbout,
  scaleAbout,
  translation,
  unionBounds,
} from './geometry.js';
import { elementBounds, hitElement, selectionBounds, shapeOutline } from './element-geometry.js';
import type { CanvasElement } from './types.js';

const none = () => undefined;

describe('transforms', () => {
  it('reads the stored x field: absent is identity, 2 numbers a translation, 6 a matrix, damage identity', () => {
    expect(matrixOf(undefined)).toEqual([1, 0, 0, 1, 0, 0]);
    expect(matrixOf([3, 4])).toEqual([1, 0, 0, 1, 3, 4]);
    expect(matrixOf([2, 0, 0, 2, 1, 1])).toEqual([2, 0, 0, 2, 1, 1]);
    expect(matrixOf([1, 2, 3])).toEqual([1, 0, 0, 1, 0, 0]);
    expect(matrixOf([NaN, 0])).toEqual([1, 0, 0, 1, 0, 0]);
  });

  it('rotates and scales about a point', () => {
    const r = rotateAbout(Math.PI / 2, 10, 10);
    const [x, y] = applyToPoint(r, 20, 10);
    expect(x).toBeCloseTo(10);
    expect(y).toBeCloseTo(20);
    const s = scaleAbout(2, 3, 5, 5);
    expect(applyToPoint(s, 5, 5)).toEqual([5, 5]);
    expect(applyToPoint(s, 6, 6)).toEqual([7, 8]);
  });

  it('composes in application order and inverts', () => {
    const m = multiply(translation(10, 0), rotateAbout(Math.PI / 2, 0, 0));
    const p = applyToPoint(m, 0, 0);
    expect(p[0]).toBeCloseTo(0);
    expect(p[1]).toBeCloseTo(10);
    const inv = invert(m)!;
    const back = applyToPoint(inv, p[0], p[1]);
    expect(back[0]).toBeCloseTo(0);
    expect(back[1]).toBeCloseTo(0);
    expect(invert([0, 0, 0, 0, 1, 1])).toBeUndefined();
  });

  it('decompose and compose round-trip a skew-free matrix, mirror included', () => {
    for (const parts of [
      { x: 10, y: -5, rotation: 0.7, scaleX: 2, scaleY: 3 },
      { x: 0, y: 0, rotation: -2.5, scaleX: 1, scaleY: -1 },
    ]) {
      const back = decompose(compose(parts));
      expect(back.x).toBeCloseTo(parts.x);
      expect(back.rotation).toBeCloseTo(parts.rotation);
      expect(back.scaleX).toBeCloseTo(parts.scaleX);
      expect(back.scaleY).toBeCloseTo(parts.scaleY);
    }
  });
});

describe('bounds', () => {
  it('bounds a rotated box by its corners', () => {
    const b = boxBounds(rotateAbout(Math.PI / 4, 0, 0), 100, 0);
    expect(b.x0).toBeCloseTo(0);
    expect(b.x1).toBeCloseTo(70.71, 1);
    expect(b.y1).toBeCloseTo(70.71, 1);
    expect(boxCorners(undefined, 10, 20)).toEqual([[0, 0], [10, 0], [10, 20], [0, 20]]);
    const quarter = boxBounds(rotateAbout(Math.PI / 2, 50, 50), 100, 40);
    expect(quarter.x1 - quarter.x0).toBeCloseTo(40);
    expect(quarter.y1 - quarter.y0).toBeCloseTo(100);
  });

  it('unions, pads, tests intersection and containment', () => {
    const a = { x0: 0, y0: 0, x1: 10, y1: 10 };
    const b = { x0: 5, y0: 5, x1: 20, y1: 8 };
    expect(unionBounds([a, b])).toEqual({ x0: 0, y0: 0, x1: 20, y1: 10 });
    expect(unionBounds([])).toBeUndefined();
    expect(boundsIntersect(a, b)).toBe(true);
    expect(boundsIntersect(a, { x0: 11, y0: 0, x1: 12, y1: 1 })).toBe(false);
    expect(boundsContain({ x0: 0, y0: 0, x1: 100, y1: 100 }, a)).toBe(true);
    expect(boundsContain(a, b)).toBe(false);
    expect(padBounds(a, 2)).toEqual({ x0: -2, y0: -2, x1: 12, y1: 12 });
    expect(boundsCenter(a)).toEqual([5, 5]);
    expect(boundsOfPoints([[1, 2], [-3, 4]])).toEqual({ x0: -3, y0: 2, x1: 1, y1: 4 });
  });

  it('polygon and polyline distance helpers', () => {
    expect(pointInPolygon(5, 5, [[0, 0], [10, 0], [10, 10], [0, 10]])).toBe(true);
    expect(pointInPolygon(15, 5, [[0, 0], [10, 0], [10, 10], [0, 10]])).toBe(false);
    expect(distanceToPolyline(5, 3, [[0, 0], [10, 0]])).toBe(3);
    expect(distanceToPolyline(5, 3, [[0, 0], [10, 0], [10, 10]], true)).toBeCloseTo(Math.SQRT2); // the closing edge is nearest
  });

  it('rayExit finds where a line from the centre leaves a convex polygon', () => {
    const sq: [number, number][] = [[0, 0], [100, 0], [100, 100], [0, 100]];
    expect(rayExit([50, 50], [300, 50], sq)).toEqual([100, 50]);
    expect(rayExit([50, 50], [50, -300], sq)).toEqual([50, 0]);
    expect(rayExit([50, 50], [80, 50], sq)).toBeUndefined(); // the target is inside
    expect(rayExit([50, 50], [50, 50], sq)).toBeUndefined();
  });
});

const box = (extra: Partial<CanvasElement>): CanvasElement => ({ id: 'e', kind: 'shape', z: 'a0', w: 100, h: 50, data: { shape: 'rectangle' }, ...extra });

describe('element bounds and hit tests', () => {
  it('bounds include rotation and the stroke width of shapes and frames', () => {
    const b = elementBounds(box({ transform: [1, 0, 0, 1, 10, 10], style: { sw: 4 } }), none)!;
    expect(b).toEqual({ x0: 8, y0: 8, x1: 112, y1: 62 });
    const rot = elementBounds(box({ transform: rotateAbout(Math.PI / 2, 0, 0), style: { sw: 0 } }), none)!;
    expect(rot.x0).toBeCloseTo(-50);
    expect(rot.x1).toBeCloseTo(0);
    expect(rot.y1).toBeCloseTo(100);
    expect(elementBounds({ id: 'x', kind: 'ink', z: 'a0' }, none)).toBeUndefined(); // no blob
    expect(elementBounds({ id: 'x', kind: 'text', z: 'a0' }, none)).toBeUndefined(); // no size and no place
    expect(selectionBounds([box({ style: { sw: 0 } }), box({ id: 'f', style: { sw: 0 }, transform: [1, 0, 0, 1, 200, 0] })], none)).toEqual({ x0: 0, y0: 0, x1: 300, y1: 50 });
  });

  it('hits a rotated filled rectangle exactly and misses beside it', () => {
    const el = box({ transform: rotateAbout(Math.PI / 4, 0, 0), style: { fill: '#f00', sw: 0 } });
    expect(hitElement(el, 35, 35, none)).toBe(true); // inside along the rotated long axis
    expect(hitElement(el, 70, 0, none)).toBe(false); // inside the bounds but outside the rotated rectangle
    expect(hitElement(el, 70, 0, none, { tolerance: 60 })).toBe(true);
  });

  it('an unfilled shape hits on its outline only; an ellipse is round', () => {
    const open = box({ style: { sw: 2 } });
    expect(hitElement(open, 50, 25, none)).toBe(false);
    expect(hitElement(open, 50, 0, none)).toBe(true);
    expect(hitElement(open, 50, 25, none, { tolerance: 30 })).toBe(true);
    const ellipse = box({ data: { shape: 'ellipse' }, style: { fill: '#fff', sw: 0 } });
    expect(hitElement(ellipse, 50, 25, none)).toBe(true);
    expect(hitElement(ellipse, 1, 1, none)).toBe(false); // the corner of the box is outside the ellipse
    const line = box({ data: { shape: 'line' }, style: { sw: 4 } });
    expect(hitElement(line, 50, 25, none)).toBe(true);
    expect(hitElement(line, 90, 0, none)).toBe(false);
    expect(shapeOutline('triangle', 10, 10)).toHaveLength(3);
    expect(shapeOutline('ellipse', 10, 10)).toHaveLength(48);
  });

  it('text, image and card hit over their whole box; a frame only on its border and title strip unless asked', () => {
    expect(hitElement(box({ kind: 'text', data: undefined }), 50, 25, none)).toBe(true);
    expect(hitElement(box({ kind: 'card', data: undefined }), 101, 25, none)).toBe(false);
    const f = box({ kind: 'frame', data: undefined, transform: [1, 0, 0, 1, 0, 100], style: { sw: 2 } });
    expect(hitElement(f, 50, 125, none)).toBe(false);
    expect(hitElement(f, 50, 125, none, { frameInterior: true })).toBe(true);
    expect(hitElement(f, 0, 125, none)).toBe(true);
    expect(hitElement(f, 50, 90, none)).toBe(true); // title strip above the box
    expect(hitElement(f, 50, 60, none)).toBe(false);
  });
});
