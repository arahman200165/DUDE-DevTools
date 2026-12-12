import { describe, expect, it } from 'vitest';
import {
  BENCH_BUDGET,
  BENCH_SCENARIO_NAMES,
  createBenchScenarios,
  dragOffset,
  flingAt,
  panDeltas,
  percentile,
  pinchFrame,
  runBenchScenario,
  summarize,
  type BenchView,
} from './bench-scenarios.js';
import type { Camera, Fling } from './viewport.js';

describe('the scenarios', () => {
  it('are the spike\'s six, in its order, with its lengths', () => {
    const scenarios = createBenchScenarios();
    expect(scenarios.map((s) => s.name)).toEqual([...BENCH_SCENARIO_NAMES]);
    expect(scenarios.map((s) => s.seconds)).toEqual([8, 8, 8, 16, 9, 6]);
    expect(BENCH_SCENARIO_NAMES).toContain('drag-50-selected');
  });

  it('pan along a path of about 1,200 px/s', () => {
    expect(panDeltas(0, 1000)).toEqual({ dx: -1200, dy: -0 });
    const d = panDeltas(900 * Math.PI, 16);
    expect(Math.abs(d.dx)).toBeLessThanOrEqual(1200 * 0.016 + 1e-9);
  });

  it('pinch scales the finger distance by about 0.8 octave a second and turns round at 800 %', () => {
    const size = { width: 1600, height: 900 };
    let state = { distance: 120, direction: 1 as 1 | -1 };
    let t = 0;
    for (let i = 0; i < 60; i++) {
      t += 1000 / 60;
      const f = pinchFrame(state, 1, t, 1000 / 60, size);
      state = { distance: f.distance, direction: f.direction };
    }
    expect(Math.log2(state.distance / 120)).toBeCloseTo(Math.log2(8 / 0.1) / 8, 5);
    const turn = pinchFrame({ distance: 500, direction: 1 }, 8, 0, 16, size);
    expect(turn.direction).toBe(-1);
    expect(turn.distance).toBeLessThan(500);
    expect(turn.cx).toBeGreaterThan(500);
    expect(turn.cx).toBeLessThan(1100);
  });

  it('drag moves on a circle that starts and ends where a commit is easy to check', () => {
    expect(dragOffset(0)).toEqual({ dx: 0, dy: 0 });
    for (const t of [10, 500, 3000]) expect(Math.hypot(dragOffset(t).dx, dragOffset(t).dy - 100)).toBeCloseTo(100);
  });

  it('flings are 4,000 px/s at a new angle each time', () => {
    const a = flingAt(0);
    const b = flingAt(1);
    expect(Math.hypot(a.vx, a.vy)).toBeCloseTo(4000);
    expect(a).not.toEqual(b);
  });
});

describe('the statistics', () => {
  it('take percentiles by index, as the spike did', () => {
    expect(percentile([], 95)).toBe(0);
    expect(percentile([5], 50)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(6);
    expect(percentile([10, 1, 9, 2], 95)).toBe(10);
  });

  it('summarise frame times and work', () => {
    const frames = [16.7, 16.7, 16.7, 30, 16.7];
    const r = summarize('x', frames, [1, 2, 3, 4, 5], { tilesRastered: 7, rasterMs: 12.4, missingFrames: 1, maxDom: 3, elementsDrawn: 100, tiles: 9, zoom: 1.23456 });
    expect(r.frames).toBe(5);
    expect(r.dropped25ms).toBe(1);
    expect(r.droppedPct).toBe(20);
    expect(r.frameMsMax).toBe(30);
    expect(r.workMsP50).toBe(3);
    expect(r.workMsMax).toBe(5);
    expect(r.avgElementsDrawnPerFrame).toBe(20);
    expect(r.zoomAtEnd).toBe(1.235);
    expect(summarize('e', [], [], { tilesRastered: 0, rasterMs: 0, missingFrames: 0, maxDom: 0, elementsDrawn: 0, tiles: 0, zoom: 1 }).fpsAvg).toBe(0);
  });

  it('carry the PD-233 budget', () => {
    expect(BENCH_BUDGET.frameMs).toBeCloseTo(16.67, 1);
    expect(BENCH_BUDGET.elements).toBe(5000);
  });
});

function fakeView() {
  let cam: Camera = { tx: 0, ty: 0, zoom: 1 };
  const log: string[] = [];
  const flings: Fling[] = [];
  const moved: unknown[] = [];
  const view = {
    get camera() {
      return cam;
    },
    viewSize: { width: 1600, height: 900 },
    stats: { tilesRastered: 1, rasterMs: 2, tilesMissing: 0, domNodes: 4, elementsDrawn: 10 },
    tileCount: 12,
    index: { query: () => Array.from({ length: 80 }, (_, i) => ({ id: `e${i}` })) },
    store: { move: (...a: unknown[]) => void moved.push(a) },
    setCamera: (c: Camera) => {
      cam = c;
    },
    wheel: () => void log.push('wheel'),
    pointer: (p: { type: string }) => (log.push(`pointer:${p.type}`), true),
    flingFrom: (f: Fling) => void flings.push(f),
    step: () => (log.push('step'), true),
    invalidateAll: () => void log.push('invalidate'),
    visibleBounds: () => ({ x0: 0, y0: 0, x1: 1, y1: 1 }),
    beginTransient: (ids: Iterable<string>) => void log.push(`begin:${[...ids].length}`),
    setTransientTransform: () => void log.push('matrix'),
    endTransient: () => void log.push('end'),
  } as unknown as BenchView;
  return { view, log, flings, moved };
}

function driver(frameMs = 1000 / 60) {
  let t = 1000;
  return {
    nextFrame: async () => (t += frameMs),
    now: () => t,
  };
}

describe('running a scenario', () => {
  it('invalidates, sets up, warms, drives for its length and ends', async () => {
    const { view, log } = fakeView();
    const pan = createBenchScenarios()[0]!;
    const r = await runBenchScenario(pan, view, driver(), { warmFrames: 3 });
    expect(log[0]).toBe('invalidate');
    expect(log.filter((l) => l === 'wheel').length).toBe(r.frames);
    expect(r.frames).toBeGreaterThan(8 * 60 - 3);
    expect(r.frames).toBeLessThan(8 * 60 + 3);
    expect(r.fpsAvg).toBeCloseTo(60, 0);
    expect(r.droppedPct).toBe(0);
    expect(r.tiles).toBe(12);
    expect(r.maxDomNodes).toBe(4);
  });

  it('the drag scenario begins a transient layer, moves it by matrix only, commits once and ends', async () => {
    const { view, log, moved } = fakeView();
    const drag = createBenchScenarios().find((s) => s.name === 'drag-50-selected')!;
    const r = await runBenchScenario(drag, view, driver(), { warmFrames: 1 });
    expect(log.filter((l) => l.startsWith('begin:'))).toEqual(['begin:50']);
    expect(log.filter((l) => l === 'matrix').length).toBe(r.frames);
    expect(log.filter((l) => l === 'end')).toHaveLength(1);
    expect(moved).toHaveLength(1);
    // commit, then end: the order the view documents
    expect(log.lastIndexOf('end')).toBeGreaterThan(log.indexOf('matrix'));
  });

  it('the fling scenario starts three flings', async () => {
    const { view, flings } = fakeView();
    const fling = createBenchScenarios().find((s) => s.name === 'fling-50')!;
    await runBenchScenario(fling, view, driver(), { warmFrames: 1 });
    expect(flings).toHaveLength(3);
  });

  it('the pinch scenario presses two fingers, moves both every frame and lifts them', async () => {
    const { view, log } = fakeView();
    const pinch = createBenchScenarios().find((s) => s.name === 'pinch-full-range')!;
    const r = await runBenchScenario(pinch, view, driver(), { warmFrames: 1 });
    expect(log.filter((l) => l === 'pointer:down')).toHaveLength(2);
    expect(log.filter((l) => l === 'pointer:move').length).toBe(2 * r.frames);
    expect(log.filter((l) => l === 'pointer:up')).toHaveLength(2);
  });

  it('reports dropped frames when the driver is slow', async () => {
    const { view } = fakeView();
    const r = await runBenchScenario(createBenchScenarios()[1]!, view, driver(40), { warmFrames: 1 });
    expect(r.droppedPct).toBe(100);
  });
});
