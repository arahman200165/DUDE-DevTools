import { describe, expect, it } from 'vitest';
import { CanvasStore } from '../store.js';
import { frame as frameInit, ink, shape } from '../__fixtures__/scene.js';
import { compose } from '../geometry.js';
import type { Matrix } from '../types.js';
import { applyToPoint } from '../geometry.js';
import { boxOfElement, handleSpots, hitHandle, HANDLE_PX, resizeBox, resizedBoxElement, rotateBox, selectionFrame, transformBox, type OrientedBox } from './box.js';

const box = (over: Partial<OrientedBox> = {}): OrientedBox => ({ cx: 100, cy: 50, w: 200, h: 100, angle: 0, ...over });
const close = (a: number, b: number, d = 1e-6): void => expect(Math.abs(a - b)).toBeLessThan(d);

describe('the selection frame', () => {
  it('is the element\'s own oriented box for one box element, with its rotation', () => {
    const store = new CanvasStore();
    store.add(shape('a', 0, 0, { transform: compose({ x: 100, y: 100, rotation: Math.PI / 2, scaleX: 1, scaleY: 1 }) }));
    const f = selectionFrame([store.get('a')!], store.lookup)!;
    expect(f.single).toBe(true);
    expect(f.resizable && f.rotatable).toBe(true);
    close(f.box.angle, Math.PI / 2);
    close(f.box.w, 80);
    close(f.box.h, 60);
    // the box's centre is the element's centre: local (40, 30) rotated a quarter turn about (100, 100)
    close(f.box.cx, 70);
    close(f.box.cy, 140);
  });

  it('is axis aligned for ink and for several elements, and a connector alone has no handles', () => {
    const store = new CanvasStore();
    store.addMany([ink('i', 1), shape('a', 0, 0), shape('b', 200, 100), { id: 'c', kind: 'connector', pointA: [0, 0], pointB: [50, 50] }]);
    const lone = selectionFrame([store.get('i')!], store.lookup)!;
    expect(lone.single).toBe(false);
    expect(lone.box.angle).toBe(0);
    const group = selectionFrame([store.get('a')!, store.get('b')!], store.lookup)!;
    expect(group.box.angle).toBe(0);
    expect(group.box.w).toBeGreaterThan(280);
    const wire = selectionFrame([store.get('c')!], store.lookup)!;
    expect(wire.resizable).toBe(false);
    expect(wire.rotatable).toBe(false);
    expect(selectionFrame([], store.lookup)).toBeUndefined();
  });

  it('reads a scale in the matrix as the size, and ignores a mirror\'s sign', () => {
    const store = new CanvasStore();
    store.add(shape('m', 0, 0, { transform: [2, 0, 0, -3, 10, 10] }));
    const b = boxOfElement(store.get('m')!)!;
    close(b.w, 160);
    close(b.h, 180);
  });
});

describe('handles', () => {
  const frame = { box: box(), resizable: true, rotatable: true, single: true };

  it('are eight resize handles and a rotation handle above the top edge', () => {
    const spots = handleSpots(frame, 1);
    expect(spots.map((s) => s.id).sort()).toEqual(['e', 'n', 'ne', 'nw', 'rotate', 's', 'se', 'sw', 'w']);
    const rot = spots.find((s) => s.id === 'rotate')!;
    close(rot.at[0], 100);
    close(rot.at[1], 0 - HANDLE_PX.mouse.rotateOffset);
  });

  it('turn with the box', () => {
    const spots = handleSpots({ ...frame, box: box({ angle: Math.PI / 2 }) }, 1);
    const e = spots.find((s) => s.id === 'e')!;
    close(e.at[0], 100);
    close(e.at[1], 50 + 100); // the east side of a box turned a quarter turn is below its centre
  });

  it('drop the edge handles of a box too small to carry them, and keep the corners', () => {
    const tiny = { ...frame, box: box({ w: 15, h: 15 }) };
    const ids = handleSpots(tiny, 1).map((s) => s.id);
    expect(ids).toContain('nw');
    expect(ids).not.toContain('n');
    expect(ids).not.toContain('e');
  });

  it('hit by screen pixels: a finger reaches farther than a mouse at any zoom', () => {
    const at = (dx: number): [number, number] => [300 + dx, 100];
    // the east-south corner of the box is (200, 100); the handle is hit by distance in screen pixels
    const corner = (w: [number, number], z: number, kind: 'mouse' | 'pen' | 'touch') => hitHandle(frame, w, z, kind);
    void at;
    expect(corner([200 + 12, 100], 1, 'mouse')).toBeUndefined();
    expect(corner([200 + 12, 100], 1, 'touch')).toBe('se');
    expect(corner([200 + 12 / 2, 100], 2, 'mouse')).toBeUndefined();
    expect(corner([200 + 8, 100], 1, 'mouse')).toBe('se');
    expect(HANDLE_PX.touch.hit).toBeGreaterThan(HANDLE_PX.pen.hit);
    expect(HANDLE_PX.pen.hit).toBeGreaterThan(HANDLE_PX.mouse.hit);
  });

  it('prefer the rotation handle and the corners where they overlap an edge handle', () => {
    const thin = { ...frame, box: box({ w: 60, h: 60 }) };
    expect(hitHandle(thin, [70, 20], 1, 'touch')).toBe('nw');
    expect(hitHandle(frame, [100, -24], 1, 'mouse')).toBe('rotate');
    expect(hitHandle(frame, [100, 50], 1, 'mouse')).toBeUndefined();
  });

  it('are not offered when the frame cannot resize or rotate', () => {
    expect(handleSpots({ ...frame, resizable: false, rotatable: false }, 1)).toEqual([]);
  });
});

describe('resizing', () => {
  it('drags a corner with the opposite corner fixed', () => {
    const r = resizeBox(box(), 'se', [300, 150]);
    expect(r.box).toMatchObject({ w: 300, h: 150, angle: 0 });
    // the fixed corner is the old top-left (0, 0)
    expect(applyToPoint(r.matrix, 0, 0)).toEqual([0, 0]);
    close(applyToPoint(r.matrix, 200, 100)[0], 300);
    close(applyToPoint(r.matrix, 200, 100)[1], 150);
  });

  it('drags an edge on one axis only', () => {
    const r = resizeBox(box(), 'e', [260, 999]);
    expect(r.box.w).toBe(260);
    expect(r.box.h).toBe(100);
    expect(r.scaleY).toBe(1);
    const w = resizeBox(box(), 'w', [-40, 0]);
    expect(w.box.w).toBe(240);
    expect(applyToPoint(w.matrix, 200, 50)).toEqual([200, 50]);
  });

  it('never goes below the minimum or flips past the opposite side', () => {
    const r = resizeBox(box(), 'se', [-500, -500]);
    expect(r.box.w).toBe(4);
    expect(r.box.h).toBe(4);
    expect(resizeBox(box(), 'se', [-500, -500], { minSize: 10 }).box.w).toBe(10);
  });

  it('keeps the aspect ratio on request, and resizes about the centre on request', () => {
    const k = resizeBox(box(), 'se', [400, 120], { keepAspect: true });
    close(k.box.w / k.box.h, 2);
    expect(k.box.w).toBe(400);
    const c = resizeBox(box(), 'se', [250, 100], { fromCenter: true });
    close(c.box.cx, 100);
    close(c.box.cy, 50);
    expect(c.box.w).toBe(300);
  });

  it('works along the box axes when the box is turned', () => {
    const turned = box({ angle: Math.PI / 4 });
    // drag the east handle along the box's own x axis
    const dir: [number, number] = [Math.cos(Math.PI / 4), Math.sin(Math.PI / 4)];
    const pointer: [number, number] = [turned.cx + dir[0] * 150, turned.cy + dir[1] * 150];
    const r = resizeBox(turned, 'e', pointer);
    close(r.box.w, 250);
    close(r.box.h, 100);
    close(r.box.angle, Math.PI / 4);
  });

  it('keeps a zero-height box (a horizontal line) at zero height', () => {
    const line = box({ h: 0 });
    const r = resizeBox(line, 'se', [300, 80]);
    expect(r.box.h).toBe(0);
    expect(r.box.w).toBe(300);
  });

  it('writes a box element\'s new size to w and h and a transform with no scale', () => {
    const store = new CanvasStore();
    store.add(shape('a', 50, 60));
    const el = store.get('a')!;
    const b = boxOfElement(el)!;
    const r = resizeBox(b, 'se', [50 + 200, 60 + 90]);
    const next = resizedBoxElement(el, r.matrix)!;
    close(next.w, 200);
    close(next.h, 90);
    expect(next.transform.slice(0, 4).map(Math.abs)).toEqual([1, 0, 0, 1]);
    close(next.transform[4], 50);
    close(next.transform[5], 60);
  });

  it('keeps a mirror and a rotation when it normalises the scale into the size', () => {
    const store = new CanvasStore();
    const t: Matrix = compose({ x: 10, y: 20, rotation: 0.5, scaleX: 1, scaleY: -1 });
    store.add(shape('a', 0, 0, { transform: t }));
    const el = store.get('a')!;
    const r = resizeBox(boxOfElement(el)!, 'e', applyToPoint(t, 160, 30));
    const next = resizedBoxElement(el, r.matrix)!;
    close(next.w, 160);
    close(next.h, 60);
    expect(next.transform[3] * Math.cos(0.5)).toBeLessThan(0); // still mirrored
  });
});

describe('rotating', () => {
  it('turns by the angle the pointer swept and snaps to 15 degrees on request', () => {
    const b = box({ cx: 0, cy: 0 });
    const start = Math.atan2(-100, 0); // grabbed above the centre
    const r = rotateBox(b, start, [100, 0]); // swept a quarter turn clockwise
    close(r.delta, Math.PI / 2);
    const s = rotateBox(b, start, [100, -3], 15);
    close(s.delta % (Math.PI / 12), 0, 1e-9);
    // the matrix turns about the box centre
    expect(applyToPoint(r.matrix, 0, 0)).toEqual([0, 0]);
  });

  it('snaps the box\'s absolute angle, not the sweep', () => {
    const b = box({ cx: 0, cy: 0, angle: 0.1 });
    const r = rotateBox(b, 0, [100, 5], 15);
    close((0.1 + r.delta) / (Math.PI / 12), Math.round((0.1 + r.delta) / (Math.PI / 12)), 1e-9);
  });

  it('transforms a box for the preview of a move, a rotation and a scale', () => {
    const b = box();
    expect(transformBox(b, [1, 0, 0, 1, 10, 20])).toMatchObject({ cx: 110, cy: 70, w: 200, h: 100 });
    const rot = rotateBox(b, 0, [b.cx, b.cy + 100]);
    close(transformBox(b, rot.matrix).angle, rot.delta);
    const grown = transformBox(b, [2, 0, 0, 3, 0, 0]);
    expect(grown).toMatchObject({ w: 400, h: 300 });
  });
});

void frameInit;
