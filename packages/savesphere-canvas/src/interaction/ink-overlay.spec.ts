import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { CanvasError } from '../errors.js';
import { CanvasStore } from '../store.js';
import type { ElementInit } from '../types.js';
import { penStroke } from '../__fixtures__/scene.js';
import { rig } from './__fixtures__/fake-host.js';
import { CanvasHistory } from './history.js';
import { movingSet } from './selection.js';

const image = (id: string, x: number, y: number): ElementInit => ({ id, kind: 'image', transform: [x, y], w: 80, h: 60, data: { sha: 'c'.repeat(64) } });

describe('ink overlays on an image (Milestone 992)', () => {
  it('an overlay names an image that exists or is in the same batch, and nothing else', () => {
    const s = new CanvasStore();
    expect(() => s.addInk(penStroke(1), { overlayOf: 'nope' })).toThrowError(CanvasError);
    s.addMany([{ id: 'box', kind: 'shape', transform: [0, 0], w: 10, h: 10 }]);
    expect(() => s.addInk(penStroke(2), { overlayOf: 'box' })).toThrowError(/not an image/);
    s.add(image('img', 0, 0));
    s.addInk(penStroke(3), { overlayOf: 'img' });
    expect(s.get('s3')!.overlayOf).toBe('img');
    expect(() => s.addMany([image('img2', 0, 0), { ...{ id: 'ov2', kind: 'ink' as const, data: s.get('s3')!.data }, overlayOf: 'img2' }])).not.toThrow();
    expect(s.overlaysOf(['img', 'img2']).sort()).toEqual(['ov2', 's3']);
  });

  it('only ink carries an overlay, and an element cannot overlay itself', () => {
    const s = new CanvasStore();
    expect(() => s.addMany([{ id: 'sh', kind: 'shape', transform: [0, 0], w: 10, h: 10, overlayOf: 'x' }])).toThrowError(CanvasError);
    s.add(image('img', 0, 0));
    expect(() => s.addInk(penStroke(4), { overlayOf: 's4' })).toThrowError(CanvasError);
  });

  it('is additive on the wire: the keys appear only on elements that use them', () => {
    const s = new CanvasStore();
    s.add(image('img', 0, 0));
    s.addInk(penStroke(5), { overlayOf: 'img' });
    s.addInk(penStroke(6));
    expect((s.map.get('s5') as Y.Map<unknown>).get('o')).toBe('img');
    expect((s.map.get('s6') as Y.Map<unknown>).has('o')).toBe(false);
  });

  it('moves with its image', () => {
    const s = new CanvasStore();
    s.add(image('img', 0, 0));
    s.addInk(penStroke(7), { overlayOf: 'img' });
    expect([...movingSet(s, ['img'])].sort()).toEqual(['img', 's7']);
    expect([...movingSet(s, ['s7'])]).toEqual(['s7']); // the ink alone moves alone
  });

  it('is deleted with its image, and undone with it', () => {
    const s = new CanvasStore();
    const h = new CanvasHistory(s);
    s.add(image('img', 0, 0));
    s.addInk(penStroke(8), { overlayOf: 'img' });
    s.addInk(penStroke(9));
    h.clear();
    h.group(() => s.remove(['img']));
    expect(s.has('s8')).toBe(false);
    expect(s.has('s9')).toBe(true);
    h.undo();
    expect(s.has('img') && s.has('s8')).toBe(true);
  });

  it('becomes ordinary ink when its image is gone (a remote delete): nothing dangles', () => {
    const a = new CanvasStore();
    a.add(image('img', 0, 0));
    a.addInk(penStroke(10), { overlayOf: 'img' });
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(a.doc));
    const b = new CanvasStore(doc);
    doc.transact(() => (doc.getMap('elements') as Y.Map<unknown>).delete('img'));
    expect(b.has('s10')).toBe(true);
    expect(b.get('s10')!.overlayOf).toBe('img'); // the key survives; every reader treats a missing target as plain ink
    expect(b.overlaysOf(['img'])).toEqual([]); // no image, so nothing follows it
    expect([...movingSet(b, ['s10'])]).toEqual(['s10']);
  });

  it('scales with a resized image: the box resize commits the overlay with the same matrix', () => {
    const r = rig((s) => {
      s.add(image('img', 100, 100));
      s.addInk(penStroke(11), { overlayOf: 'img' });
    });
    r.ctl.selection.set(['img']);
    r.drag([180, 160], [280, 260]); // the south-east handle
    expect(r.store.get('img')!.w).toBeCloseTo(180, 5);
    const t = r.store.get('s11')!.transform!;
    expect(t[0]).toBeCloseTo(180 / 80, 5);
    expect(t[3]).toBeCloseTo(160 / 60, 5);
    expect(r.history.undoDepth).toBe(1);
    r.history.undo();
    expect(r.store.get('img')!.w).toBe(80);
    expect(r.store.get('s11')!.transform).toBeUndefined();
  });

  it('is reordered with its image', () => {
    const r = rig((s) => {
      s.add(image('img', 100, 100));
      s.addInk(penStroke(12), { overlayOf: 'img' });
      s.add({ id: 'top', kind: 'shape', transform: [0, 0], w: 10, h: 10 });
    });
    r.ctl.selection.set(['img']);
    r.ctl.reorder('front');
    const order = r.store.list().sort((a, b) => (a.z < b.z ? -1 : 1)).map((e) => e.id);
    expect(order.indexOf('img')).toBeLessThan(order.indexOf('s12'));
    expect(order.indexOf('top')).toBeLessThan(order.indexOf('img'));
  });
});

describe('an open history step (the erasers of Milestone 992)', () => {
  it('lands every group written until it closes in ONE undo step', () => {
    const s = new CanvasStore();
    s.addMany([{ id: 'a', kind: 'shape', transform: [0, 0], w: 5, h: 5 }, { id: 'b', kind: 'shape', transform: [9, 0], w: 5, h: 5 }, { id: 'c', kind: 'shape', transform: [20, 0], w: 5, h: 5 }]);
    const h = new CanvasHistory(s);
    h.clear();
    const close = h.openStep();
    h.group(() => s.remove(['a']));
    h.group(() => s.remove(['b']));
    close();
    h.group(() => s.remove(['c']));
    expect(h.undoDepth).toBe(2);
    h.undo();
    expect(s.has('c')).toBe(true);
    expect(s.has('a')).toBe(false);
    h.undo();
    expect(s.has('a') && s.has('b')).toBe(true);
  });

  it('closing twice is harmless and a nested open joins the outer step', () => {
    const s = new CanvasStore();
    s.addMany([{ id: 'a', kind: 'shape', transform: [0, 0], w: 5, h: 5 }, { id: 'b', kind: 'shape', transform: [9, 0], w: 5, h: 5 }]);
    const h = new CanvasHistory(s);
    h.clear();
    const outer = h.openStep();
    const inner = h.openStep();
    h.group(() => s.remove(['a']));
    inner();
    inner();
    h.group(() => s.remove(['b']));
    outer();
    expect(h.undoDepth).toBe(1);
  });
});
