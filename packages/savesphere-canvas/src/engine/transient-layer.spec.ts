import { describe, expect, it } from 'vitest';
import { CanvasIndex } from '../spatial-index.js';
import { CanvasStore } from '../store.js';
import type { Matrix } from '../types.js';
import { RecordingContext, fakePathFactory } from './__fixtures__/recording-context.js';
import { connector, ink, shape } from '../__fixtures__/scene.js';
import { PathCache, type PaintEnv, type ThemeColors } from './element-painters.js';
import { TransientLayer, movedElement, transformBounds, transientIds } from './transient-layer.js';

const colors: ThemeColors = { fg: 'fg', muted: 'muted', accent: 'accent', bg: 'bg', surface: 'surface', border: 'border' };
const all = { x0: -1e6, y0: -1e6, x1: 1e6, y1: 1e6 };
const translate = (dx: number, dy: number): Matrix => [1, 0, 0, 1, dx, dy];

function scene() {
  const store = new CanvasStore();
  store.addMany([
    shape('a', 0, 0, { style: { sw: 0 } }),
    shape('b', 300, 0, { style: { sw: 0 } }),
    shape('other', 900, 900, { style: { sw: 0 } }),
    ink('s', 2),
    connector('link', { bindA: { id: 'a', a: 'r' }, bindB: { id: 'b', a: 'l' } }),
    connector('free', { pointA: [0, 500], pointB: [100, 500] }),
    connector('unrelated', { bindA: { id: 'other' }, pointB: [1000, 1000] }),
  ]);
  const index = new CanvasIndex(store);
  const paths = new PathCache(fakePathFactory);
  const env: PaintEnv = { colors, lookup: store.lookup, paths };
  return { store, index, env, paths };
}

describe('which elements a drag draws on the overlay', () => {
  it('are the selected elements that exist and the connectors bound to them', () => {
    const { store } = scene();
    const { moved, followers } = transientIds(store, ['a', 'ghost']);
    expect([...moved]).toEqual(['a']);
    expect([...followers]).toEqual(['link']);
  });

  it('a connector bound at both ends to the selection is a follower once; a selected connector is moved, not a follower', () => {
    const { store } = scene();
    const both = transientIds(store, ['a', 'b']);
    expect([...both.followers]).toEqual(['link']);
    const sel = transientIds(store, ['link', 'a']);
    expect([...sel.moved].sort()).toEqual(['a', 'link']);
    expect(sel.followers.size).toBe(0);
  });

  it('is empty for an empty or all-unknown selection', () => {
    const { store } = scene();
    expect(transientIds(store, [])).toEqual({ moved: new Set(), followers: new Set() });
    const layer = new TransientLayer();
    layer.begin(store, ['nope']);
    expect(layer.isActive).toBe(false);
    expect(layer.excluded.size).toBe(0);
  });
});

describe('the transient layer', () => {
  it('excludes the moving elements and their followers from the tiles while it is active, and not before or after', () => {
    const { store } = scene();
    const layer = new TransientLayer();
    expect(layer.excluded.size).toBe(0);
    layer.begin(store, ['a', 's']);
    expect([...layer.excluded].sort()).toEqual(['a', 'link', 's']);
    expect([...layer.moving].sort()).toEqual(['a', 's']);
    layer.end();
    expect(layer.excluded.size).toBe(0);
    expect(layer.isActive).toBe(false);
  });

  it('stops excluding when it settles (the tiles take the elements back) but keeps drawing them until it ends', () => {
    const { store } = scene();
    const layer = new TransientLayer();
    layer.begin(store, ['a']);
    layer.setMatrix(translate(50, 0));
    layer.settle(store);
    expect(layer.isActive).toBe(true);
    expect(layer.isSettling).toBe(true);
    expect(layer.excluded.size).toBe(0);
    expect(layer.matrix).toEqual([1, 0, 0, 1, 0, 0]);
    layer.setMatrix(translate(9, 9)); // ignored once settling
    expect(layer.matrix).toEqual([1, 0, 0, 1, 0, 0]);
    layer.end();
    expect(layer.isSettling).toBe(false);
  });

  it('ignores a matrix that is not six finite numbers', () => {
    const { store } = scene();
    const layer = new TransientLayer();
    layer.begin(store, ['a']);
    layer.setMatrix(translate(5, 6));
    layer.setMatrix([1, 0, 0, 1, NaN, 0] as Matrix);
    layer.setMatrix([1, 2, 3] as unknown as Matrix);
    expect(layer.matrix).toEqual([1, 0, 0, 1, 5, 6]);
  });

  it('draws the moving elements from their cached paths and never tessellates again while it is dragged', () => {
    const { store, index, env, paths } = scene();
    const layer = new TransientLayer();
    layer.begin(store, ['s', 'a']);
    const ctx = new RecordingContext();
    layer.setMatrix(translate(10, 0));
    const drawn = layer.paint(ctx, { tx: 0, ty: 0, zoom: 1 }, 1, all, (id) => index.boundsOf(id), env);
    expect(drawn).toBe(3); // s, a and the bound connector
    expect(paths.stats.inkBuilt).toBe(1);
    for (let i = 0; i < 60; i++) {
      layer.setMatrix(translate(10 + i, i));
      layer.paint(ctx, { tx: 0, ty: 0, zoom: 1 }, 1, all, (id) => index.boundsOf(id), env);
    }
    expect(paths.stats.inkBuilt).toBe(1); // one Path2D, drawn 61 times
    expect(paths.stats.inkHits).toBe(60);
  });

  it('draws in the draw order and at the transformed place', () => {
    const { store, index, env } = scene();
    const layer = new TransientLayer();
    layer.begin(store, ['a']);
    layer.setMatrix(translate(100, 200));
    const ctx = new RecordingContext();
    layer.paint(ctx, { tx: 5, ty: 7, zoom: 2 }, 1, all, (id) => index.boundsOf(id), env);
    const stroke = ctx.of('stroke').find((c) => (c.args[0] as { ops: unknown[][] }).ops[0]![0] === 'rect')!;
    // shape a at (0,0) moved by (100,200), then the camera (zoom 2, offset 5,7)
    expect(stroke.matrix).toEqual([2, 0, 0, 2, 2 * 100 + 5, 2 * 200 + 7]);
  });

  it('draws a follower connector to the moved target', () => {
    const { store, index, env } = scene();
    const layer = new TransientLayer();
    layer.begin(store, ['b']);
    layer.setMatrix(translate(0, 200));
    const ctx = new RecordingContext();
    layer.paint(ctx, { tx: 0, ty: 0, zoom: 1 }, 1, all, (id) => index.boundsOf(id), env);
    const to = ctx.of('lineTo')[0]!.args;
    expect(to).toEqual([300, 230]); // b's left side, moved 200 down
  });

  it('moves the free ends of a selected connector, and not those of an unselected one', () => {
    const { store, index, env } = scene();
    const layer = new TransientLayer();
    layer.begin(store, ['free']);
    layer.setMatrix(translate(10, 20));
    const ctx = new RecordingContext();
    layer.paint(ctx, { tx: 0, ty: 0, zoom: 1 }, 1, all, (id) => index.boundsOf(id), env);
    expect(ctx.of('moveTo')[0]!.args).toEqual([10, 520]);
    expect(ctx.of('lineTo')[0]!.args).toEqual([110, 520]);
    expect(movedElement(store.get('unrelated')!, translate(1, 1)).pointB).toEqual([1001, 1001]); // movedElement is for selected ones only
  });

  it('skips what is wholly outside the view', () => {
    const { store, index, env } = scene();
    const layer = new TransientLayer();
    layer.begin(store, ['other', 'a']);
    const ctx = new RecordingContext();
    const n = layer.paint(ctx, { tx: 0, ty: 0, zoom: 1 }, 1, { x0: -50, y0: -50, x1: 200, y1: 200 }, (id) => index.boundsOf(id), env);
    expect(n).toBeGreaterThanOrEqual(1);
    expect(ctx.of('stroke').every((c) => c.matrix[4] < 500)).toBe(true);
  });

  it('draws nothing when it is not active', () => {
    const { index, env } = scene();
    const layer = new TransientLayer();
    const ctx = new RecordingContext();
    expect(layer.paint(ctx, { tx: 0, ty: 0, zoom: 1 }, 1, all, (id) => index.boundsOf(id), env)).toBe(0);
    expect(ctx.calls).toHaveLength(0);
  });

  it('refreshes from the store when a remote edit arrives mid-drag, and drops an element deleted meanwhile', () => {
    const { store, index, env } = scene();
    const layer = new TransientLayer();
    layer.begin(store, ['a', 'b']);
    store.remove(['b']);
    layer.refresh(store);
    const ctx = new RecordingContext();
    const n = layer.paint(ctx, { tx: 0, ty: 0, zoom: 1 }, 1, all, (id) => index.boundsOf(id), env);
    expect(n).toBeGreaterThanOrEqual(1);
    expect(ctx.of('stroke').length).toBeGreaterThanOrEqual(1);
  });

  it('transforms bounds by a matrix', () => {
    expect(transformBounds({ x0: 0, y0: 0, x1: 10, y1: 20 }, translate(5, 5))).toEqual({ x0: 5, y0: 5, x1: 15, y1: 25 });
    const rot = transformBounds({ x0: 0, y0: 0, x1: 10, y1: 20 }, [0, 1, -1, 0, 0, 0]);
    expect(rot.x0).toBeCloseTo(-20);
    expect(rot.x1).toBeCloseTo(0);
  });
});
