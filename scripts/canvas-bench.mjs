#!/usr/bin/env node
// The canvas benchmark (PD-233, Milestone 991): lists the scenarios and the budget of `packages/savesphere-canvas/src/engine/bench-scenarios.ts`.
// The scenarios are plain data over a `BenchView`; running them against a real `CanvasView` in Playwright and Chromium on the GPU path (and the S25 Ultra) is Milestone 995's work,
// so this script only prints what exists, from the built package (`npm run build:packages` first).
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const entry = path.resolve(import.meta.dirname, '..', 'packages', 'savesphere-canvas', 'dist', 'engine', 'bench-scenarios.js');
if (!existsSync(entry)) {
  console.error('canvas-bench: build the packages first (npm run build:packages); missing ' + entry);
  process.exit(1);
}
const { BENCH_BUDGET, BENCH_SCENARIO_NAMES, createBenchScenarios } = await import(pathToFileURL(entry).href);
const scenarios = createBenchScenarios();
const names = scenarios.map((s) => s.name);
if (names.join() !== [...BENCH_SCENARIO_NAMES].join()) {
  console.error('canvas-bench: the scenario list and BENCH_SCENARIO_NAMES disagree');
  process.exit(1);
}
if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ budget: BENCH_BUDGET, scenarios: scenarios.map((s) => ({ name: s.name, seconds: s.seconds })) }, null, 2));
} else {
  console.log(`PD-233 budget: ${BENCH_BUDGET.elements} elements, ${BENCH_BUDGET.frameMs.toFixed(1)} ms a frame (60 fps), no more than ${BENCH_BUDGET.maxDroppedPct} % of frames over ${BENCH_BUDGET.droppedFrameMs} ms`);
  for (const s of scenarios) console.log(`  ${s.name.padEnd(20)} ${String(s.seconds).padStart(3)} s`);
  console.log('Running them in Chromium (GPU path) is owed to Milestone 995.');
}
