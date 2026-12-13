// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { CanvasStore } from '../store.js';
import type { ElementInit, Matrix } from '../types.js';
import { FakePath, FakeSurface, RecordingContext, fakePathFactory } from './__fixtures__/recording-context.js';
import { ink, shape } from '../__fixtures__/scene.js';
import { CanvasView, pointerDetail, type CanvasViewOptions, type CanvasViewPorts } from './canvas-view.js';
import type { PointerSample } from './gestures.js';
import type { ThemeColors } from './element-painters.js';

const colors = (fg = 'red'): ThemeColors => ({ fg, muted: 'gray', accent: 'blue', bg: 'black', surface: 'green', border: 'orange' });

let contexts: Map<HTMLCanvasElement, RecordingContext>;
beforeEach(() => {
  contexts = new Map();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    let c = contexts.get(this);
    if (!c) contexts.set(this, (c = new RecordingContext()));
    return c as unknown as CanvasRenderingContext2D;
  } as never);
});
afterEach(() => vi.restoreAllMocks());

interface Rig {
  view: CanvasView;
  store: CanvasStore;
  host: HTMLElement;
  surfaces: FakeSurface[];
  frames: ((t: number) => void)[];
  setClock(ms: number): void;
  flush(n?: number): void;
  tileCtx(): RecordingContext;
  overlayCtx(): RecordingContext;
}

function rig(inits: ElementInit[], opt: Partial<CanvasViewOptions> = {}, ports: Partial<CanvasViewPorts> = {}, size = { w: 800, h: 600 }): Rig {
  const store = new CanvasStore();
  if (inits.length > 0) store.addMany(inits);
  const surfaces: FakeSurface[] = [];
  const frames: ((t: number) => void)[] = [];
  let clock = 0;
  const view = new CanvasView({
    store,
    colors: () => colors(),
    surfaces: (w, h) => {
      const s = new FakeSurface(w, h);
      surfaces.push(s);
      return s;
    },
    paths: fakePathFactory,
    ports: {
      requestFrame: (cb) => frames.push(cb),
      cancelFrame: () => undefined,
      now: () => clock,
      devicePixelRatio: () => 1,
      prefersReducedMotion: () => false,
      observeResize: () => () => undefined,
      ...ports,
    },
    ...opt,
  });
  const host = document.createElement('div');
  document.body.appendChild(host);
  view.mount(host);
  view.resize(size.w, size.h, 1);
  let t = 0;
  const canvases = (): HTMLCanvasElement[] => Array.from(host.querySelectorAll('canvas'));
  return {
    view,
    store,
    host,
    surfaces,
    frames,
    setClock: (ms) => (clock = ms),
    flush: (n = 1) => {
      for (let i = 0; i < n && frames.length > 0; i++) {
        const cbs = frames.splice(0);
        for (const cb of cbs) cb((t += 16));
      }
    },
    tileCtx: () => contexts.get(canvases()[0]!)!,
    overlayCtx: () => contexts.get(canvases()[1]!)!,
  };
}

const grid = (n: number, cols = 20): ElementInit[] =>
  Array.from({ length: n }, (_, i) => ({ id: `t${String(i).padStart(3, '0')}`, kind: 'text' as const, transform: [1, 0, 0, 1, (i % cols) * 40, Math.floor(i / cols) * 40] as Matrix, w: 36, h: 30, text: `n${i}` }));

/** 60 ink strokes packed into the top-left tile. */
const inkScene = (n = 60): ElementInit[] => Array.from({ length: n }, (_, i) => ink(`s${String(i).padStart(2, '0')}`, (i % 3) + 1, { transform: [1, 0, 0, 1, (i % 10) * 20, Math.floor(i / 10) * 20] as Matrix }));

const touch = (type: PointerSample['type'], id: number, x: number, y: number, time = 0): PointerSample => ({ type, id, kind: 'touch', x, y, button: 0, buttons: 1, time });

describe('mounting', () => {
  it('builds the tile canvas, the DOM layer and the overlay canvas, bottom to top, and removes them on destroy', () => {
    const r = rig([]);
    const root = r.host.firstElementChild as HTMLElement;
    expect(root.hasAttribute('data-canvas-view')).toBe(true);
    expect(Array.from(root.children).map((c) => c.tagName + (c.getAttribute('data-canvas-dom-layer') !== null ? ':dom' : ''))).toEqual(['CANVAS', 'DIV:dom', 'CANVAS']);
    expect(root.style.touchAction).toBe('none');
    expect(root.style.background).toBe('black');
    r.view.destroy();
    expect(r.host.children).toHaveLength(0);
    expect(r.view.renderFrame()).toBe(false);
  });

  it('sizes the canvases to the view times the pixel ratio', () => {
    const r = rig([], {}, { devicePixelRatio: () => 2 }, { w: 400, h: 300 });
    r.view.resize(400, 300, 2);
    const [tile, overlay] = Array.from(r.host.querySelectorAll('canvas'));
    expect([tile!.width, tile!.height, overlay!.width, overlay!.height]).toEqual([800, 600, 800, 600]);
    expect(tile!.style.width).toBe('400px');
  });

  it('refuses to mount twice', () => {
    const r = rig([]);
    expect(() => r.view.mount(document.createElement('div'))).toThrow(/already mounted/);
  });
});

describe('tiles', () => {
  it('rasterises the visible tiles once and draws nothing again until something changes', () => {
    const r = rig(inkScene());
    expect(r.view.renderFrame()).toBe(true);
    expect(r.view.stats.tilesRastered).toBe(4); // 800 x 600 at 100 % is a 2 x 2 block of 512 px tiles
    expect(r.view.tileCount).toBe(4);
    expect(r.view.hasPendingTiles).toBe(false);
    expect(r.view.renderFrame()).toBe(false);
  });

  it('a pan makes only the tiles that came into view', () => {
    const r = rig(inkScene());
    r.view.renderFrame();
    r.view.panBy(-300, 0); // the view now starts at world x = 300: tile column 2 (x from 1024) is still out; column 0 and 1 are what 300..1100 needs
    r.view.renderFrame();
    expect(r.view.stats.tilesRastered).toBe(2); // column 2
    expect(r.view.tileCount).toBe(6);
    expect(r.view.stats.tilesDrawn).toBe(6);
  });

  it('keeps raster to 8 ms a frame but always makes at least one tile, nearest the centre first, then converges', () => {
    let clock = 0;
    const r = rig(inkScene(), { tileBudgetMs: 8 }, { now: () => (clock += 5) });
    r.view.renderFrame();
    expect(r.view.stats.tilesRastered).toBeLessThan(4);
    expect(r.view.stats.tilesRastered).toBeGreaterThanOrEqual(1);
    expect(r.view.hasPendingTiles).toBe(true);
    let frames = 1;
    while (r.view.hasPendingTiles && frames < 10) {
      r.view.renderFrame();
      frames++;
    }
    expect(r.view.hasPendingTiles).toBe(false);
    expect(r.view.tileCount).toBe(4);
  });

  it('shows the previous frame scaled as a backdrop while tiles are missing after a zoom', () => {
    const r = rig(inkScene(), { tileBudgetMs: 0 });
    while (r.view.renderFrame() && r.view.hasPendingTiles);
    const prevSurface = r.surfaces.find((x) => x.width === 800)!; // the backdrop is the only surface the size of the view
    r.view.zoomAbout(400, 300, 1.5);
    r.tileCtx().reset();
    r.view.renderFrame();
    expect(r.view.stats.tilesMissing).toBeGreaterThan(0);
    const backdrop = r.tileCtx().of('drawImage').find((c) => (c.args[0] as { surface?: number }).surface === prevSurface.id);
    expect(backdrop).toBeDefined();
    // scaled by the zoom change (1.5) about the point
    expect(backdrop!.args[3]).toBeCloseTo(800 * 1.5);
    expect(backdrop!.args[4]).toBeCloseTo(600 * 1.5);
  });

  it('never holds more than the cap', () => {
    const r = rig(inkScene(), { maxTiles: 5 });
    for (let i = 0; i < 12; i++) {
      r.view.panBy(-400, -300);
      r.view.renderFrame();
      expect(r.view.tileCount).toBeLessThanOrEqual(5);
    }
  });

  it('reuses evicted surfaces instead of allocating', () => {
    const r = rig(inkScene(), { maxTiles: 4 });
    for (let i = 0; i < 20; i++) {
      r.view.panBy(-700, 0);
      r.view.renderFrame();
    }
    // the cap is 4 tiles, so at most 4 tile surfaces plus the backdrop plus the few more a frame holds at once exist
    expect(r.surfaces.length).toBeLessThanOrEqual(4 + 8 + 1);
  });
});

describe('store changes', () => {
  it('invalidate the tiles an element touched, old bounds and new, and nothing else', () => {
    const r = rig([...inkScene(10), shape('far', 1100, 800, { style: { sw: 0 } })]);
    r.view.setCamera({ tx: 0, ty: 0, zoom: 0.5 });
    r.view.renderFrame();
    const before = r.view.tileCount;
    expect(before).toBeGreaterThan(1);
    r.store.move(['s00'], 5, 5); // inside the same top-left tile
    r.view.renderFrame();
    expect(r.view.stats.tilesRastered).toBe(1);
    expect(r.view.tileCount).toBe(before);
    r.store.move(['s00'], 1200, 0); // old tile and a new one
    r.view.renderFrame();
    expect(r.view.stats.tilesRastered).toBeGreaterThanOrEqual(2);
  });

  it('follow a remote change the same way', () => {
    const r = rig(inkScene(5));
    r.view.renderFrame();
    const remote = new CanvasStore();
    Y.applyUpdate(remote.doc, Y.encodeStateAsUpdate(r.store.doc));
    const seen: boolean[] = [];
    r.store.onChange((c) => seen.push(c.local));
    remote.move(['s00'], 900, 0);
    // the other replica's edit arrives as an update, not a local change
    Y.applyUpdate(r.store.doc, Y.encodeStateAsUpdate(remote.doc, Y.encodeStateVector(r.store.doc)));
    expect(seen).toEqual([false]);
    r.view.renderFrame();
    expect(r.view.stats.tilesRastered).toBeGreaterThanOrEqual(1);
  });

  it('re-render the tiles of a connector when its target moves', () => {
    const r = rig([shape('a', 0, 0, { style: { sw: 0 } }), shape('b', 1100, 0, { style: { sw: 0 } }), { id: 'c', kind: 'connector', bindA: { id: 'a', a: 'r' }, bindB: { id: 'b', a: 'l' }, pointA: [0, 0], pointB: [0, 0] }]);
    r.view.setCamera({ tx: 0, ty: 0, zoom: 0.5 }); // 2 x 2 tiles of 1024 world units
    r.view.renderFrame();
    expect(r.view.tileCount).toBe(4);
    r.store.move(['b'], 0, 1100);
    r.view.renderFrame();
    // b's old and new tiles are two; the connector was not in the change set but its end moved, so it reaches the other two (the tile of a) as well
    expect(r.view.stats.tilesRastered).toBe(4);
  });

  it('track deletions and additions in the index and the DOM ids', () => {
    const r = rig(grid(5));
    r.view.renderFrame();
    expect(r.view.domNodeCount).toBe(5);
    r.store.remove(['t000']);
    r.store.add({ id: 'new', kind: 'text', transform: [1, 0, 0, 1, 500, 500], w: 100, h: 30, text: 'x' });
    r.view.renderFrame();
    expect(r.view.domNodeCount).toBe(5);
    expect(r.view.domNode('t000')).toBeUndefined();
    expect(r.view.domNode('new')).toBeDefined();
  });

  it('stop being observed after destroy', () => {
    const r = rig(inkScene(3));
    r.view.renderFrame();
    r.view.destroy();
    expect(() => r.store.move(['s00'], 1, 1)).not.toThrow();
    expect(r.frames.length).toBeLessThanOrEqual(1);
  });
});

describe('the DOM layer through the view', () => {
  it('shows at most about 260 text nodes of 300 in view, and a placeholder tile for the rest', () => {
    const r = rig(grid(300));
    r.view.renderFrame();
    expect(r.view.domNodeCount).toBe(260);
    expect(r.view.stats.domNodes).toBe(260);
  });

  it('does not mount a node for text narrower than 36 px on screen', () => {
    const r = rig(grid(30));
    r.view.setCamera({ tx: 0, ty: 0, zoom: 0.5 }); // 36 world units is 18 px
    r.view.renderFrame();
    expect(r.view.domNodeCount).toBe(0);
    expect(r.view.stats.elementsDrawn).toBeGreaterThan(0); // painted as placeholders in the tile
  });

  it('moves with one transform, and the nodes are not touched by a pan', () => {
    const r = rig(grid(5));
    r.view.renderFrame();
    const node = r.view.domNode('t000')!;
    const before = node.getAttribute('style');
    r.view.panBy(-10, -10);
    r.view.renderFrame();
    expect(node.getAttribute('style')).toBe(before);
    const layer = r.host.querySelector('[data-canvas-dom-layer]') as HTMLElement;
    expect(layer.style.transform).toBe('translate(-10px,-10px) scale(1)');
  });

  it('updates a node when its element changes', () => {
    const r = rig(grid(2));
    r.view.renderFrame();
    expect(r.view.domNode('t000')!.textContent).toBe('n0');
    r.store.setText('t000', 'changed');
    r.view.renderFrame();
    expect(r.view.domNode('t000')!.textContent).toBe('changed');
  });
});

describe('the transient drag layer', () => {
  const ids50 = Array.from({ length: 50 }, (_, i) => `s${String(i).padStart(2, '0')}`);

  it('takes the selection out of the tiles (once), draws it on the overlay and re-rasterises nothing while it moves', () => {
    const r = rig(inkScene());
    r.view.renderFrame();
    expect(r.view.stats.elementsDrawn).toBe(60);

    r.view.beginTransient(ids50);
    expect(r.view.excludedFromTiles.size).toBe(50);
    r.view.renderFrame();
    expect(r.view.stats.tilesRastered).toBe(1);
    expect(r.view.stats.elementsDrawn).toBe(10); // the ten that are not dragged, and not the fifty
    expect(r.view.stats.transientDrawn).toBe(50);

    const paths = FakePath.created;
    for (let k = 1; k <= 30; k++) {
      r.view.setTransientTransform([1, 0, 0, 1, k * 4, k * 2]);
      expect(r.view.renderFrame()).toBe(true);
      expect(r.view.stats.tilesRastered).toBe(0);
      expect(r.view.stats.elementsDrawn).toBe(0);
      expect(r.view.stats.transientDrawn).toBe(50);
    }
    expect(FakePath.created).toBe(paths); // every stroke was drawn from its cached Path2D: nothing was tessellated again
  });

  it('draws the moving elements on the overlay under the matrix', () => {
    const r = rig(inkScene());
    r.view.renderFrame();
    r.view.beginTransient(['s00']);
    r.view.setTransientTransform([1, 0, 0, 1, 70, 80]);
    r.view.renderFrame();
    const fills = r.overlayCtx().of('fill');
    expect(fills).toHaveLength(1);
    expect(fills[0]!.matrix).toEqual([1, 0, 0, 1, 70, 80]);
  });

  it('commit, then endTransient: the tiles are invalidated once and the elements stay drawn until they are back in them', () => {
    let clock = 0;
    const r = rig(inkScene(), { tileBudgetMs: 0 }, { now: () => (clock += 20) });
    while (r.view.renderFrame() && r.view.hasPendingTiles);
    r.view.beginTransient(ids50);
    while (r.view.renderFrame() && r.view.hasPendingTiles);
    r.view.setTransientTransform([1, 0, 0, 1, 100, 0]);
    r.view.renderFrame();

    r.store.move(ids50, 100, 0); // the caller's commit
    r.view.endTransient();
    expect(r.view.transientActive).toBe(true); // settling
    expect(r.view.excludedFromTiles.size).toBe(0);
    r.view.renderFrame();
    expect(r.view.stats.transientDrawn).toBe(50); // still on the overlay, at their committed place, while the tiles catch up
    expect(r.overlayCtx().of('fill')[0]!.matrix).toEqual([1, 0, 0, 1, 100, 0].map((v, i) => (i < 4 ? v : r.overlayCtx().of('fill')[0]!.matrix[i]!)));
    let guard = 0;
    while (r.view.transientActive && guard++ < 20) r.view.renderFrame();
    expect(r.view.transientActive).toBe(false);
    expect(r.view.hasPendingTiles).toBe(false);
    r.overlayCtx().reset();
    r.view.invalidateOverlay();
    r.view.renderFrame();
    expect(r.overlayCtx().of('fill')).toHaveLength(0);
  });

  it('a connector bound to a dragged element is excluded too and follows it', () => {
    const r = rig([shape('a', 0, 0, { style: { sw: 0 } }), shape('b', 300, 0, { style: { sw: 0 } }), { id: 'c', kind: 'connector', bindA: { id: 'a', a: 'r' }, bindB: { id: 'b', a: 'l' }, pointA: [0, 0], pointB: [0, 0] }]);
    r.view.renderFrame();
    r.view.beginTransient(['b']);
    expect([...r.view.excludedFromTiles].sort()).toEqual(['b', 'c']);
    r.view.setTransientTransform([1, 0, 0, 1, 0, 100]);
    r.view.renderFrame();
    expect(r.overlayCtx().of('lineTo')[0]!.args).toEqual([300, 130]);
  });

  it('moves the DOM nodes of dragged text with the matrix', () => {
    const r = rig(grid(4));
    r.view.renderFrame();
    r.view.beginTransient(['t001']);
    r.view.setTransientTransform([1, 0, 0, 1, 11, 22]);
    r.view.renderFrame();
    expect(r.view.domNode('t001')!.style.transform).toBe('matrix(1,0,0,1,51,22)');
    expect(r.view.domNode('t000')!.style.transform).toBe('matrix(1,0,0,1,0,0)');
  });

  it('an unknown selection or a call out of order does nothing', () => {
    const r = rig(inkScene(3));
    r.view.renderFrame();
    r.view.setTransientTransform([1, 0, 0, 1, 5, 5]);
    r.view.endTransient();
    r.view.beginTransient(['nope']);
    expect(r.view.transientActive).toBe(false);
    expect(r.view.excludedFromTiles.size).toBe(0);
  });

  it('a second beginTransient ends the first', () => {
    const r = rig(inkScene(5));
    r.view.renderFrame();
    r.view.beginTransient(['s00']);
    r.view.beginTransient(['s01']);
    expect([...r.view.excludedFromTiles]).toEqual(['s01']);
  });
});

describe('colours', () => {
  it('are read again on refreshColors and the tiles redrawn in them', () => {
    let fg = 'red';
    const r = rig(inkScene(3), { colors: () => colors(fg) });
    r.view.renderFrame();
    const first = r.surfaces.flatMap((s) => s.ctx.of('fill')).map((c) => c.fillStyle);
    expect(new Set(first)).toEqual(new Set(['red']));
    fg = 'purple';
    r.view.refreshColors();
    r.view.renderFrame();
    expect(r.view.stats.tilesRastered).toBe(4);
    expect(r.surfaces.flatMap((s) => s.ctx.of('fill')).map((c) => c.fillStyle)).toContain('purple');
    expect((r.host.firstElementChild as HTMLElement).style.background).toBe('black');
  });
});

describe('the camera', () => {
  it('pans, zooms about a point and notifies listeners', () => {
    const r = rig([]);
    const seen: number[] = [];
    const off = r.view.onCameraChange((c) => seen.push(c.zoom));
    r.view.zoomAbout(200, 100, 2);
    expect(r.view.camera.zoom).toBe(2);
    expect(r.view.screenToWorld(200, 100)).toEqual([200, 100]); // the world point under the pointer did not move
    r.view.panBy(10, 0);
    r.view.zoomTo(50);
    expect(r.view.camera.zoom).toBe(8);
    off();
    r.view.zoomTo(1);
    expect(seen).toEqual([2, 2, 8]);
  });

  it('fits the content', () => {
    const r = rig([shape('a', 1000, 1000, { w: 400, h: 300, style: { sw: 0 } }), shape('b', 3000, 2000, { w: 400, h: 300, style: { sw: 0 } })]);
    r.view.fit();
    const b = r.view.visibleBounds();
    expect(b.x0).toBeLessThan(1000);
    expect(b.x1).toBeGreaterThan(3400);
    expect(b.y0).toBeLessThan(1000);
    expect(b.y1).toBeGreaterThan(2300);
    expect(r.view.camera.zoom).toBeLessThan(1);
  });

  it('fitBounds centres and zooms on one element (a search jump, Milestone 994), never past maxZoom', () => {
    const r = rig([shape('a', 0, 0, { w: 100, h: 100, style: { sw: 0 } }), shape('far', 5000, 4000, { w: 40, h: 20, style: { sw: 0 } })]);
    const b = r.view.index.boundsOf('far')!;
    r.view.fitBounds(b, { padding: 96, maxZoom: 1.5 });
    const vis = r.view.visibleBounds();
    expect(vis.x0).toBeLessThan(b.x0);
    expect(vis.x1).toBeGreaterThan(b.x1);
    expect(vis.y0).toBeLessThan(b.y0);
    expect(vis.y1).toBeGreaterThan(b.y1);
    expect((vis.x0 + vis.x1) / 2).toBeCloseTo((b.x0 + b.x1) / 2, 3);
    expect(r.view.camera.zoom).toBeLessThanOrEqual(1.5);
    r.view.fitBounds(r.view.contentBounds()!, { maxZoom: 1.5 });
    expect(r.view.camera.zoom).toBeLessThan(1);
  });

  it('shows the origin of an empty canvas at the centre', () => {
    const r = rig([]);
    r.view.fit();
    expect(r.view.camera).toEqual({ tx: 400, ty: 300, zoom: 1 });
    expect(r.view.contentBounds()).toBeUndefined();
  });

  it('rejects a camera that is not finite', () => {
    const r = rig([]);
    r.view.setCamera({ tx: NaN, ty: Infinity, zoom: NaN });
    expect(r.view.camera).toEqual({ tx: 0, ty: 0, zoom: 1 });
  });
});

describe('input', () => {
  it('a wheel pans and a ctrl-wheel zooms about the pointer', () => {
    const r = rig([]);
    r.view.wheel({ deltaX: 0, deltaY: 40, deltaMode: 0, ctrlKey: false }, 100, 100);
    expect(r.view.camera.ty).toBe(-40);
    const before = r.view.screenToWorld(300, 200);
    r.view.wheel({ deltaX: 0, deltaY: -10, deltaMode: 0, ctrlKey: true }, 300, 200);
    expect(r.view.camera.zoom).toBeGreaterThan(1);
    const after = r.view.screenToWorld(300, 200);
    expect(after[0]).toBeCloseTo(before[0]);
    expect(after[1]).toBeCloseTo(before[1]);
  });

  it('a wheel event on the view is handled and its default prevented', () => {
    const r = rig([]);
    const root = r.host.firstElementChild as HTMLElement;
    const ev = new WheelEvent('wheel', { deltaY: 25, deltaX: 5, cancelable: true, bubbles: true });
    root.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(r.view.camera).toEqual({ tx: -5, ty: -25, zoom: 1 });
  });

  it('two fingers pinch; a pen never pans; one finger does not pan unless allowed', () => {
    const r = rig([]);
    r.view.pointer(touch('down', 1, 300, 300));
    expect(r.view.pointer(touch('move', 1, 350, 350))).toBe(false);
    expect(r.view.camera.tx).toBe(0);
    r.view.pointer(touch('down', 2, 400, 300));
    r.view.pointer(touch('move', 2, 600, 300));
    expect(r.view.camera.zoom).toBeGreaterThan(1);
    const zoomed = r.view.camera;
    r.view.pointer({ type: 'move', id: 7, kind: 'pen', x: 0, y: 0, button: 0, buttons: 0, time: 0 });
    r.view.pointer({ type: 'down', id: 7, kind: 'pen', x: 0, y: 0, button: 1, buttons: 1, time: 0 });
    expect(r.view.camera).toEqual(zoomed);
    const one = rig([], { oneFingerPan: true });
    one.view.pointer(touch('down', 1, 10, 10));
    one.view.pointer(touch('move', 1, 40, 25));
    expect(one.view.camera).toEqual({ tx: 30, ty: 15, zoom: 1 });
  });

  it('space plus drag pans', () => {
    const r = rig([]);
    r.view.setSpaceHeld(true);
    const mouse = (type: PointerSample['type'], x: number, y: number): PointerSample => ({ type, id: 1, kind: 'mouse', x, y, button: 0, buttons: 1, time: 0 });
    expect(r.view.pointer(mouse('down', 0, 0))).toBe(true);
    r.view.pointer(mouse('move', 12, 8));
    expect(r.view.camera).toEqual({ tx: 12, ty: 8, zoom: 1 });
  });

  it('can leave input to the host', () => {
    const r = rig([], { input: false });
    const ev = new WheelEvent('wheel', { deltaY: 25, cancelable: true });
    (r.host.firstElementChild as HTMLElement).dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
  });
});

describe('fling', () => {
  const quickDrag = (r: Rig) => {
    const m = (type: PointerSample['type'], x: number, time: number): PointerSample => ({ type, id: 1, kind: 'mouse', x, y: 0, button: 1, buttons: type === 'up' ? 0 : 4, time });
    r.view.pointer(m('down', 0, 0));
    for (let i = 1; i <= 5; i++) r.view.pointer(m('move', i * 30, i * 16));
    r.view.pointer(m('up', 150, 81));
  };

  it('keeps moving after a quick drag, with the same distance whatever the frame rate, and stops', () => {
    const r = rig([]);
    quickDrag(r);
    expect(r.view.flinging).toBe(true);
    const start = r.view.camera.tx;
    let frames = 0;
    while (r.view.flinging && frames < 2000) {
      r.view.step(16);
      frames++;
    }
    expect(r.view.camera.tx).toBeGreaterThan(start + 100);
    expect(frames).toBeLessThan(400);
  });

  it('does not fling when the user prefers reduced motion', () => {
    const r = rig([], {}, { prefersReducedMotion: () => true });
    quickDrag(r);
    expect(r.view.flinging).toBe(false);
  });

  it('is stopped by a touch, a wheel or a fit', () => {
    const r = rig([]);
    quickDrag(r);
    r.view.pointer(touch('down', 1, 0, 0));
    expect(r.view.flinging).toBe(false);
    quickDrag(r);
    r.view.wheel({ deltaX: 0, deltaY: 1, deltaMode: 0, ctrlKey: false }, 0, 0);
    expect(r.view.flinging).toBe(false);
    quickDrag(r);
    r.view.fit();
    expect(r.view.flinging).toBe(false);
  });
});

describe('the frame loop', () => {
  it('asks for one frame at a time, renders on it, and keeps asking only while tiles are pending or a fling runs', () => {
    let clock = 0;
    const r = rig(inkScene(), { tileBudgetMs: 0 }, { now: () => (clock += 20) });
    r.view.panBy(-1, 0);
    r.view.panBy(-1, 0);
    expect(r.frames).toHaveLength(1);
    r.flush();
    expect(r.view.hasPendingTiles).toBe(true);
    expect(r.frames).toHaveLength(1); // asked again for the rest
    let guard = 0;
    while (r.frames.length > 0 && guard++ < 20) r.flush();
    expect(r.view.hasPendingTiles).toBe(false);
    expect(r.frames).toHaveLength(0);
  });
});


describe('pointerDetail (Milestone 992)', () => {
  const ev = (over: Record<string, unknown>): PointerEvent => ({ isPrimary: true, pressure: 0.4, tiltX: 10, tiltY: -5, twist: 3, clientX: 110, clientY: 70, timeStamp: 100, ...over }) as unknown as PointerEvent;
  const root = { getBoundingClientRect: () => ({ left: 10, top: 20 }) } as unknown as HTMLElement;

  it('reports the event itself when the browser coalesced nothing, in view-local pixels', () => {
    const d = pointerDetail(ev({}), root);
    expect(d.pressure).toBe(0.4);
    expect(d.isPrimary).toBe(true);
    expect(d.coalesced()).toEqual([{ x: 100, y: 50, pressure: 0.4, tiltX: 10, tiltY: -5, twist: 3, time: 100 }]);
    expect(d.predicted()).toEqual([]);
  });

  it('reports every coalesced event and the predicted tail', () => {
    const a = ev({ clientX: 60, clientY: 40, timeStamp: 90, pressure: 0.2 });
    const b = ev({ clientX: 80, clientY: 50, timeStamp: 95, pressure: 0.3 });
    const p = ev({ clientX: 130, clientY: 90, timeStamp: 110 });
    const d = pointerDetail(ev({ getCoalescedEvents: () => [a, b], getPredictedEvents: () => [p] }), root);
    expect(d.coalesced().map((f) => [f.x, f.y, f.time])).toEqual([[50, 20, 90], [70, 30, 95]]);
    expect(d.predicted().map((f) => [f.x, f.y])).toEqual([[120, 70]]);
  });

  it('defaults tilt and twist for a device that reports none', () => {
    const d = pointerDetail(ev({ tiltX: undefined, tiltY: undefined, twist: undefined }), root);
    expect([d.tiltX, d.tiltY, d.twist]).toEqual([0, 0, 0]);
  });
});
