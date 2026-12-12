import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { CanvasIndex, cullDetail } from './spatial-index.js';
import { CanvasStore } from './store.js';
import { connector, frame, ink, rng, shape } from './__fixtures__/scene.js';

const R = (x0: number, y0: number, x1: number, y1: number) => ({ x0, y0, x1, y1 });
const sw0 = { sw: 0 };

function dump(index: CanvasIndex): string {
  return JSON.stringify(
    index.store
      .ids()
      .sort()
      .map((id) => [id, index.boundsOf(id)]),
  );
}

describe('the spatial index', () => {
  it('is built from the store and follows adds, moves and removes incrementally', () => {
    const s = new CanvasStore();
    s.addMany([shape('a', 0, 0, { style: sw0 }), shape('b', 1000, 1000, { style: sw0 })]);
    const index = new CanvasIndex(s);
    expect(index.size).toBe(2);
    expect(index.query(R(-10, -10, 200, 200)).map((e) => e.id)).toEqual(['a']);
    s.add(shape('c', 50, 50, { style: sw0 }));
    expect(index.query(R(-10, -10, 200, 200)).map((e) => e.id)).toEqual(['a', 'c']);
    s.move(['a'], 2000, 2000);
    expect(index.query(R(-10, -10, 200, 200)).map((e) => e.id)).toEqual(['c']);
    expect(index.boundsOf('a')).toEqual(R(2000, 2000, 2080, 2060));
    s.remove(['c']);
    expect(index.query(R(-10, -10, 200, 200))).toEqual([]);
    expect(index.size).toBe(2);
    expect(index.boundsOf('c')).toBeUndefined();
  });

  it('follows updates applied from another replica', () => {
    const a = new CanvasStore();
    const b = new CanvasStore();
    const index = new CanvasIndex(a);
    b.addMany([shape('x', 5, 5, { style: sw0 }), shape('y', 9000, 9000, { style: sw0 })]);
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
    expect(index.size).toBe(2);
    b.move(['x'], 100, 0);
    b.remove(['y']);
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
    expect(index.boundsOf('x')).toEqual(R(105, 5, 185, 65));
    expect(index.size).toBe(1);
  });

  it('returns query results, selections and hits in the draw order', () => {
    const s = new CanvasStore();
    s.addMany([shape('a', 0, 0, { style: { sw: 0, fill: '#f00' } }), shape('b', 10, 10, { style: { sw: 0, fill: '#0f0' } }), shape('c', 20, 20, { style: { sw: 0, fill: '#00f' } })]);
    const index = new CanvasIndex(s);
    expect(index.query(R(0, 0, 100, 100)).map((e) => e.id)).toEqual(['a', 'b', 'c']);
    s.reorder(['a'], 'front');
    expect(index.query(R(0, 0, 100, 100)).map((e) => e.id)).toEqual(['b', 'c', 'a']);
    expect(index.hitTestAll(30, 30).map((e) => e.id)).toEqual(['a', 'c', 'b']);
    expect(index.hitTest(30, 30)!.id).toBe('a');
    expect(index.hitTest(30, 30, { filter: (e) => e.id !== 'a' })!.id).toBe('c');
    expect(index.hitTest(500, 500)).toBeUndefined();
    expect(index.hitTest(-5, 30)).toBeUndefined();
    expect(index.hitTest(-5, 30, { tolerance: 10 })!.id).toBe('a');
    expect(index.select(R(0, 0, 85, 65), 'contain').map((e) => e.id)).toEqual(['a']);
    expect(index.select(R(0, 0, 85, 65), 'intersect').map((e) => e.id)).toEqual(['b', 'c', 'a']);
  });

  it('hits ink by its stroke, not its box', () => {
    const s = new CanvasStore();
    s.add(ink('i', 1)); // a wavy line from (10, 7), 2 units per point
    const index = new CanvasIndex(s);
    const stroke = s.stroke('i')!;
    const p = stroke.points[10]!;
    expect(index.hitTest(p.x, p.y)!.id).toBe('i');
    expect(index.hitTest(p.x, p.y + 40)).toBeUndefined();
    s.move(['i'], 500, 0);
    expect(index.hitTest(p.x, p.y)).toBeUndefined();
    expect(index.hitTest(p.x + 500, p.y)!.id).toBe('i');
  });

  it('re-indexes a connector when its target moves or is removed', () => {
    const s = new CanvasStore();
    s.addMany([shape('a', 0, 0, { style: sw0 }), shape('b', 300, 0, { style: sw0 }), connector('c', { bindA: 'a', bindB: 'b', style: { sw: 2 } })]);
    const index = new CanvasIndex(s);
    const before = index.boundsOf('c')!;
    expect(before.x0).toBeLessThan(105);
    expect(before.x1).toBeGreaterThan(295);
    s.move(['b'], 0, 1000);
    expect(index.boundsOf('c')!.y1).toBeGreaterThan(900);
    expect(index.hitTest(200, 500)).toBeUndefined();
    s.remove(['b']);
    expect(index.boundsOf('c')).toBeDefined();
    expect(s.connector('c')!.bBound).toBe(false);
    s.remove(['c']);
    s.move(['a'], 5, 5); // no follower left to re-index
    expect(index.size).toBe(1);
  });

  it('a frame is in the index with its title strip', () => {
    const s = new CanvasStore();
    s.add(frame('f', 0, 100, 200, 200));
    const index = new CanvasIndex(s);
    expect(index.boundsOf('f')!.y0).toBeLessThan(100);
    expect(index.hitTest(100, 90)!.id).toBe('f');
    expect(index.hitTest(100, 200)).toBeUndefined();
    expect(index.hitTest(100, 200, { frameInterior: true })!.id).toBe('f');
  });

  it('stays identical to an index built from scratch after random edits', () => {
    const r = rng(11);
    const s = new CanvasStore();
    const index = new CanvasIndex(s);
    let n = 0;
    for (let op = 0; op < 400; op++) {
      const ids = s.ids();
      const pick = (): string => ids[Math.floor(r() * ids.length)]!;
      const k = r();
      if (k < 0.4 || ids.length < 5) s.add(shape(`n${n++}`, r() * 1000, r() * 1000, { w: 10 + r() * 90 }));
      else if (k < 0.55) s.add(ink(`n${n++}`, 1 + Math.floor(r() * 50), { transform: [r() * 500, r() * 500] }));
      else if (k < 0.65 && ids.length > 4) s.add(connector(`n${n++}`, { bindA: pick() === 'x' ? undefined : shapeId(s, pick()), bindB: shapeId(s, pick()) }));
      else if (k < 0.8) s.remove([pick()]);
      else if (k < 0.95) s.move([pick()], r() * 100 - 50, r() * 100 - 50);
      else s.rotate([pick()], r());
    }
    const fresh = new CanvasIndex(s);
    expect(dump(index)).toBe(dump(fresh));
    expect(index.size).toBe(fresh.size);
    const area = R(200, 200, 600, 600);
    expect(index.query(area).map((e) => e.id)).toEqual(fresh.query(area).map((e) => e.id));
    index.dispose();
    expect(index.size).toBe(0);
    s.add(shape('after', 0, 0)); // a disposed index no longer follows
    expect(index.size).toBe(0);
  });
});

const shapeId = (s: CanvasStore, id: string): string | undefined => (s.get(id)?.kind === 'connector' ? undefined : id);

describe('culling', () => {
  it('names the level of detail by size on screen: under 2 px a dot, small text and cards a placeholder', () => {
    const b = (px: number) => R(0, 0, px, px / 2);
    expect(cullDetail('shape', b(1), 1)).toBe('dot');
    expect(cullDetail('shape', b(1.9), 1)).toBe('dot');
    expect(cullDetail('shape', b(2), 1)).toBe('full');
    expect(cullDetail('shape', b(20), 1)).toBe('full');
    expect(cullDetail('text', b(20), 1)).toBe('placeholder');
    expect(cullDetail('card', b(35), 1)).toBe('placeholder');
    expect(cullDetail('card', b(36), 1)).toBe('full');
    expect(cullDetail('card', b(360), 0.1)).toBe('full');
    expect(cullDetail('card', b(300), 0.1)).toBe('placeholder');
    expect(cullDetail('ink', b(300), 0.001)).toBe('dot');
  });

  it('returns only what is in the viewport plus the margin, bottom first, with a level of detail', () => {
    const s = new CanvasStore();
    s.addMany([shape('near', 100, 100), shape('edge', 1030, 0), shape('far', 5000, 5000), { id: 'note', kind: 'card', transform: [1, 0, 0, 1, 10, 10], w: 220, h: 120 }]);
    const index = new CanvasIndex(s);
    const view = R(0, 0, 1000, 800);
    const at1 = index.cull(view, 1);
    expect(at1.map((c) => c.element.id)).toEqual(['near', 'edge', 'note']); // 'edge' is inside the 64 px margin; z order is the order added
    expect(at1.every((c) => c.detail === 'full')).toBe(true);
    expect(index.cull(view, 1, { marginPx: 0 }).map((c) => c.element.id)).toEqual(['near', 'note']);
    const zoomedOut = index.cull(R(0, 0, 10_000, 8000), 0.1);
    expect(zoomedOut.find((c) => c.element.id === 'note')!.detail).toBe('placeholder');
    expect(zoomedOut.find((c) => c.element.id === 'far')!.detail).toBe('full');
    expect(index.cull(R(0, 0, 100_000, 80_000), 0.001).every((c) => c.detail === 'dot')).toBe(true);
  });
});
