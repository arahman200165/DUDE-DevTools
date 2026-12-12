/** The Milestone 966 spike's merge tests (docs/delivery/spikes/ss4/canvas/merge.test.ts), run against the real store. */
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { CanvasStore } from './store.js';
import { generateNKeysBetween } from './fractional.js';
import { CanvasIndex } from './spatial-index.js';
import { fragmentText } from './text.js';
import type { ElementInit } from './types.js';
import { connector, frame, ink, rng, shape } from './__fixtures__/scene.js';

function base(): CanvasStore {
  const s = new CanvasStore();
  const zs = generateNKeysBetween(null, null, 40);
  let zi = 0;
  const specs: ElementInit[] = [];
  for (let i = 0; i < 10; i++) specs.push(ink(`ink${i}`, i + 1, { z: zs[zi++] }));
  for (let i = 0; i < 8; i++) specs.push(shape(`shape${i}`, i * 100, 0, { z: zs[zi++] }));
  for (let i = 0; i < 4; i++) specs.push({ id: `text${i}`, kind: 'text', z: zs[zi++], transform: [i * 100, 200], w: 120, h: 40, text: `hello ${i}` });
  for (let i = 0; i < 3; i++) specs.push({ id: `card${i}`, kind: 'card', z: zs[zi++], transform: [i * 200, 400], w: 180, h: 100, data: { item: `item${i}`, title: `Card ${i}` } });
  for (let i = 0; i < 2; i++) specs.push({ id: `img${i}`, kind: 'image', z: zs[zi++], transform: [i * 200, 600], w: 160, h: 100, data: { sha: `sha${i}` } });
  for (let i = 0; i < 2; i++) specs.push(connector(`conn${i}`, { z: zs[zi++], bindA: `shape${i}`, bindB: `shape${i + 1}` }));
  specs.push(frame('frame0', 0, 0, 1000, 1000, { z: zs[zi++] }));
  s.addMany(specs);
  return s;
}
const clone = (s: CanvasStore): CanvasStore => {
  const d = new Y.Doc();
  Y.applyUpdate(d, Y.encodeStateAsUpdate(s.doc));
  return new CanvasStore(d);
};
const merge = (a: CanvasStore, b: CanvasStore): void => {
  const ua = Y.encodeStateAsUpdate(a.doc);
  const ub = Y.encodeStateAsUpdate(b.doc);
  Y.applyUpdate(a.doc, ub);
  Y.applyUpdate(b.doc, ua);
};
const topId = (s: CanvasStore): string => s.list().at(-1)!.id;
const textNode = (s: CanvasStore, id: string): Y.XmlText => (s.fragment(id)!.get(0) as Y.XmlElement).get(0) as Y.XmlText;

describe('offline merge of two replicas', () => {
  it('add, move, erase, z-order, connector rebinding, delete vs move: converge in five merge orders', () => {
    const origin = base();
    const A = clone(origin);
    const B = clone(origin);

    // replica A, offline
    A.addMany([1, 2, 3, 4, 5].map((i) => ink(`a-ink${i}`, 100 + i)));
    A.move(['shape0', 'shape1', 'shape2'], 10, 20);
    A.remove(['ink0', 'ink1']); // B moves these
    A.reorder(['shape1'], 'front');
    A.bindConnector('conn0', 'b', 'shape5'); // B binds the same end to shape6
    A.bindConnector('conn1', 'b', 'shape7'); // B deletes shape7
    A.restyle(['shape3'], { fill: '#f00' }); // B moves shape3: both survive
    textNode(A, 'text0').insert(5, ' A');

    // replica B, offline
    B.addMany([1, 2, 3, 4, 5].map((i) => ink(`b-ink${i}`, 200 + i)));
    B.move(['ink0', 'ink1', 'ink2'], 5, 5); // ink0 and ink1 are erased by A, ink2 survives and moves
    B.move(['shape1'], -7, 3); // A moves shape1 too: last writer wins on x
    B.reorder(['shape1'], 'back'); // A: front; concurrent z writes converge to one winner
    B.bindConnector('conn0', 'b', 'shape6');
    B.bindConnector('conn0', 'a', 'shape3'); // the other end is an independent key: both survive
    B.remove(['shape7']);
    B.move(['shape3'], 30, 30);
    textNode(B, 'text0').insert(0, 'B ');

    // merge in several orders, including a third replica fed the updates in another order
    const A2 = clone(A);
    const B2 = clone(B);
    merge(A, B);
    Y.applyUpdate(B2.doc, Y.encodeStateAsUpdate(A2.doc));
    Y.applyUpdate(A2.doc, Y.encodeStateAsUpdate(B.doc));
    const C = new CanvasStore();
    Y.applyUpdate(C.doc, Y.encodeStateAsUpdate(B.doc));
    Y.applyUpdate(C.doc, Y.encodeStateAsUpdate(origin.doc));
    Y.applyUpdate(C.doc, Y.encodeStateAsUpdate(A2.doc));

    const snaps = [A, B, A2, B2, C].map((r) => r.canonicalJson());
    for (const s of snaps) expect(s).toBe(snaps[0]);
    const m = A;
    for (let i = 1; i <= 5; i++) {
      expect(m.has(`a-ink${i}`)).toBe(true);
      expect(m.has(`b-ink${i}`)).toBe(true);
    }
    // delete wins over move
    expect(m.has('ink0')).toBe(false);
    expect(m.has('ink1')).toBe(false);
    expect(m.has('ink2')).toBe(true);
    expect(m.map.get('ink2')!.get('x')).toEqual([5, 5]);
    expect(m.has('shape7')).toBe(false);
    // connector: the a end from B, the b end one deterministic winner, the dangling target falls back to the free point
    const c0 = m.connector('conn0')!;
    expect(c0.aBound && c0.bBound).toBe(true);
    expect(m.get('conn0')!.bindA).toEqual({ id: 'shape3' });
    expect(['shape5', 'shape6']).toContain(m.get('conn0')!.bindB!.id);
    const c1 = m.connector('conn1')!;
    expect(m.has('conn1')).toBe(true);
    expect(c1.bBound).toBe(false);
    expect(c1.b).toEqual([100, 0]);
    // a restyle and a move of one element both survive
    expect(m.get('shape3')!.style).toEqual({ stroke: '#ffffff', sw: 2, fill: '#f00' });
    expect(m.map.get('shape3')!.get('x')).toEqual([330, 30]);
    // concurrent inserts into one paragraph both survive
    const t = fragmentText(m.fragment('text0')!);
    expect(t).toContain('B ');
    expect(t).toContain(' A');
    // one total order, identical everywhere
    expect(A.list().map((e) => e.id)).toEqual(C.list().map((e) => e.id));
    expect(new Set(A.ids()).size).toBe(A.size);
    // no loss, no duplication: 40 base + 10 added - 2 erased ink - 1 erased shape
    expect(m.size).toBe(origin.size + 10 - 3);
  });

  it('two replicas that insert at the same place get distinct, deterministically ordered elements', () => {
    const origin = base();
    const A = clone(origin);
    const B = clone(origin);
    const top = topId(origin);
    A.add(shape('zA', 0, 0, { z: A.zBetween(top, null) }));
    B.add(shape('zB', 0, 0, { z: B.zBetween(top, null) }));
    expect(A.get('zA')!.z).toBe(B.get('zB')!.z); // the collision the tie-break is for
    merge(A, B);
    expect(A.canonicalJson()).toBe(B.canonicalJson());
    expect(A.list().map((e) => e.id).slice(-2)).toEqual(['zA', 'zB']);
    expect(typeof A.zBetween('zA', 'zB')).toBe('string'); // a later insert between the colliding pair does not throw
    // and one that omits z altogether lands above both
    A.add(shape('zC', 0, 0));
    expect(topId(A)).toBe('zC');
  });

  it('an erase and a later field write from another replica never resurrect the element, in either merge order', () => {
    const origin = base();
    for (const flip of [false, true]) {
      const A = clone(origin);
      const B = clone(origin);
      A.remove(['shape4']);
      B.move(['shape4'], 1, 1);
      B.restyle(['shape4'], { fill: '#0f0' });
      B.setZ('shape4', 'a9');
      B.resize('shape4', 5, 5);
      B.reparent(['shape4'], 'frame0');
      if (flip) merge(B, A);
      else merge(A, B);
      expect(A.has('shape4')).toBe(false);
      expect(B.has('shape4')).toBe(false);
      expect(A.canonicalJson()).toBe(B.canonicalJson());
    }
  });

  it('a frame deleted on one replica while the other adds a child: the child stays, and its parent reads as gone', () => {
    const origin = base();
    const A = clone(origin);
    const B = clone(origin);
    A.remove(['frame0']);
    B.add(shape('kid', 10, 10, { parent: 'frame0' }));
    merge(A, B);
    expect(A.canonicalJson()).toBe(B.canonicalJson());
    expect(A.has('kid')).toBe(true);
    expect(A.parentOf('kid')).toBeUndefined();
  });

  it('25 randomised three-replica runs of 60 operations converge, and no erased element survives', () => {
    for (let run = 0; run < 25; run++) {
      const r = rng(1000 + run);
      const origin = base();
      const reps = [clone(origin), clone(origin), clone(origin)];
      const erased = new Set<string>();
      let n = 0;
      for (let op = 0; op < 60; op++) {
        const rep = reps[Math.floor(r() * 3)]!;
        const ids = rep.ids();
        const pick = (): string => ids[Math.floor(r() * ids.length)]!;
        const k = r();
        if (k < 0.25) rep.add(shape(`n${run}-${n++}`, r() * 1000, r() * 1000, { w: 50, h: 50 }));
        else if (k < 0.45) {
          const id = pick();
          if (id) {
            rep.remove([id]);
            erased.add(id);
          }
        } else if (k < 0.7) rep.move([pick()], r() * 50, r() * 50, { withChildren: false });
        else if (k < 0.8) rep.reorder([pick()], (['front', 'back', 'forward', 'backward'] as const)[Math.floor(r() * 4)]!);
        else if (k < 0.9) {
          const target = pick();
          const kind = rep.get(target)?.kind;
          rep.bindConnector(r() < 0.5 ? 'conn0' : 'conn1', r() < 0.5 ? 'a' : 'b', r() < 0.2 || kind === 'connector' || !target ? null : target, { freePoint: [r() * 100, r() * 100] });
        } else if (k < 0.95) rep.restyle([pick()], { fill: '#' + Math.floor(r() * 0xffffff).toString(16).padStart(6, '0') });
        else merge(reps[0]!, reps[1]!); // random partial syncs
      }
      const order = [0, 1, 2].sort(() => r() - 0.5);
      for (let pass = 0; pass < 2; pass++) for (const i of order) for (const j of order) if (i !== j) merge(reps[i]!, reps[j]!);
      const s0 = reps[0]!.canonicalJson();
      expect(reps[1]!.canonicalJson()).toBe(s0);
      expect(reps[2]!.canonicalJson()).toBe(s0);
      for (const id of erased) expect(reps[0]!.has(id)).toBe(false);
      expect(reps[0]!.list().map((e) => e.id)).toEqual(reps[2]!.list().map((e) => e.id));
    }
  });

  it('an index on each replica agrees after a merge', () => {
    const origin = base();
    const A = clone(origin);
    const B = clone(origin);
    const ia = new CanvasIndex(A);
    const ib = new CanvasIndex(B);
    A.move(['shape0', 'shape1'], 500, 500);
    A.remove(['shape2']);
    B.move(['shape1'], -500, 0);
    B.addMany([shape('nb', 3, 3)]);
    merge(A, B);
    const view = { x0: -2000, y0: -2000, x1: 4000, y1: 4000 };
    expect(ia.query(view).map((e) => e.id)).toEqual(ib.query(view).map((e) => e.id));
    for (const id of A.ids()) expect(ia.boundsOf(id)).toEqual(ib.boundsOf(id));
  });
});
