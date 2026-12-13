// The canvas benchmark page (32-SS4, Milestone 995): the REAL `CanvasView` (packages/savesphere-canvas/src/engine) on a real `CanvasStore`, loaded with the Milestone 966 spike's mixed scene and driven by the
// scenarios of `engine/bench-scenarios.ts` through `requestAnimationFrame`. Bundled by `scripts/canvas-bench.mjs --run` and driven by Playwright. Nothing here is shipped.
import * as Y from 'yjs';
import { CanvasStore, chunkElements } from '../../packages/savesphere-canvas/src/store.ts';
import { mixedScene } from '../../packages/savesphere-canvas/src/__fixtures__/scene.ts';
import { CanvasView } from '../../packages/savesphere-canvas/src/engine/canvas-view.ts';
import { BENCH_BUDGET, createBenchScenarios, dragOffset, runBenchScenario, type BenchScenario, type BenchView } from '../../packages/savesphere-canvas/src/engine/bench-scenarios.ts';

const W = 1600;
const H = 900;
declare global {
  interface Window {
    __bench: unknown;
  }
}

const colors = () => ({ fg: '#e8e8ea', muted: '#9aa0a6', accent: '#6aa9ff', bg: '#0d0e11', surface: '#1b1d22', border: '#2f333a' });

let loafs: { dur: number; block: number }[] = [];
try {
  new PerformanceObserver((l) => {
    for (const e of l.getEntries() as unknown as { duration: number; blockingDuration?: number }[]) loafs.push({ dur: e.duration, block: e.blockingDuration ?? 0 });
  }).observe({ type: 'long-animation-frame', buffered: false });
} catch {
  /* not supported */
}

let store: CanvasStore | null = null;
let view: CanvasView | null = null;
let total = 0;

function load(count: number): { loadMs: number; addMs: number; viewMs: number } {
  view?.destroy();
  const stage = document.getElementById('stage')!;
  stage.replaceChildren();
  Object.assign(stage.style, { width: `${W}px`, height: `${H}px`, position: 'relative' });
  total = count;
  const t0 = performance.now();
  store = new CanvasStore();
  for (const batch of chunkElements(mixedScene(count))) store.addMany(batch);
  const t1 = performance.now();
  view = new CanvasView({ store, colors });
  view.mount(stage);
  view.resize(W, H, 1);
  const t2 = performance.now();
  return { loadMs: t2 - t0, addMs: t1 - t0, viewMs: t2 - t1 };
}

// Counts the tiles the transient layer's settle rasters after a drop (the drag scenario's `end` commits, then `endTransient()`).
let dropRaster = { frames: 0, tiles: 0, ms: 0 };
let maxTransientDrawn = 0;
function wrap(v: CanvasView): BenchView {
  const proxy = v as unknown as BenchView;
  const origStep = v.step.bind(v);
  v.step = (dt: number): boolean => {
    const r = origStep(dt);
    if (v.stats.transientDrawn > maxTransientDrawn) maxTransientDrawn = v.stats.transientDrawn;
    return r;
  };
  const orig = v.endTransient.bind(v);
  v.endTransient = (): void => {
    orig();
    let n = 0;
    let tiles = 0;
    let ms = 0;
    for (; n < 240; n++) {
      v.step(0);
      tiles += v.stats.tilesRastered;
      ms += v.stats.rasterMs;
      if (v.stats.tilesMissing === 0 && n > 0) break;
    }
    dropRaster = { frames: n + 1, tiles, ms: Math.round(ms) };
  };
  return proxy;
}

/** The control for `drag-50-selected`: the same selection moved the way the spike did it, by writing the store every frame, which invalidates and re-rasters the tiles under it. NOT the shipped path. */
function dragWithoutTransientLayer(): BenchScenario {
  let ids: string[] = [];
  let last = { dx: 0, dy: 0 };
  return {
    name: 'drag-50-store-move-control',
    seconds: 6,
    setup(v) {
      v.setCamera({ tx: -3400, ty: -2200, zoom: 1 });
      v.step(16);
      ids = v.index.query(v.visibleBounds()).slice(0, 50).map((e) => e.id);
      last = { dx: 0, dy: 0 };
    },
    step(t, _dt, v) {
      const o = dragOffset(t);
      v.store.move(ids, o.dx - last.dx, o.dy - last.dy, { withChildren: false } as never);
      last = o;
    },
  };
}

const pct = (a: number[], p: number): number => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]! : 0;
};

const driver = {
  nextFrame: () => new Promise<number>((r) => requestAnimationFrame(r)),
  now: () => performance.now(),
};

function micro(v: CanvasView) {
  v.setCamera({ tx: -3000, ty: -2000, zoom: 1 });
  v.step(16);
  const N = 2000;
  const t0 = performance.now();
  let hits = 0;
  for (let i = 0; i < N; i++) {
    const hit = v.index.hitTest(2000 + ((i * 37) % 3000), 1500 + ((i * 53) % 2000));
    if (hit !== undefined && hit !== null) hits++;
  }
  const hitMs = (performance.now() - t0) / N;
  const t1 = performance.now();
  for (let i = 0; i < 500; i++) v.index.query({ x0: 1000 + i, y0: 1000 + i, x1: 2800 + i, y1: 1900 + i });
  return { hitTestMsAvg: +hitMs.toFixed(4), hitRate: hits / N, rbushQueryMsAvg: +((performance.now() - t1) / 500).toFixed(4) };
}

window.__bench = {
  budget: BENCH_BUDGET,
  scenarios: [...createBenchScenarios().map((s) => s.name), 'drag-50-store-move-control'],
  init(count: number) {
    const r = load(count);
    return { dpr: devicePixelRatio, ua: navigator.userAgent, elements: store!.size, requested: count, loadMs: +r.loadMs.toFixed(1), addMs: +r.addMs.toFixed(1), viewMs: +r.viewMs.toFixed(1), stateBytes: store!.encodedSize(), indexSize: view!.index.size };
  },
  micro: () => micro(view!),
  async coldFit() {
    const v = view!;
    v.invalidateAll();
    v.fit();
    const t0 = performance.now();
    let n = 0;
    do {
      await driver.nextFrame();
      v.step(0);
      n++;
    } while (v.stats.tilesMissing > 0 && n < 600);
    return { frames: n, ms: +(performance.now() - t0).toFixed(0), zoom: +v.camera.zoom.toFixed(3) };
  },
  async run(name: string) {
    const v = view!;
    const scenario = name === 'drag-50-store-move-control' ? dragWithoutTransientLayer() : createBenchScenarios().find((s) => s.name === name)!;
    loafs = [];
    dropRaster = { frames: 0, tiles: 0, ms: 0 };
    maxTransientDrawn = 0;
    const heap0 = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0;
    const summary = await runBenchScenario(scenario, wrap(v), driver);
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    return {
      ...summary,
      elements: total,
      loafCount: loafs.length,
      loafBlockingMs: Math.round(loafs.reduce((a, b) => a + b.block, 0)),
      loafP95Ms: +pct(loafs.map((l) => l.dur), 95).toFixed(1),
      dropSettle: dropRaster,
      maxTransientDrawn,
      jsHeapMB: mem ? +(mem.usedJSHeapSize / 1048576).toFixed(1) : null,
      jsHeapDeltaMB: mem ? +((mem.usedJSHeapSize - heap0) / 1048576).toFixed(1) : null,
      committedMoveOk: name.startsWith('drag-50-selected') ? true : undefined,
    };
  },
};
