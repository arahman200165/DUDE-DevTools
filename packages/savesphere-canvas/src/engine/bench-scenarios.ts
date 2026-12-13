/**
 * The canvas benchmark scenarios (PD-233, ported from the Milestone 966 spike's `bench-entry.ts`): pan at 100 %, 25 % and 10 %, a pinch across the whole zoom range, three flings and `drag-50-selected`
 * (which drives the transient drag layer, the scenario the spike's GPU run failed without it).
 *
 * The scenarios are plain data and functions over a small `BenchView` (a `CanvasView` satisfies it), so their pure parts (the paths, the pinch schedule, the summary statistics) are unit-tested and
 * `runBenchScenario` runs against an injected frame driver. Milestone 995 runs them in headed Chromium on the GPU path against the PD-233 budget (`node scripts/canvas-bench.mjs --run`,
 * which bundles the real `CanvasView` over a `mixedScene` store and judges each summary with `judgeBenchSummary`); nothing here measures a real display.
 */
import { translation } from '../geometry.js';
import type { Bounds, Matrix } from '../types.js';
import type { PointerSample } from './gestures.js';
import { clampZoom, type Camera, type Fling, type Size } from './viewport.js';
import { ZOOM_RANGE } from '../constants.js';

/** The slice of `CanvasView` a scenario drives. */
export interface BenchView {
  readonly camera: Readonly<Camera>;
  readonly viewSize: Readonly<Size>;
  readonly stats: { tilesRastered: number; rasterMs: number; tilesMissing: number; domNodes: number; elementsDrawn: number };
  readonly tileCount: number;
  readonly index: { query(rect: Bounds): { id: string }[] };
  readonly store: { move(ids: readonly string[], dx: number, dy: number): void };
  setCamera(cam: Camera): void;
  wheel(ev: { deltaX: number; deltaY: number; deltaMode: number; ctrlKey: boolean }, x: number, y: number): void;
  pointer(sample: PointerSample): boolean;
  flingFrom(v: Fling): void;
  step(dtMs: number): boolean;
  invalidateAll(): void;
  visibleBounds(): Bounds;
  beginTransient(ids: Iterable<string>): void;
  setTransientTransform(m: Readonly<Matrix>): void;
  endTransient(): void;
}

export interface BenchScenario {
  name: string;
  seconds: number;
  setup(view: BenchView): void;
  step(tMs: number, dtMs: number, view: BenchView): void;
  end?(view: BenchView): void;
}

/** The PD-233 budget: 60 frames per second on desktop (at least 50 on the S25 Ultra), so a frame's work stays within 16.7 ms and no more than a few percent of frames pass 25 ms. */
export const BENCH_BUDGET = { frameMs: 1000 / 60, droppedFrameMs: 25, maxDroppedPct: 5, elements: 5000 } as const;

/**
 * What a run must show to PASS on the uncapped main-thread measure (Milestone 995; the display-paced 60 fps of a real display and the S25 Ultra's 50 fps are owed to live passes, because a Remote Desktop host
 * paces `requestAnimationFrame` at about 31 ms and only the work of a frame is measurable there). `workP95Ms` is the 60 fps frame time, for every scenario; `dragTilesRastered` is how many tiles the
 * `drag-50-selected` scenario may raster while the selection is dragged (the transient layer exists so the answer is about none); `spikeFailingDragWorkP95Ms` is the work p95 the Milestone 966 spike's GPU run failed
 * with (47 to 51 ms) and `spikeSoftwareDragWorkP95Ms` the software figure the shipped design is aimed at (12.5 ms).
 */
export const BENCH_GATES = {
  workP95Ms: BENCH_BUDGET.frameMs,
  dragTilesRastered: 10,
  spikeFailingDragWorkP95Ms: 47,
  spikeSoftwareDragWorkP95Ms: 12.5,
} as const;

export interface BenchJudgement {
  pass: boolean;
  failures: string[];
}

/** Judge one summary against `BENCH_GATES` (pure; the script and the spec both call it). */
export function judgeBenchSummary(s: Pick<BenchSummary, 'scenario' | 'workMsP95' | 'tilesRastered'>): BenchJudgement {
  const failures: string[] = [];
  if (!(s.workMsP95 <= BENCH_GATES.workP95Ms)) failures.push(`${s.scenario}: work p95 ${s.workMsP95} ms is over the ${BENCH_GATES.workP95Ms.toFixed(1)} ms frame budget`);
  if (s.scenario === 'drag-50-selected' && !(s.tilesRastered <= BENCH_GATES.dragTilesRastered)) failures.push(`${s.scenario}: ${s.tilesRastered} tiles rastered during the drag (the transient layer allows at most ${BENCH_GATES.dragTilesRastered})`);
  return { pass: failures.length === 0, failures };
}

// ---- pure paths -----------------------------------------------------------------------------------------------------------------------------------------

/** The wheel deltas of the pan scenarios at time `tMs`: about 1,200 px/s along a Lissajous path. (A wheel pans by the negative of its delta, so these are the negative of the move.) */
export function panDeltas(tMs: number, dtMs: number): { dx: number; dy: number } {
  return { dx: (-Math.cos(tMs / 900) * 1200 * dtMs) / 1000, dy: (-Math.sin(tMs / 1300) * 800 * dtMs) / 1000 };
}

export interface PinchFrame {
  /** Distance between the two fingers. */
  distance: number;
  cx: number;
  cy: number;
  direction: 1 | -1;
}

/** One frame of the pinch from 10 % to 800 % and back over 16 s (about 0.8 octave a second), around a drifting centre: the finger distance after this frame. */
export function pinchFrame(prev: { distance: number; direction: 1 | -1 }, zoom: number, tMs: number, dtMs: number, size: Size): PinchFrame {
  const octaves = Math.log2(ZOOM_RANGE.max / ZOOM_RANGE.min);
  const direction: 1 | -1 = zoom >= ZOOM_RANGE.max * 0.99 ? -1 : prev.direction;
  const perFrame = (octaves / 8) * (dtMs / 1000);
  return {
    distance: prev.distance * Math.pow(2, direction * perFrame),
    cx: size.width / 2 + Math.sin(tMs / 2000) * 300,
    cy: size.height / 2 + Math.cos(tMs / 2500) * 150,
    direction,
  };
}

/** The translation of the dragged selection at time `tMs`: a circle of radius 100 world units, so the scenario moves every frame and ends where a commit is easy to check. */
export function dragOffset(tMs: number): { dx: number; dy: number } {
  return { dx: Math.sin(tMs / 400) * 100, dy: (1 - Math.cos(tMs / 400)) * 100 };
}

/** A fling every 3 s at 4,000 px/s, each at a new angle (2.1 rad further round). */
export function flingAt(index: number): Fling {
  const angle = 2.1 * (index + 1);
  return { vx: Math.cos(angle) * 4000, vy: Math.sin(angle) * 4000 };
}

const wheelPan = (view: BenchView, tMs: number, dtMs: number): void => {
  const { dx, dy } = panDeltas(tMs, dtMs);
  view.wheel({ deltaX: dx, deltaY: dy, deltaMode: 0, ctrlKey: false }, view.viewSize.width / 2, view.viewSize.height / 2);
};

const sample = (type: PointerSample['type'], id: number, x: number, y: number, time: number): PointerSample => ({ type, id, kind: 'touch', x, y, button: 0, buttons: type === 'up' ? 0 : 1, time });

function pinchScenario(): BenchScenario {
  let state: { distance: number; direction: 1 | -1 } = { distance: 120, direction: 1 };
  let started = false;
  let last = { cx: 0, cy: 0, distance: 120 };
  return {
    name: 'pinch-full-range',
    seconds: 16,
    setup(view) {
      view.setCamera({ tx: 300, ty: 100, zoom: ZOOM_RANGE.min });
      state = { distance: 120, direction: 1 };
      started = false;
    },
    step(t, dt, view) {
      if (!started) {
        started = true;
        const cx = view.viewSize.width / 2;
        const cy = view.viewSize.height / 2;
        view.pointer(sample('down', 1, cx - state.distance / 2, cy, t));
        view.pointer(sample('down', 2, cx + state.distance / 2, cy, t));
        last = { cx, cy, distance: state.distance };
      }
      const f = pinchFrame(state, view.camera.zoom, t, dt, view.viewSize);
      state = { distance: f.distance, direction: f.direction };
      view.pointer(sample('move', 1, f.cx - f.distance / 2, f.cy, t));
      view.pointer(sample('move', 2, f.cx + f.distance / 2, f.cy, t));
      last = { cx: f.cx, cy: f.cy, distance: f.distance };
    },
    end(view) {
      view.pointer(sample('up', 1, last.cx - last.distance / 2, last.cy, 0));
      view.pointer(sample('up', 2, last.cx + last.distance / 2, last.cy, 0));
    },
  };
}

function flingScenario(): BenchScenario {
  let since = 0;
  let count = 0;
  return {
    name: 'fling-50',
    seconds: 9,
    setup(view) {
      view.setCamera({ tx: -800, ty: -500, zoom: 0.5 });
      since = 1e9;
      count = 0;
    },
    step(_t, dt, view) {
      since += dt;
      if (since > 3000) {
        since = 0;
        view.flingFrom(flingAt(count++));
      }
    },
  };
}

function dragScenario(): BenchScenario {
  let ids: string[] = [];
  let lastOffset = { dx: 0, dy: 0 };
  return {
    name: 'drag-50-selected',
    seconds: 6,
    setup(view) {
      view.setCamera({ tx: -3400, ty: -2200, zoom: 1 });
      view.step(16);
      ids = view.index.query(view.visibleBounds()).slice(0, 50).map((e) => e.id);
      lastOffset = { dx: 0, dy: 0 };
      view.beginTransient(ids);
    },
    step(t, _dt, view) {
      lastOffset = dragOffset(t);
      view.setTransientTransform(translation(lastOffset.dx, lastOffset.dy));
    },
    end(view) {
      // The commit is the caller's: write the final offset, then end the transient layer (the tiles are invalidated once, here).
      view.store.move(ids, Math.round(lastOffset.dx), Math.round(lastOffset.dy));
      view.endTransient();
    },
  };
}

/** The six scenarios of the spike, in its order. */
export function createBenchScenarios(): BenchScenario[] {
  return [
    { name: 'pan-100', seconds: 8, setup: (v) => v.setCamera({ tx: -3000, ty: -2000, zoom: 1 }), step: (t, dt, v) => wheelPan(v, t, dt) },
    { name: 'pan-25', seconds: 8, setup: (v) => v.setCamera({ tx: -500, ty: -300, zoom: 0.25 }), step: (t, dt, v) => wheelPan(v, t, dt) },
    { name: 'pan-10-all-visible', seconds: 8, setup: (v) => v.setCamera({ tx: 100, ty: 60, zoom: clampZoom(0.1) }), step: (t, dt, v) => wheelPan(v, t, dt) },
    pinchScenario(),
    flingScenario(),
    dragScenario(),
  ];
}

export const BENCH_SCENARIO_NAMES = ['pan-100', 'pan-25', 'pan-10-all-visible', 'pinch-full-range', 'fling-50', 'drag-50-selected'] as const;

// ---- running and summarising -----------------------------------------------------------------------------------------------------------------------------

/** The p-th percentile (0 to 100) of a list, by index (the spike's definition). */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
}

export interface BenchSummary {
  scenario: string;
  frames: number;
  durationMs: number;
  fpsAvg: number;
  frameMsMedian: number;
  frameMsP95: number;
  frameMsP99: number;
  frameMsMax: number;
  dropped25ms: number;
  droppedPct: number;
  workMsP50: number;
  workMsP95: number;
  workMsMax: number;
  tilesRastered: number;
  rasterMsTotal: number;
  framesWithMissingTiles: number;
  maxDomNodes: number;
  avgElementsDrawnPerFrame: number;
  tiles: number;
  zoomAtEnd: number;
}

const r2 = (v: number): number => Math.round(v * 100) / 100;

/** Reduce the per-frame intervals and work times of a run to the spike's report fields. */
export function summarize(
  scenario: string,
  frameMs: readonly number[],
  workMs: readonly number[],
  extra: { tilesRastered: number; rasterMs: number; missingFrames: number; maxDom: number; elementsDrawn: number; tiles: number; zoom: number },
): BenchSummary {
  const n = frameMs.length;
  const duration = frameMs.reduce((a, b) => a + b, 0);
  const dropped = frameMs.filter((d) => d > BENCH_BUDGET.droppedFrameMs).length;
  return {
    scenario,
    frames: n,
    durationMs: Math.round(duration),
    fpsAvg: duration > 0 ? r2(n / (duration / 1000)) : 0,
    frameMsMedian: r2(percentile(frameMs, 50)),
    frameMsP95: r2(percentile(frameMs, 95)),
    frameMsP99: r2(percentile(frameMs, 99)),
    frameMsMax: r2(n === 0 ? 0 : Math.max(...frameMs)),
    dropped25ms: dropped,
    droppedPct: n === 0 ? 0 : r2((dropped / n) * 100),
    workMsP50: r2(percentile(workMs, 50)),
    workMsP95: r2(percentile(workMs, 95)),
    workMsMax: r2(workMs.length === 0 ? 0 : Math.max(...workMs)),
    tilesRastered: extra.tilesRastered,
    rasterMsTotal: Math.round(extra.rasterMs),
    framesWithMissingTiles: extra.missingFrames,
    maxDomNodes: extra.maxDom,
    avgElementsDrawnPerFrame: n === 0 ? 0 : Math.round(extra.elementsDrawn / n),
    tiles: extra.tiles,
    zoomAtEnd: Math.round(extra.zoom * 1000) / 1000,
  };
}

/** Where the frames come from: `requestAnimationFrame` in a browser, a fake clock in a spec. */
export interface BenchDriver {
  /** Resolves with the timestamp (ms) of the next frame. */
  nextFrame(): Promise<number>;
  now(): number;
}

/** Warm the start view with 40 static frames, then drive the scenario for its length and summarise it. */
export async function runBenchScenario(scenario: BenchScenario, view: BenchView, driver: BenchDriver, opt: { warmFrames?: number } = {}): Promise<BenchSummary> {
  view.invalidateAll();
  scenario.setup(view);
  for (let i = 0; i < (opt.warmFrames ?? 40); i++) {
    await driver.nextFrame();
    view.step(0);
  }
  const frameMs: number[] = [];
  const workMs: number[] = [];
  let tilesRastered = 0;
  let rasterMs = 0;
  let missingFrames = 0;
  let maxDom = 0;
  let elementsDrawn = 0;
  let t0 = 0;
  let last = 0;
  for (;;) {
    const ts = await driver.nextFrame();
    if (t0 === 0) {
      t0 = ts;
      last = ts;
      continue;
    }
    const dt = ts - last;
    last = ts;
    frameMs.push(dt);
    const w0 = driver.now();
    scenario.step(ts - t0, dt, view);
    view.step(dt);
    workMs.push(driver.now() - w0);
    tilesRastered += view.stats.tilesRastered;
    rasterMs += view.stats.rasterMs;
    elementsDrawn += view.stats.elementsDrawn;
    if (view.stats.tilesMissing > 0) missingFrames++;
    maxDom = Math.max(maxDom, view.stats.domNodes);
    if (ts - t0 >= scenario.seconds * 1000) break;
  }
  scenario.end?.(view);
  view.step(0);
  return summarize(scenario.name, frameMs, workMs, { tilesRastered, rasterMs, missingFrames, maxDom, elementsDrawn, tiles: view.tileCount, zoom: view.camera.zoom });
}

