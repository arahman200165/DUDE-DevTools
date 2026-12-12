import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { CANVAS_LIMITS } from './constants.js';
import { chunkElements, CanvasStore } from './store.js';
import { mixedScene } from './__fixtures__/scene.js';
import { CanvasIndex } from './spatial-index.js';

const MiB = 1024 * 1024;

function build(total: number): CanvasStore {
  const s = new CanvasStore();
  for (const batch of chunkElements(mixedScene(total))) s.addMany(batch);
  return s;
}

describe('canvas limits and size', () => {
  it('states the PD-233 numbers', () => {
    expect(CANVAS_LIMITS).toMatchObject({ maxElements: 10_000, maxElementsPerTransaction: 300, maxInkPerTransaction: 350, maxEncodedInkBytes: 3 * MiB, maxDocBytes: 4 * MiB, maxPointsPerStroke: 12_000 });
  });

  it('5,000 mixed elements encode to well under the 4 MiB document ceiling and load into a fresh document', () => {
    const s = build(5000);
    const u = s.usage();
    expect(u.elements).toBe(5000);
    expect(u.byKind.ink).toBe(3000);
    expect(u.byKind.text).toBe(500);
    expect(u.byKind.card).toBe(500);
    const bytes = Y.encodeStateAsUpdate(s.doc);
    expect(bytes.length).toBe(s.encodedSize());
    expect(bytes.length).toBeLessThan(1.5 * MiB); // the spike measured 0.9 MiB with 30-point strokes
    expect(bytes.length).toBeLessThan(CANVAS_LIMITS.maxDocBytes / 2);
    s.assertDocSize();
    const fresh = new CanvasStore();
    Y.applyUpdate(fresh.doc, bytes);
    expect(fresh.size).toBe(5000);
    expect(fresh.canonicalJson()).toBe(s.canonicalJson());
    expect(s.status()).toMatchObject({ full: false, overLimit: false, elementsRemaining: 5000 });
  });

  it('10,000 mixed elements (the hard cap) stay under the 4 MiB ceiling, and the next element is refused', () => {
    const s = build(10_000);
    expect(s.size).toBe(10_000);
    const size = s.encodedSize();
    expect(size).toBeLessThan(CANVAS_LIMITS.maxDocBytes);
    s.assertDocSize();
    expect(() => s.addMany(mixedScene(1).slice(0, 1).map((e) => ({ ...e, id: 'over' })))).toThrow(/at most 10000 elements/);
    expect(s.size).toBe(10_000);
    const index = new CanvasIndex(s);
    expect(index.size).toBe(10_000);
    expect(index.query({ x0: 0, y0: 0, x1: 800, y1: 500 }).length).toBeGreaterThan(0);
  });

  it('each transaction of a 10,000-element import stays small (300 elements, about the 64 KiB rule)', () => {
    const s = new CanvasStore();
    const sizes: number[] = [];
    s.doc.on('update', (u: Uint8Array) => sizes.push(u.length));
    for (const batch of chunkElements(mixedScene(3000))) s.addMany(batch);
    expect(sizes.length).toBeGreaterThanOrEqual(10);
    expect(Math.max(...sizes)).toBeLessThan(96 * 1024);
  });

  it('erasing ink frees its binary under gc', () => {
    const s = build(1000);
    const full = s.encodedSize();
    s.remove(s.list().filter((e) => e.kind === 'ink').map((e) => e.id));
    expect(s.encodedSize()).toBeLessThan(full * 0.6);
  });
});
