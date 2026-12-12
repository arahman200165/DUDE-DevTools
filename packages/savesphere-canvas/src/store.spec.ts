import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { CANVAS_LIMITS } from './constants.js';
import { CanvasError, type CanvasErrorCode } from './errors.js';
import { chunkElements, CanvasStore } from './store.js';
import { inkElements } from './ink-element.js';
import { sortByZ } from './order.js';
import type { ChangeSet, ElementInit } from './types.js';
import { connector, frame, ink, penStroke, shape } from './__fixtures__/scene.js';

const code = (fn: () => unknown): CanvasErrorCode | undefined => {
  try {
    fn();
  } catch (e) {
    if (e instanceof CanvasError) return e.code;
    throw e;
  }
  return undefined;
};

describe('adding and reading', () => {
  it('stores an element with the PD-233 keys and reads it back', () => {
    const s = new CanvasStore();
    s.add(shape('a', 10, 20, { style: { stroke: '#fff', fill: '#f00', sw: 3 } }));
    const entry = s.map.get('a')!;
    expect(Array.from(entry.keys()).sort()).toEqual(['d', 'h', 'k', 's', 'w', 'x', 'z']);
    expect(entry.get('x')).toEqual([10, 20]);
    expect(s.get('a')).toMatchObject({ id: 'a', kind: 'shape', transform: [1, 0, 0, 1, 10, 20], w: 80, h: 60, data: { shape: 'rectangle' }, style: { fill: '#f00', sw: 3 } });
    expect(s.get('missing')).toBeUndefined();
    expect(s.size).toBe(1);
  });

  it('assigns z keys above the top in batch order, and keeps explicit keys', () => {
    const s = new CanvasStore();
    s.addMany([shape('a', 0, 0), shape('b', 0, 0), shape('c', 0, 0, { z: 'Zz' })]);
    s.add(shape('d', 0, 0));
    const order = s.list().map((e) => e.id);
    expect(order[0]).toBe('c');
    expect(order.slice(1)).toEqual(['a', 'b', 'd']);
    expect(order).toEqual(sortByZ(s.list()).map((e) => e.id));
  });

  it('keeps ink entries exactly as in the ink store (d blob, c colour, x transform)', () => {
    const s = new CanvasStore();
    s.add(ink('i', 3, { color: '#ff0000', transform: [4, 5] }));
    const entry = s.map.get('i')!;
    expect(entry.get('d')).toBeInstanceOf(Uint8Array);
    expect(entry.get('c')).toBe('#ff0000');
    expect(entry.get('x')).toEqual([4, 5]);
    const stroke = s.stroke('i')!;
    expect(stroke.id).toBe('i');
    expect(stroke.color).toBe('#ff0000');
    expect(stroke.transform).toEqual([1, 0, 0, 1, 4, 5]);
    expect(stroke.points.length).toBe(30);
    expect(s.stroke('i')!.points).toBe(stroke.points); // cached per blob
  });

  it('a text element holds a Y.XmlFragment under f, filled with the text', () => {
    const s = new CanvasStore();
    s.add({ id: 't', kind: 'text', transform: [0, 0], w: 100, h: 30, text: 'hello\nworld' });
    expect(s.map.get('t')!.get('f')).toBeInstanceOf(Y.XmlFragment);
    expect(s.text('t')).toBe('hello\nworld');
    s.setText('t', 'changed');
    expect(s.text('t')).toBe('changed');
    s.add({ id: 't2', kind: 'text', transform: [0, 0], w: 100, h: 30 });
    expect(s.fragment('t2')).toBeInstanceOf(Y.XmlFragment);
    expect(s.text('t2')).toBe('');
    expect(s.fragment('nope')).toBeUndefined();
  });

  it('refuses a malformed element with a closed code and writes nothing', () => {
    const s = new CanvasStore();
    s.add(shape('a', 0, 0));
    const cases: [ElementInit, CanvasErrorCode][] = [
      [{ id: '', kind: 'shape', w: 1, h: 1 }, 'invalid-element'],
      [{ id: 'x', kind: 'blob' as never, w: 1, h: 1 }, 'invalid-element'],
      [{ id: 'x', kind: 'shape' }, 'invalid-element'], // a box needs w and h
      [{ id: 'x', kind: 'shape', w: -1, h: 1 }, 'invalid-element'],
      [{ id: 'x', kind: 'shape', w: NaN, h: 1 }, 'invalid-element'],
      [{ id: 'x', kind: 'ink' }, 'invalid-element'],
      [{ id: 'x', kind: 'shape', w: 1, h: 1, data: { shape: 'blob' } }, 'invalid-element'],
      [{ id: 'x', kind: 'shape', w: 1, h: 1, color: 'red' }, 'invalid-element'],
      [{ id: 'x', kind: 'shape', w: 1, h: 1, text: 'no' }, 'invalid-element'],
      [{ id: 'x', kind: 'shape', w: 1, h: 1, bindA: 'a' }, 'invalid-element'],
      [{ id: 'x', kind: 'connector', pointA: [NaN, 0] }, 'invalid-element'],
      [{ id: 'x', kind: 'shape', w: 1, h: 1, transform: [1, 2, 3] }, 'invalid-transform'],
      [{ id: 'x', kind: 'shape', w: 1, h: 1, transform: [1, 0, 0, 0, 0, 0] }, 'invalid-transform'],
      [{ id: 'x', kind: 'shape', w: 1, h: 1, transform: [Infinity, 0] }, 'invalid-transform'],
      [{ id: 'x', kind: 'shape', w: 1, h: 1, z: 'not a key' }, 'invalid-order-key'],
      [{ id: 'a', kind: 'shape', w: 1, h: 1 }, 'duplicate-id'],
      [{ id: 'x', kind: 'shape', w: 1, h: 1, parent: 'a' }, 'invalid-parent'],
      [{ id: 'x', kind: 'shape', w: 1, h: 1, parent: 'gone' }, 'invalid-parent'],
    ];
    for (const [init, want] of cases) expect(code(() => s.addMany([shape('ok', 0, 0), init]))).toBe(want);
    expect(code(() => s.addMany([shape('y', 0, 0), shape('y', 1, 1)]))).toBe('duplicate-id');
    expect(s.ids()).toEqual(['a']); // not even the valid first element of each refused batch
  });

  it('refuses a document with gc off', () => {
    const doc = new Y.Doc({ gc: false });
    expect(code(() => new CanvasStore(doc))).toBe('document-gc-off');
  });
});

describe('batches and limits', () => {
  it('refuses a batch over 300 elements whole, accepts exactly 300, allows 350 for all-ink', () => {
    const s = new CanvasStore();
    const shapes = Array.from({ length: 301 }, (_, i) => shape(`s${i}`, i, 0));
    expect(code(() => s.addMany(shapes))).toBe('batch-too-large');
    expect(s.size).toBe(0);
    expect(s.addMany(shapes.slice(0, 300))).toHaveLength(300);
    const inks = Array.from({ length: 351 }, (_, i) => ink(`i${i}`, i % 20));
    expect(code(() => s.addMany(inks))).toBe('batch-too-large');
    expect(s.addMany(inks.slice(0, 350))).toHaveLength(350);
    // 350 elements are fine only when every one is ink
    expect(code(() => s.addMany([...Array.from({ length: 300 }, (_, i) => ink(`j${i}`, 1)), shape('one-more', 0, 0)]))).toBe('batch-too-large');
    expect(s.size).toBe(650);
  });

  it('chunkElements yields legal batches in order', () => {
    const items = [...Array.from({ length: 700 }, (_, i) => shape(`s${i}`, 0, 0)), ...Array.from({ length: 800 }, (_, i) => ink(`i${i}`, 1))];
    const chunks = chunkElements(items);
    expect(chunks.flat().map((e) => e.id)).toEqual(items.map((e) => e.id));
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(c.every((e) => e.kind === 'ink') ? 350 : 300);
    const s = new CanvasStore();
    for (const c of chunks) s.addMany(c);
    expect(s.size).toBe(1500);
  });

  it('refuses past 10,000 elements whole', () => {
    const s = new CanvasStore();
    const all = Array.from({ length: CANVAS_LIMITS.maxElements }, (_, i) => shape(`s${String(i).padStart(5, '0')}`, i, 0));
    for (const c of chunkElements(all)) s.addMany(c);
    expect(s.size).toBe(10_000);
    expect(s.status()).toMatchObject({ full: true, overLimit: false, elementsRemaining: 0 });
    expect(code(() => s.add(shape('one-more', 0, 0)))).toBe('too-many-elements');
    expect(s.size).toBe(10_000);
    s.remove(['s00000']);
    expect(s.add(shape('one-more', 0, 0))).toBe('one-more');
  });

  it('refuses ink past the 3 MiB encoded cap, counting blob bytes plus the per-element overhead', () => {
    const s = new CanvasStore();
    const big = (id: string): ElementInit => ({ id, kind: 'ink', data: new Uint8Array(1024 * 1024 - CANVAS_LIMITS.inkByteOverhead) });
    s.addMany([big('a'), big('b')]);
    expect(s.usage().inkBytes).toBe(2 * 1024 * 1024);
    expect(code(() => s.addMany([big('c'), big('d')]))).toBe('too-much-encoded-ink');
    expect(s.size).toBe(2);
    s.add(big('c'));
    expect(s.usage().inkBytes).toBe(3 * 1024 * 1024);
    expect(s.status().full).toBe(true);
    expect(code(() => s.add(ink('e', 1)))).toBe('too-much-encoded-ink');
  });

  it('flags, and does not reject, a merged canvas that is over a limit', () => {
    const a = new CanvasStore();
    const b = new CanvasStore();
    const big = (id: string): ElementInit => ({ id, kind: 'ink', data: new Uint8Array(1024 * 1024 - 32) });
    a.addMany([big('a1'), big('a2')]);
    b.addMany([big('b1'), big('b2')]);
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
    expect(a.status().overLimit).toBe(true);
    expect(a.status().inkBytesRemaining).toBeLessThan(0);
  });

  it('splits a stroke over 12,000 points into joined ink elements, or refuses without a newId', () => {
    const long = penStroke(1, 12_500, 'long');
    expect(code(() => new CanvasStore().addInk(long))).toBe('stroke-too-long');
    let n = 0;
    const s = new CanvasStore(undefined, { newId: () => `piece${n++}` });
    const ids = s.addInk(long);
    expect(ids).toEqual(['long', 'piece0']);
    const [a, b] = ids.map((id) => s.stroke(id)!);
    expect(a!.points.length).toBeLessThanOrEqual(12_000);
    expect(a!.points.length + b!.points.length).toBe(12_500 + 1); // the joint point is repeated
    expect(a!.points.at(-1)!.x).toBeCloseTo(b!.points[0]!.x, 1);
    expect(s.list().map((e) => e.id)).toEqual(['long', 'piece0']);
    expect(inkElements(penStroke(2), { z: 'a5' })[0]!.z).toBe('a5');
  });

  it('checks the encoded document against the 4 MiB ceiling', () => {
    const s = new CanvasStore();
    expect(s.encodedSize()).toBeGreaterThan(0);
    s.assertDocSize();
    s.add(shape('a', 0, 0));
    expect(code(() => s.addMany([{ id: 'huge', kind: 'ink', data: new Uint8Array(CANVAS_LIMITS.maxDocBytes) }], { checkDocSize: true }))).toBe('too-much-encoded-ink');
    expect(code(() => s.addMany([{ id: 'huge', kind: 'image', w: 1, h: 1, data: { sha: 'x'.repeat(8) } }], { checkDocSize: true }))).toBeUndefined();
  });
});

describe('changing elements', () => {
  it('move, resize, rotate and restyle write only their own fields', () => {
    const s = new CanvasStore();
    s.add(shape('a', 10, 10));
    s.move(['a'], 5, -5);
    expect(s.map.get('a')!.get('x')).toEqual([15, 5]);
    expect(s.map.get('a')!.get('s')).toEqual({ stroke: '#ffffff', sw: 2 });
    s.rotate(['a'], Math.PI / 2, [0, 0]);
    const t = s.get('a')!.transform!;
    expect(t[0]).toBeCloseTo(0);
    expect(t[1]).toBeCloseTo(1);
    expect(t[4]).toBeCloseTo(-5);
    expect(t[5]).toBeCloseTo(15);
    s.resize('a', 200, 100);
    expect(s.get('a')).toMatchObject({ w: 200, h: 100 });
    s.resize('a', 50, 50, [1, 0, 0, 1, 7, 8]);
    expect(s.map.get('a')!.get('x')).toEqual([7, 8]);
    s.restyle(['a'], { fill: '#00f', sw: undefined });
    expect(s.map.get('a')!.get('s')).toEqual({ stroke: '#ffffff', fill: '#00f' });
    s.setData('a', { shape: 'ellipse' });
    expect(s.get('a')!.data).toEqual({ shape: 'ellipse' });
    expect(code(() => s.setData('a', { shape: 'blob' }))).toBe('invalid-element');
    expect(code(() => s.resize('a', -1, 1))).toBe('invalid-element');
    expect(code(() => s.transform(['a'], [0, 0, 0, 0, 0, 0]))).toBe('invalid-transform');
    expect(code(() => s.move(['a'], NaN, 0))).toBe('invalid-transform');
  });

  it('rotates a selection about the centre of its bounds by default', () => {
    const s = new CanvasStore();
    s.addMany([shape('a', 0, 0, { style: { sw: 0 } }), shape('b', 100, 0, { style: { sw: 0 } })]); // together 0..180 x 0..60, centre (90, 30)
    s.rotate(['a', 'b'], Math.PI);
    const b = s.bounds('a')!;
    expect(b.x0).toBeCloseTo(100);
    expect(b.x1).toBeCloseTo(180);
    expect(s.bounds('b')!.x0).toBeCloseTo(0);
  });

  it('recolours ink only', () => {
    const s = new CanvasStore();
    s.addMany([ink('i', 1), shape('a', 0, 0)]);
    s.recolor(['i', 'a'], '#00ff00');
    expect(s.get('i')!.color).toBe('#00ff00');
    expect(s.get('a')!.color).toBeUndefined();
    expect(code(() => s.recolor(['i'], 'green'))).toBe('invalid-element');
  });

  it('a write to a deleted element is a no-op', () => {
    const s = new CanvasStore();
    s.add(shape('a', 0, 0));
    expect(s.remove(['a'])).toEqual(['a']);
    s.move(['a'], 1, 1);
    s.restyle(['a'], { fill: '#fff' });
    s.setZ('a', 'a5');
    s.resize('a', 1, 1);
    s.reorder(['a'], 'front');
    s.reparent(['a'], null);
    s.setData('a', { shape: 'ellipse' });
    s.setText('a', 'x');
    expect(s.size).toBe(0);
    expect(s.remove(['a'])).toEqual([]);
  });

  it('reorders: front, back, forward, backward, with several elements keeping their relative order', () => {
    const s = new CanvasStore();
    s.addMany(['a', 'b', 'c', 'd', 'e'].map((id) => shape(id, 0, 0)));
    const order = () => s.list().map((e) => e.id).join('');
    s.reorder(['a'], 'front');
    expect(order()).toBe('bcdea');
    s.reorder(['a'], 'back');
    expect(order()).toBe('abcde');
    s.reorder(['b', 'd'], 'front');
    expect(order()).toBe('acebd');
    s.reorder(['b', 'd'], 'back');
    expect(order()).toBe('bdace');
    s.reorder(['b', 'd'], 'forward');
    expect(order()).toBe('abdce');
    s.reorder(['b', 'd'], 'backward');
    expect(order()).toBe('bdace');
    s.reorder(['e'], 'forward'); // already on top
    expect(order()).toBe('bdace');
    expect(code(() => s.setZ('a', 'nope'))).toBe('invalid-order-key');
    s.setZ('c', s.zBetween(null, 'b'));
    expect(order()).toBe('cbdae');
  });

  it('delivers change sets for local and remote transactions, by end state', () => {
    const s = new CanvasStore(undefined, { origin: 'me' });
    const seen: ChangeSet[] = [];
    const off = s.onChange((c) => seen.push(c));
    s.addMany([shape('a', 0, 0), shape('b', 0, 0)]);
    s.move(['a'], 1, 1);
    s.setText('a', 'ignored for non-text'); // no fragment: no change
    s.remove(['b']);
    expect(seen.map((c) => [c.added, c.updated, c.removed])).toEqual([
      [['a', 'b'], [], []],
      [[], ['a'], []],
      [[], [], ['b']],
    ]);
    expect(seen.every((c) => c.local && c.origin === 'me')).toBe(true);
    const other = new CanvasStore();
    other.add(shape('r', 0, 0));
    Y.applyUpdate(s.doc, Y.encodeStateAsUpdate(other.doc));
    expect(seen.at(-1)).toMatchObject({ added: ['r'], local: false });
    const rev = s.revision;
    off();
    s.move(['a'], 1, 1);
    expect(s.revision).toBe(rev + 1);
    expect(seen).toHaveLength(4);
  });

  it('writes a text change under the element', () => {
    const s = new CanvasStore();
    s.add({ id: 't', kind: 'text', transform: [0, 0], w: 10, h: 10, text: 'a' });
    const seen: ChangeSet[] = [];
    s.onChange((c) => seen.push(c));
    s.setText('t', 'b');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ updated: ['t'], added: [], removed: [] });
  });
});

describe('frames', () => {
  const scene = () => {
    const s = new CanvasStore();
    s.addMany([frame('f', 0, 0, 500, 500), shape('a', 10, 10, { parent: 'f' }), shape('b', 100, 100, { parent: 'f' }), frame('g', 200, 200, 100, 100, { parent: 'f' }), shape('c', 210, 210, { parent: 'g' }), shape('out', 900, 900)]);
    return s;
  };

  it('groups children, nested frames included', () => {
    const s = scene();
    expect(s.childrenOf('f').map((e) => e.id).sort()).toEqual(['a', 'b', 'g']);
    expect(s.descendantsOf(['f']).sort()).toEqual(['a', 'b', 'c', 'g']);
    expect(s.parentOf('a')).toBe('f');
    expect(s.parentOf('out')).toBeUndefined();
  });

  it('moving a frame carries its descendants; moving a child does not carry the frame', () => {
    const s = scene();
    s.move(['f'], 50, 0);
    expect(s.get('f')!.transform![4]).toBe(50);
    expect(s.get('c')!.transform![4]).toBe(260);
    expect(s.get('out')!.transform![4]).toBe(900);
    s.move(['a'], 1, 0);
    expect(s.get('f')!.transform![4]).toBe(50);
    s.move(['f'], 1, 0, { withChildren: false });
    expect(s.get('b')!.transform![4]).toBe(150);
  });

  it('deleting a frame releases its children by default', () => {
    const s = scene();
    s.remove(['f']);
    expect(s.has('f')).toBe(false);
    expect(s.get('a')).toBeDefined();
    expect(s.get('a')!.parent).toBeUndefined();
    expect(s.get('g')!.parent).toBeUndefined();
    expect(s.get('c')!.parent).toBe('g'); // g still stands
  });

  it('deleting a frame can delete its descendants too', () => {
    const s = scene();
    expect(s.remove(['f'], { deleteChildren: true }).sort()).toEqual(['a', 'b', 'c', 'f', 'g']);
    expect(s.ids()).toEqual(['out']);
  });

  it('reparent puts elements in and out, refuses a non-frame and a cycle', () => {
    const s = scene();
    s.reparent(['out'], 'f');
    expect(s.parentOf('out')).toBe('f');
    s.reparent(['out'], null);
    expect(s.parentOf('out')).toBeUndefined();
    expect(code(() => s.reparent(['out'], 'a'))).toBe('invalid-parent');
    expect(code(() => s.reparent(['out'], 'gone'))).toBe('invalid-parent');
    expect(code(() => s.reparent(['f'], 'f'))).toBe('frame-cycle');
    expect(code(() => s.reparent(['f'], 'g'))).toBe('frame-cycle'); // g is inside f
    expect(code(() => s.addMany([frame('p', 0, 0, 1, 1, { parent: 'q' }), frame('q', 0, 0, 1, 1, { parent: 'p' })]))).toBe('frame-cycle');
  });

  it('a parent that no longer exists is not a parent', () => {
    const s = new CanvasStore();
    s.addMany([frame('f', 0, 0, 100, 100), shape('a', 0, 0, { parent: 'f' })]);
    s.map.delete('f'); // as a concurrent delete would leave it
    expect(s.get('a')!.parent).toBe('f');
    expect(s.parentOf('a')).toBeUndefined();
  });

  it('survives a parent cycle created by a merge', () => {
    const s = new CanvasStore();
    s.addMany([frame('f', 0, 0, 10, 10), frame('g', 0, 0, 10, 10)]);
    s.map.get('f')!.set('p', 'g');
    s.map.get('g')!.set('p', 'f');
    expect(s.descendantsOf(['f']).sort()).toEqual(['g']);
    s.move(['f'], 1, 1);
    expect(s.get('g')!.transform![4]).toBe(1);
  });
});

describe('connectors', () => {
  const scene = () => {
    const s = new CanvasStore();
    s.addMany([shape('a', 0, 0), shape('b', 300, 0), connector('c', { bindA: 'a', bindB: 'b', pointA: [1, 1], pointB: [2, 2] })]);
    return s;
  };

  it('binds, rebinds and unbinds one end at a time', () => {
    const s = scene();
    s.add(shape('d', 0, 300));
    s.bindConnector('c', 'b', 'd', { anchor: 't' });
    expect(s.get('c')!.bindB).toEqual({ id: 'd', a: 't' });
    expect(s.get('c')!.bindA).toEqual({ id: 'a' });
    s.bindConnector('c', 'a', null, { freePoint: [9, 9] });
    expect(s.get('c')).toMatchObject({ bindA: null, pointA: [9, 9] });
    expect(s.connector('c')!.aBound).toBe(false);
    expect(s.connector('c')!.a).toEqual([9, 9]);
    expect(code(() => s.bindConnector('c', 'a', 'nope'))).toBe('unknown-element');
    expect(code(() => s.bindConnector('c', 'a', 'c'))).toBe('invalid-element');
    expect(code(() => s.bindConnector('a', 'a', 'b'))).toBe('invalid-element');
    s.addMany([connector('c2')]);
    expect(code(() => s.bindConnector('c', 'a', 'c2'))).toBe('invalid-element');
    expect(s.connector('a')).toBeUndefined();
  });

  it('a connector bound to a deleted element becomes free at its last place; it is not deleted', () => {
    const s = scene();
    const before = s.connector('c')!;
    expect(before.aBound && before.bBound).toBe(true);
    s.remove(['b']);
    expect(s.has('c')).toBe(true);
    const after = s.connector('c')!;
    expect(after.bBound).toBe(false);
    expect(after.aBound).toBe(true);
    expect(after.b).toEqual(before.b);
    expect(s.get('c')).toMatchObject({ bindB: null, pointB: before.b });
    expect(s.get('c')!.bindA).toEqual({ id: 'a' });
  });

  it('a dangling binding (a remote delete) falls back to the free point', () => {
    const s = scene();
    s.map.delete('b');
    const r = s.connector('c')!;
    expect(r.bBound).toBe(false);
    expect(r.b).toEqual([2, 2]);
  });

  it('moving a connector moves only its free ends; its bound ends follow their targets', () => {
    const s = scene();
    s.addMany([connector('free', { pointA: [0, 0], pointB: [10, 0] })]);
    s.move(['c', 'free'], 5, 5);
    expect(s.get('c')).toMatchObject({ pointA: [1, 1], pointB: [2, 2] });
    expect(s.get('free')).toMatchObject({ pointA: [5, 5], pointB: [15, 5] });
    s.move(['a'], 0, 100);
    expect(s.connector('c')!.a[1]).toBeGreaterThan(50);
    expect(s.connectorsBoundTo('a').map((c) => c.id)).toEqual(['c']);
  });
});

describe('snapshots', () => {
  it('canonicalJson is the same for the same content however it was built', () => {
    const a = new CanvasStore();
    const b = new CanvasStore();
    a.addMany([shape('a', 0, 0, { z: 'a0' }), shape('b', 5, 5, { z: 'a1' })]);
    b.add(shape('b', 5, 5, { z: 'a1' }));
    b.add(shape('a', 0, 0, { z: 'a0' }));
    expect(a.canonicalJson()).toBe(b.canonicalJson());
    b.move(['a'], 1, 0);
    expect(a.canonicalJson()).not.toBe(b.canonicalJson());
  });

  it('usage counts by kind', () => {
    const s = new CanvasStore();
    s.addMany([shape('a', 0, 0), ink('i', 1), frame('f', 0, 0, 1, 1)]);
    expect(s.usage()).toMatchObject({ elements: 3, inkElements: 1, byKind: { shape: 1, ink: 1, frame: 1, text: 0 } });
    expect(s.status()).toMatchObject({ full: false, overLimit: false, elementsRemaining: 9997 });
  });
});
