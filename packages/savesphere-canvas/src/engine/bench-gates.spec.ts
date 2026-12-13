/**
 * The deterministic part of the Milestone 995 benchmark (PD-233): the scenario definitions and the budget and gate constants. The measurement itself is a real Chromium run
 * (`node scripts/canvas-bench.mjs --run`), which is not part of the default test run; this spec only pins what that run is judged against, so a quiet loosening of a gate fails here.
 */
import { describe, expect, it } from 'vitest';
import { BENCH_BUDGET, BENCH_GATES, BENCH_SCENARIO_NAMES, createBenchScenarios, judgeBenchSummary } from './bench-scenarios.js';

describe('benchmark scenarios and budget (PD-233, PD-217)', () => {
  it('has the spike\'s six scenarios, in order, with their lengths: 55 seconds in all', () => {
    const s = createBenchScenarios();
    expect(s.map((x) => x.name)).toEqual(['pan-100', 'pan-25', 'pan-10-all-visible', 'pinch-full-range', 'fling-50', 'drag-50-selected']);
    expect(s.map((x) => x.name)).toEqual([...BENCH_SCENARIO_NAMES]);
    expect(s.map((x) => x.seconds)).toEqual([8, 8, 8, 16, 9, 6]);
    expect(s.reduce((n, x) => n + x.seconds, 0)).toBe(55);
  });

  it('keeps the PD-233 budget: 5,000 elements, 60 frames per second, no more than 5 % of frames over 25 ms', () => {
    expect(BENCH_BUDGET.elements).toBe(5000);
    expect(BENCH_BUDGET.frameMs).toBeCloseTo(16.67, 1);
    expect(BENCH_BUDGET.droppedFrameMs).toBe(25);
    expect(BENCH_BUDGET.maxDroppedPct).toBe(5);
  });

  it('gates every scenario on the 60 fps frame time and the drag on its tile count, far under what the spike\'s GPU run failed with (47 to 51 ms)', () => {
    expect(BENCH_GATES.workP95Ms).toBe(BENCH_BUDGET.frameMs);
    expect(BENCH_GATES.workP95Ms).toBeLessThan(BENCH_GATES.spikeFailingDragWorkP95Ms / 2);
    expect(BENCH_GATES.spikeSoftwareDragWorkP95Ms).toBe(12.5);
    expect(BENCH_GATES.dragTilesRastered).toBeLessThanOrEqual(10);
  });

  it('judges a summary: the frame budget for any scenario, the tile count for the drag only', () => {
    expect(judgeBenchSummary({ scenario: 'pan-100', workMsP95: 16.6, tilesRastered: 900 }).pass).toBe(true);
    expect(judgeBenchSummary({ scenario: 'pan-100', workMsP95: 16.8, tilesRastered: 0 })).toMatchObject({ pass: false });
    expect(judgeBenchSummary({ scenario: 'drag-50-selected', workMsP95: 12, tilesRastered: 0 }).pass).toBe(true);
    expect(judgeBenchSummary({ scenario: 'drag-50-selected', workMsP95: 12, tilesRastered: 11 })).toMatchObject({ pass: false });
    // the spike's failing GPU drag fails both gates
    const spike = judgeBenchSummary({ scenario: 'drag-50-selected', workMsP95: 51, tilesRastered: 3500 });
    expect(spike.pass).toBe(false);
    expect(spike.failures).toHaveLength(2);
    expect(judgeBenchSummary({ scenario: 'pan-100', workMsP95: NaN, tilesRastered: 0 }).pass).toBe(false);
  });
});
