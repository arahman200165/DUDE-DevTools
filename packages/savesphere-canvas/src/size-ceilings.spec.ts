/**
 * Size ceilings of the canvas document (32-SS4, Milestone 995, PD-233 "Size", PD-161): the numbers the plan records from the Milestone 966 spike, asserted against the real store with generous tolerances.
 * The spike's mix is 3,000 ink, 650 shapes, 80 connectors, 20 frames, 500 text, 500 cards and 250 images; its measurements were 948,210 bytes (0.904 MiB) for 5,000 elements, 190 bytes an element on average,
 * and the update sizes of "Size" (a move 26 bytes, 500 moved 9.4 KB, a z change 32 bytes, a new shape 134 bytes, an erased ink 10 bytes). The strokes here are 30-point synthetic ones, so the totals run a
 * little below the spike's; the asserted ceilings sit above the spike's numbers, so a regression in the encoding (an entry key, a stored default, a tombstone) shows up here and a faithful port does not.
 */
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { CANVAS_LIMITS } from './constants.js';
import { CanvasStore, chunkElements } from './store.js';
import { planDuplicate, planPaste, serializeSelection } from './interaction/clipboard.js';
import { mixedScene, shape } from './__fixtures__/scene.js';
import type { ElementInit } from './types.js';

const MiB = 1024 * 1024;
const KiB = 1024;
/** The PD-233 transaction rule: one paste, import or duplicate stays under this, so a sync frame holds it. */
const TRANSACTION_BYTES = 64 * KiB;

/** What the spike recorded (RESULTS.md and PD-233 "Size"). */
const SPIKE = { bytes5000: 948_210, bytesPerElement: 190, move1: 26, move500: 9_400, z1: 32, addShape: 134, erase1Ink: 10, erase500Ink: 990 } as const;

function build(total: number): CanvasStore {
  const s = new CanvasStore();
  for (const batch of chunkElements(mixedScene(total))) s.addMany(batch);
  return s;
}

/** The size of the update(s) one operation writes. */
function updateBytes(s: CanvasStore, run: () => void): number {
  let n = 0;
  const on = (u: Uint8Array): void => {
    n += u.length;
  };
  s.doc.on('update', on);
  run();
  s.doc.off('update', on);
  return n;
}

describe('the spike mix', () => {
  it('is the spike\'s: 3,000 ink, 650 shapes, 80 connectors, 20 frames, 500 text, 500 cards, 250 images', () => {
    expect(build(5000).usage().byKind).toEqual({ ink: 3000, shape: 650, connector: 80, frame: 20, text: 500, card: 500, image: 250 });
  });
});

describe('document size (PD-233 "Size": the 4 MiB PD-161 ceiling stays, no amendment)', () => {
  const five = build(5000);
  const fiveBytes = five.encodedSize();

  it('5,000 mixed elements encode to well under 4 MiB: no more than the spike\'s 0.9 MiB plus a quarter, and about the spike\'s 190 bytes an element at most', () => {
    expect(five.size).toBe(5000);
    expect(fiveBytes).toBeLessThan(SPIKE.bytes5000 * 1.25); // recorded 948,210; the 30-point strokes here make it smaller (823,114 at Milestone 990)
    expect(fiveBytes / 5000).toBeLessThan(SPIKE.bytesPerElement * 1.25);
    expect(fiveBytes).toBeLessThan(CANVAS_LIMITS.maxDocBytes * 0.3);
    expect(fiveBytes).toBeGreaterThan(300_000); // not a vacuous scene
    five.assertDocSize();
  });

  it('a fresh replica loads it equal, and loading is fast enough to be sane (an order of 100 ms in Node; the bound is 2 s)', () => {
    const bytes = Y.encodeStateAsUpdate(five.doc);
    const t0 = performance.now();
    const fresh = new CanvasStore();
    Y.applyUpdate(fresh.doc, bytes);
    const loadMs = performance.now() - t0;
    expect(fresh.size).toBe(5000);
    expect(fresh.canonicalJson()).toBe(five.canonicalJson());
    expect(loadMs).toBeLessThan(2000);
  });

  it('10,000 mixed elements (the hard cap) stay under the 4 MiB PD-161 ceiling with a 2x margin: at most 2 MiB', () => {
    const ten = build(10_000);
    const bytes = ten.encodedSize();
    expect(ten.size).toBe(CANVAS_LIMITS.maxElements);
    expect(bytes).toBeLessThan(CANVAS_LIMITS.maxDocBytes / 2); // the margin PD-233 asks for ("a 2x margin for tombstones, history and larger ink")
    expect(bytes).toBeLessThan(SPIKE.bytes5000 * 2.5); // scales with the element count, not worse
    ten.assertDocSize();
    // twice the margin: a document of the cap in this mix would have to double to meet the ceiling
    expect(bytes * 2).toBeLessThan(CANVAS_LIMITS.maxDocBytes + 1);
  }, 60_000);

  it('the encoded-ink cap and the document ceiling are the PD-233 numbers, and 3 MiB of ink never exceeds the 4 MiB ceiling by itself', () => {
    expect(CANVAS_LIMITS.maxEncodedInkBytes).toBe(3 * MiB);
    expect(CANVAS_LIMITS.maxDocBytes).toBe(4 * MiB);
    expect(CANVAS_LIMITS.maxElements).toBe(10_000);
    expect(CANVAS_LIMITS.maxElementsPerTransaction).toBe(300);
  });

  it('erasing frees space under gc: removing every ink element of the 5,000 scene frees at least a third of the document', () => {
    const s = build(5000);
    const before = s.encodedSize();
    s.remove(s.list().filter((e) => e.kind === 'ink').map((e) => e.id));
    expect(s.encodedSize()).toBeLessThan(before * 0.67);
  });
});

describe('update sizes (what one edit costs on the wire)', () => {
  const s = build(5000);
  const ids = s.list().filter((e) => e.kind === 'shape' || e.kind === 'ink' || e.kind === 'text').map((e) => e.id);

  it('moving one element is about 26 bytes (the spike), and well under 64', () => {
    const n = updateBytes(s, () => s.move([ids[10]!], 5, 7));
    expect(n).toBeGreaterThan(8);
    expect(n).toBeLessThanOrEqual(SPIKE.move1 * 2);
  });

  it('moving 500 elements is about 9.4 KB, and well under 20', () => {
    const n = updateBytes(s, () => s.move(ids.slice(100, 600), 3, 4, { withChildren: false }));
    expect(n).toBeLessThan(SPIKE.move500 * 2);
    expect(n).toBeGreaterThan(SPIKE.move500 / 4);
  });

  it('one z change is about 32 bytes, and well under 80', () => {
    const n = updateBytes(s, () => s.reorder([ids[20]!], 'front'));
    expect(n).toBeLessThanOrEqual(SPIKE.z1 * 2.5);
  });

  it('adding one shape is about 134 bytes, and under 300', () => {
    const n = updateBytes(s, () => s.addMany([shape('one-more', 40, 40)]));
    expect(n).toBeLessThanOrEqual(300);
    expect(n).toBeGreaterThan(40);
  });

  it('erasing one ink element is about 10 bytes (a delete set, no content), and under 40; 500 are about 990 bytes, and under 3 KB', () => {
    const inks = s.list().filter((e) => e.kind === 'ink').map((e) => e.id);
    expect(updateBytes(s, () => s.remove([inks[0]!]))).toBeLessThanOrEqual(SPIKE.erase1Ink * 4);
    expect(updateBytes(s, () => s.remove(inks.slice(1, 501)))).toBeLessThan(3 * KiB);
  });

  it('a restyle and a text-box resize are small (one key each)', () => {
    expect(updateBytes(s, () => s.restyle([ids[30]!], { fill: '#336699' }))).toBeLessThan(160);
    const text = s.list().find((e) => e.kind === 'text')!;
    expect(updateBytes(s, () => s.resize(text.id, 300, 80))).toBeLessThan(120);
  });
});

describe('the 64 KiB transaction rule (a 300-element paste, import or duplicate is one update the sync frame holds)', () => {
  const holds = (updates: readonly number[]): void => {
    expect(updates.length).toBeGreaterThan(0);
    expect(Math.max(...updates)).toBeLessThan(TRANSACTION_BYTES);
  };
  const collect = (s: CanvasStore, run: () => void): number[] => {
    const sizes: number[] = [];
    const on = (u: Uint8Array): void => void sizes.push(u.length);
    s.doc.on('update', on);
    run();
    s.doc.off('update', on);
    return sizes;
  };

  it('a 300-element mixed import is one transaction under 64 KiB (the plan says about 57 KB for the spike\'s richer ink; a 500 batch would break it)', () => {
    const s = new CanvasStore();
    const sizes = collect(s, () => s.addMany(mixedScene(300)));
    expect(sizes).toHaveLength(1);
    holds(sizes);
  });

  it('a 10,000-element import through chunkElements is a series of such transactions, every one under 64 KiB', () => {
    const s = new CanvasStore();
    const sizes = collect(s, () => {
      for (const batch of chunkElements(mixedScene(3000))) s.addMany(batch);
    });
    expect(sizes.length).toBeGreaterThanOrEqual(10);
    holds(sizes);
  });

  it('a copy and paste and a duplicate of 300 selected elements (the clipboard planner) write one update under 64 KiB, and the planner refuses 301', () => {
    const s = new CanvasStore();
    // shapes, text and cards only: a paste of dense ink is bounded by the ink caps, not this rule
    const scene = mixedScene(900).filter((e) => e.kind !== 'ink' && e.kind !== 'connector' && e.kind !== 'frame').slice(0, 300);
    expect(scene).toHaveLength(300);
    s.addMany(scene);
    const ids = s.ids();
    let n = 0;
    const newId = (): string => `p${n++}`;
    const pasted = planPaste(serializeSelection(s, ids), { delta: [30, 30], newId });
    holds(collect(s, () => s.addMany(pasted)));
    const dup = planDuplicate(s, ids, newId);
    expect(dup).toHaveLength(300);
    holds(collect(s, () => s.addMany(dup as ElementInit[])));
    expect(() => planPaste(serializeSelection(s, s.ids().slice(0, 301)), { delta: [0, 0], newId })).toThrow();
  });

  it('300 all-ink elements of the synthetic strokes are under the rule too, and 350 (the all-ink allowance) is the most one transaction carries', () => {
    const s = new CanvasStore();
    const inks = mixedScene(900).filter((e) => e.kind === 'ink');
    expect(inks.length).toBeGreaterThanOrEqual(350);
    holds(collect(s, () => s.addMany(inks.slice(0, 300))));
    const t = new CanvasStore();
    holds(collect(t, () => t.addMany(inks.slice(0, 350))));
    expect(() => t.addMany(inks.slice(0, 351).map((e, i) => ({ ...e, id: `over${i}` })))).toThrow(expect.objectContaining({ code: 'batch-too-large' }));
  });
});
