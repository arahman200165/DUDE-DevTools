import { describe, expect, it } from 'vitest';
import { CanvasIndex } from '../spatial-index.js';
import { CanvasStore } from '../store.js';
import { RecordingContext, FakeSurface, fakePathFactory } from './__fixtures__/recording-context.js';
import { ink, shape } from '../__fixtures__/scene.js';
import { PathCache, type PaintEnv, type ThemeColors } from './element-painters.js';
import { levelScale, tileBounds } from './tile-cache.js';
import { PLACEHOLDER_SLACK, rasterTile, tileBase, tileDetail } from './tile-renderer.js';

const colors: ThemeColors = { fg: 'fg', muted: 'muted', accent: 'accent', bg: 'bg', surface: 'surface', border: 'border' };
const R = (x0: number, y0: number, x1: number, y1: number) => ({ x0, y0, x1, y1 });

function scene() {
  const store = new CanvasStore();
  store.addMany([
    shape('a', 10, 10, { style: { sw: 0 } }),
    shape('b', 100, 100, { style: { sw: 0 } }),
    shape('far', 5000, 5000, { style: { sw: 0 } }),
    { id: 'text', kind: 'text', transform: [20, 200], w: 200, h: 30 },
    { id: 'tiny', kind: 'text', transform: [20, 300], w: 10, h: 4 },
    ink('s', 1, { transform: [30, 30] }),
  ]);
  const index = new CanvasIndex(store);
  const env: PaintEnv = { colors, lookup: store.lookup, paths: new PathCache(fakePathFactory) };
  return { store, index, env };
}

describe('tile detail', () => {
  it('is a dot under 2 px, a placeholder for small text and cards, else full', () => {
    expect(tileDetail('shape', R(0, 0, 1, 1), 1)).toBe('dot');
    expect(tileDetail('shape', R(0, 0, 3, 1), 1)).toBe('full');
    expect(tileDetail('text', R(0, 0, 30, 5), 1)).toBe('placeholder');
    expect(tileDetail('card', R(0, 0, 30, 5), 1)).toBe('placeholder');
    expect(tileDetail('text', R(0, 0, 40, 5), 1)).toBe('full');
    expect(tileDetail('ink', R(0, 0, 30, 5), 1)).toBe('full');
  });

  it('keeps the placeholder a little past the DOM threshold so the two never leave a gap', () => {
    const justOver = 36 * PLACEHOLDER_SLACK - 0.1;
    expect(tileDetail('text', R(0, 0, justOver, 5), 1)).toBe('placeholder');
    expect(tileDetail('text', R(0, 0, 36 * PLACEHOLDER_SLACK + 0.1, 5), 1)).toBe('full');
  });
});

describe('rasterising a tile', () => {
  it('maps the world to the tile surface', () => {
    expect(tileBase({ L: 0, i: 1, j: 2 })).toEqual([1, 0, 0, 1, -512, -1024]);
    const s = levelScale(4);
    const b = tileBounds(4, 3, 1);
    expect(tileBase({ L: 4, i: 3, j: 1 })).toEqual([s, 0, 0, s, -b.x0 * s, -b.y0 * s]);
  });

  it('clears the surface, draws only what touches the tile and ignores the rest', () => {
    const { index, env } = scene();
    const surface = new FakeSurface(512, 512);
    const r = rasterTile(surface, { L: 0, i: 0, j: 0 }, index, env, { dpr: 1 });
    expect(surface.ctx.of('clearRect')[0]!.args).toEqual([0, 0, 512, 512]);
    expect(r.candidates).toBe(5); // not "far"
    expect(r.drawn).toBe(4); // two shapes, one ink and the tiny text's placeholder; the 200 px text node is the DOM layer's
    expect(surface.ctx.of('fillRect').length).toBeGreaterThanOrEqual(1);
  });

  it('draws in the draw order (z, ID)', () => {
    const { index, env } = scene();
    const surface = new FakeSurface(512, 512);
    rasterTile(surface, { L: 0, i: 0, j: 0 }, index, env, { dpr: 1 });
    const strokes = surface.ctx.of('stroke');
    // a then b (both shapes), in insertion order
    expect(strokes[0]!.matrix[4]).toBeLessThan(strokes[1]!.matrix[4]);
  });

  it('skips the excluded elements (the transient layer draws them)', () => {
    const { index, env } = scene();
    const a = new FakeSurface(512, 512);
    const b = new FakeSurface(512, 512);
    rasterTile(a, { L: 0, i: 0, j: 0 }, index, env, { dpr: 1 });
    const r = rasterTile(b, { L: 0, i: 0, j: 0 }, index, env, { dpr: 1, exclude: new Set(['a', 's']) });
    expect(r.candidates).toBe(5);
    expect(r.drawn).toBe(2);
    expect(b.ctx.of('stroke').length).toBe(a.ctx.of('stroke').length - 1);
    expect(b.ctx.of('fill').length).toBe(a.ctx.of('fill').length - 1);
  });

  it('takes an element that only bleeds into the tile', () => {
    const store = new CanvasStore();
    store.add(shape('edge', 512.5, 10, { style: { sw: 0 } })); // starts 0.5 world units right of the tile
    const index = new CanvasIndex(store);
    const env: PaintEnv = { colors, lookup: store.lookup, paths: new PathCache(fakePathFactory) };
    const surface = new FakeSurface(512, 512);
    expect(rasterTile(surface, { L: 0, i: 0, j: 0 }, index, env, { dpr: 1 }).candidates).toBe(1);
    expect(rasterTile(new FakeSurface(512, 512), { L: 0, i: -1, j: 0 }, index, env, { dpr: 1 }).candidates).toBe(0);
  });

  it('paints a sub-2px element as a dot at a far-out level', () => {
    const { index, env } = scene();
    const surface = new FakeSurface(512, 512);
    // level -16 is 1/16 scale: an 80 px shape is 5 px, a 10 px text node is under the placeholder threshold
    rasterTile(surface, { L: -16, i: 0, j: 0 }, index, env, { dpr: 1 });
    expect(surface.ctx.of('fillRect').length).toBeGreaterThan(0);
  });

  it('leaves the context in a neutral state', () => {
    const { index, env } = scene();
    const surface = new FakeSurface(512, 512);
    rasterTile(surface, { L: 0, i: 0, j: 0 }, index, env, { dpr: 1 });
    const last = surface.ctx.calls.filter((c) => c.op === 'setTransform').pop()!;
    expect(last.args).toEqual([1, 0, 0, 1, 0, 0]);
    expect(surface.ctx.globalAlpha).toBe(1);
  });
});

void RecordingContext;
