#!/usr/bin/env node
// The canvas benchmark (PD-233, Milestones 991 and 995).
//
//   node scripts/canvas-bench.mjs                  list the scenarios and the budget (from the built package: npm run build:packages first)
//   node scripts/canvas-bench.mjs --json           the same as JSON
//   node scripts/canvas-bench.mjs --run [options]  build the bench page from the REAL `CanvasView`, drive the scenarios in Chromium and write the results
//
// --run options:
//   --elements 5000,10000   the scene sizes to run (default both: the 5,000-element scene of the PD-217 bar, then the 10,000-element hard cap)
//   --runs 3                runs per size; the table reports the median of the work p95 and the worst tail
//   --only a,b              only these scenarios (names from the list)
//   --headless              the software path (SwiftShader). Default is HEADED Chromium, the GPU path (ANGLE) the spike found the drag failing on
//   --no-uncapped           keep vsync and the frame-rate limit (display-paced intervals). Default is UNCAPPED: `--disable-gpu-vsync --disable-frame-rate-limit`, so the main-thread work
//                           and its tail are what is measured (a Remote Desktop host paces requestAnimationFrame at about 31 ms; display-paced 60 fps and the S25 Ultra's 50 fps are owed to live passes)
//   --angle d3d11           the ANGLE backend (default d3d11 on Windows, none elsewhere)
//   --throttle 4            a CDP CPU throttle (a proxy for a phone, not the device)
//   --out name              the result file stem under docs/delivery/spikes/ss4/canvas/results/ (default m995-canvas-bench[-headless])
//   --no-write              print only
//
// The page is `scripts/canvas-bench/bench-entry.ts`, bundled with esbuild (a root devDependency) into node_modules/.cache/canvas-bench/. Nothing is written outside that cache and the results folder.
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const entry = path.resolve(root, 'packages', 'savesphere-canvas', 'dist', 'engine', 'bench-scenarios.js');
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};

if (!existsSync(entry)) {
  console.error('canvas-bench: build the packages first (npm run build:packages); missing ' + entry);
  process.exit(1);
}
const { BENCH_BUDGET, BENCH_GATES, BENCH_SCENARIO_NAMES, createBenchScenarios, judgeBenchSummary } = await import(pathToFileURL(entry).href);
const scenarios = createBenchScenarios();
const names = scenarios.map((s) => s.name);
if (names.join() !== [...BENCH_SCENARIO_NAMES].join()) {
  console.error('canvas-bench: the scenario list and BENCH_SCENARIO_NAMES disagree');
  process.exit(1);
}

if (!args.includes('--run')) {
  if (args.includes('--json')) {
    console.log(JSON.stringify({ budget: BENCH_BUDGET, gates: BENCH_GATES, scenarios: scenarios.map((s) => ({ name: s.name, seconds: s.seconds })) }, null, 2));
  } else {
    console.log(`PD-233 budget: ${BENCH_BUDGET.elements} elements, ${BENCH_BUDGET.frameMs.toFixed(1)} ms a frame (60 fps), no more than ${BENCH_BUDGET.maxDroppedPct} % of frames over ${BENCH_BUDGET.droppedFrameMs} ms`);
    console.log(`Gates (uncapped main-thread work): p95 <= ${BENCH_GATES.workP95Ms.toFixed(1)} ms for every scenario; drag-50-selected rasters <= ${BENCH_GATES.dragTilesRastered} tiles while dragging`);
    for (const s of scenarios) console.log(`  ${s.name.padEnd(20)} ${String(s.seconds).padStart(3)} s`);
    console.log('Run them in Chromium with: node scripts/canvas-bench.mjs --run');
  }
  process.exit(0);
}

// ---- build the page -------------------------------------------------------------------------------------------------------------------------------------------

const require = createRequire(path.join(root, 'package.json'));
const esbuild = require('esbuild');
const { chromium } = require('playwright');
const cache = path.join(root, 'node_modules', '.cache', 'canvas-bench');
mkdirSync(cache, { recursive: true });
const built = await esbuild.build({
  entryPoints: [path.join(here, 'canvas-bench', 'bench-entry.ts')],
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'chrome120',
  write: false,
  legalComments: 'none',
  alias: { yjs: path.join(root, 'node_modules', 'yjs', 'dist', 'yjs.mjs') },
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'warning',
});
const js = built.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const page = `<!doctype html><html><head><meta charset="utf-8"><title>canvas bench</title><style>html,body{margin:0;background:#0d0e11;overflow:hidden}</style></head><body><div id="stage"></div><script>${js}</script></body></html>`;
const htmlPath = path.join(cache, 'bench.html');
writeFileSync(htmlPath, page);
console.log(`bench page ${(page.length / 1024).toFixed(0)} KB (the real CanvasView, store and scenarios)`);

// ---- run ------------------------------------------------------------------------------------------------------------------------------------------------------

const headless = args.includes('--headless');
const uncapped = !args.includes('--no-uncapped');
const throttle = Number(flag('--throttle', '1'));
const runs = Number(flag('--runs', '3'));
const sizes = flag('--elements', '5000,10000').split(',').map(Number);
const only = (flag('--only', '') ?? '').split(',').filter(Boolean);
const angle = flag('--angle', process.platform === 'win32' ? 'd3d11' : '');
const stem = flag('--out', `m995-canvas-bench${headless ? '-headless' : ''}${throttle > 1 ? `-throttle${throttle}x` : ''}`);

const browser = await chromium.launch({
  headless,
  args: [
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--enable-precise-memory-info',
    ...(headless ? [] : ['--enable-gpu-rasterization', '--ignore-gpu-blocklist', ...(angle ? [`--use-angle=${angle}`] : []), '--window-size=1700,1000', '--window-position=0,0']),
    ...(uncapped ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : []),
  ],
});
const ctx = await browser.newContext({ viewport: { width: 1620, height: 920 }, deviceScaleFactor: 1 });
const tab = await ctx.newPage();
tab.on('pageerror', (e) => console.error('pageerror', e.message));
await tab.goto(pathToFileURL(htmlPath).href);
await tab.bringToFront();
const cdp = await ctx.newCDPSession(tab);
if (throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });

const gpu = await tab.evaluate(() => {
  const gl = document.createElement('canvas').getContext('webgl');
  const e = gl?.getExtension('WEBGL_debug_renderer_info');
  return e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'n/a';
});
// What Chromium itself says about canvas acceleration (the page chrome://gpu lists "Canvas: Hardware accelerated" and the raster mode).
let gpuFeatures = null;
try {
  const info = await ctx.newPage();
  await info.goto('chrome://gpu', { timeout: 10_000 });
  await info.waitForTimeout(1500);
  gpuFeatures = await info.evaluate(() => {
    const text = document.body.innerText;
    const pick = (label) => (text.split('\n').find((l) => l.startsWith(label)) ?? '').trim();
    return ['Canvas:', 'Rasterization:', 'WebGL:', 'GPU0', 'Compositing:', 'Skia Graphite'].map(pick).filter(Boolean);
  });
  await info.close();
} catch {
  gpuFeatures = null;
}
await tab.bringToFront();
// How fast does the host deliver animation frames at all? (A Remote Desktop session paces an empty page at about 31 ms.)
const rafProbe = await tab.evaluate(async () => {
  const dts = [];
  let last = 0;
  await new Promise((resolve) => {
    const tick = (ts) => {
      if (last) dts.push(ts - last);
      last = ts;
      if (dts.length < 120) requestAnimationFrame(tick);
      else resolve();
    };
    requestAnimationFrame(tick);
  });
  dts.sort((a, b) => a - b);
  return { medianMs: +dts[Math.floor(dts.length / 2)].toFixed(2), p95Ms: +dts[Math.floor(dts.length * 0.95)].toFixed(2) };
});
const result = {
  when: new Date().toISOString(),
  browser: browser.version(),
  playwright: require('playwright/package.json').version,
  headless,
  uncapped,
  throttle,
  angle: headless ? null : angle,
  gpu,
  gpuFeatures,
  rafProbe,
  host: { cpus: os.cpus().length, model: os.cpus()[0].model.trim(), platform: `${process.platform} ${os.release()}` },
  budget: BENCH_BUDGET,
  gates: BENCH_GATES,
  sizes: [],
};
console.log(`${result.browser} ${headless ? 'headless (software)' : 'headed'}${uncapped ? ' uncapped' : ''}; GPU: ${gpu}; empty-page rAF median ${rafProbe.medianMs} ms`);

const all = await tab.evaluate(() => window.__bench.scenarios);
const runNames = all.filter((n) => only.length === 0 || only.includes(n));
for (const size of sizes) {
  const init = await tab.evaluate((n) => window.__bench.init(n), size);
  const micro = await tab.evaluate(() => window.__bench.micro());
  const coldFit = await tab.evaluate(() => window.__bench.coldFit());
  console.log(`\n== ${size} elements: loaded in ${init.loadMs} ms (add ${init.addMs}, view ${init.viewMs}), state ${(init.stateBytes / 1048576).toFixed(2)} MiB, hit test ${micro.hitTestMsAvg} ms, rbush query ${micro.rbushQueryMsAvg} ms, cold fit ${coldFit.ms} ms in ${coldFit.frames} frames`);
  const row = { elements: size, init, micro, coldFit, runs: [] };
  for (let r = 0; r < runs; r++) {
    const one = { run: r + 1, scenarios: [] };
    for (const n of runNames) {
      const res = await tab.evaluate((name) => window.__bench.run(name), n);
      one.scenarios.push(res);
      const j = judgeBenchSummary(res);
      console.log(`run ${r + 1} ${n.padEnd(27)} ${String(res.fpsAvg).padStart(7)} fps  work p50 ${String(res.workMsP50).padStart(6)} p95 ${String(res.workMsP95).padStart(6)} max ${String(res.workMsMax).padStart(6)} ms  rastered ${String(res.tilesRastered).padStart(5)}  dom ${res.maxDomNodes}  ${n.includes('control') ? 'control' : j.pass ? 'PASS' : 'FAIL'}`);
    }
    row.runs.push(one);
  }
  result.sizes.push(row);
}
await ctx.close();
await browser.close();

// ---- summarise ------------------------------------------------------------------------------------------------------------------------------------------------

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const summary = [];
for (const row of result.sizes) {
  for (const n of runNames) {
    const rs = row.runs.map((r) => r.scenarios.find((s) => s.scenario === n)).filter(Boolean);
    if (rs.length === 0) continue;
    const med = {
      elements: row.elements,
      scenario: n,
      runs: rs.length,
      fpsAvgMedian: median(rs.map((s) => s.fpsAvg)),
      workMsP50: median(rs.map((s) => s.workMsP50)),
      workMsP95: median(rs.map((s) => s.workMsP95)),
      workMsP95Worst: Math.max(...rs.map((s) => s.workMsP95)),
      workMsMaxWorst: Math.max(...rs.map((s) => s.workMsMax)),
      tilesRasteredMedian: median(rs.map((s) => s.tilesRastered)),
      tilesRasteredWorst: Math.max(...rs.map((s) => s.tilesRastered)),
      tilesCached: Math.max(...rs.map((s) => s.tiles)),
      maxDomNodes: Math.max(...rs.map((s) => s.maxDomNodes)),
      dropSettle: rs.map((s) => s.dropSettle).find((d) => d && d.frames > 0) ?? null,
      maxTransientDrawn: Math.max(...rs.map((s) => s.maxTransientDrawn ?? 0)),
    };
    const verdict = n.includes('control') ? { pass: null, failures: [] } : judgeBenchSummary({ scenario: n, workMsP95: med.workMsP95Worst, tilesRastered: med.tilesRasteredWorst });
    summary.push({ ...med, pass: verdict.pass, failures: verdict.failures });
  }
}
result.summary = summary;
result.pass = summary.filter((s) => s.pass !== null).every((s) => s.pass);

const md = [];
md.push(`# Canvas benchmark (Milestone 995)`);
md.push('');
md.push(`Run ${result.when}. ${result.browser} (Playwright ${result.playwright}), ${headless ? 'headless shell, software raster' : `headed, ANGLE ${angle}`}, ${uncapped ? 'uncapped (vsync and frame-rate limit off)' : 'display-paced'}${throttle > 1 ? `, ${throttle}x CPU throttle` : ''}. Host: ${result.host.model}, ${result.host.cpus} logical cores, ${result.host.platform}. GPU: ${gpu}. An empty page gets requestAnimationFrame every ${rafProbe.medianMs} ms (median) on this host.`);
md.push('');
md.push(`The page is the REAL \`CanvasView\`, \`CanvasStore\` and \`bench-scenarios.ts\` of \`packages/savesphere-canvas\` (not the spike engine); the scene is the spike's mix (the fixture \`mixedScene\`: 60 % ink, 13 % shapes, 1.6 % connectors, 0.4 % frames, 10 % text, 10 % cards, 5 % images; 30-point synthetic strokes) in a 7,700 x 4,700 unit area, so the 10,000-element scene is twice as dense. Viewport 1600 x 900 CSS px, dpr 1. **Work** is the main-thread time of the scenario step plus \`view.step\` per frame (median of the runs for p95; the worst run for the tail). Gate: work p95 <= ${BENCH_GATES.workP95Ms.toFixed(1)} ms, and while \`drag-50-selected\` drags, at most ${BENCH_GATES.dragTilesRastered} tiles rastered.`);
md.push('');
for (const row of result.sizes) {
  md.push(`## ${row.elements.toLocaleString('en-US')} elements`);
  md.push('');
  md.push(`Load ${row.init.loadMs} ms (add ${row.init.addMs} ms, view ${row.init.viewMs} ms); encoded state ${(row.init.stateBytes / 1048576).toFixed(3)} MiB; hit test ${row.micro.hitTestMsAvg} ms; rbush query ${row.micro.rbushQueryMsAvg} ms; first paint of the fitted view ${row.coldFit.ms} ms in ${row.coldFit.frames} frames.`);
  md.push('');
  md.push('| Scenario | fps (uncapped) | work p50 ms | work p95 ms (median, worst) | work max ms | tiles rastered | tiles cached | DOM nodes | Gate |');
  md.push('|---|---:|---:|---:|---:|---:|---:|---:|---|');
  for (const s of summary.filter((x) => x.elements === row.elements)) {
    md.push(`| ${s.scenario} | ${s.fpsAvgMedian} | ${s.workMsP50} | ${s.workMsP95} (${s.workMsP95Worst}) | ${s.workMsMaxWorst} | ${s.tilesRasteredMedian} (worst ${s.tilesRasteredWorst}) | ${s.tilesCached} | ${s.maxDomNodes} | ${s.pass === null ? 'control' : s.pass ? 'PASS' : 'FAIL'} |`);
  }
  const drop = summary.find((x) => x.elements === row.elements && x.scenario === 'drag-50-selected');
  if (drop?.dropSettle) md.push(`\nDuring \`drag-50-selected\` the transient layer drew up to ${drop.maxTransientDrawn} elements a frame on the overlay; after the drop the tiles settled in ${drop.dropSettle.frames} frames, rastering ${drop.dropSettle.tiles} tiles (${drop.dropSettle.ms} ms).`);
  md.push('');
}
md.push(`The spike's drag on the GPU path failed with work p95 ${BENCH_GATES.spikeFailingDragWorkP95Ms} ms (47 to 51) and 3,400 to 3,500 tiles rastered in 6 s; its software path read ${BENCH_GATES.spikeSoftwareDragWorkP95Ms} ms. \`drag-50-store-move-control\` repeats the spike's way of dragging (a store write every frame) as a control, not a gate.`);
md.push('');
md.push(`**Not measured here:** display-paced 60 fps on a real display, the S25 Ultra's 50 fps, and anything on a device (OWED-LIVE-PASS).`);
if (!args.includes('--no-write')) {
  const dir = path.join(root, 'docs', 'delivery', 'spikes', 'ss4', 'canvas', 'results');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${stem}.json`), JSON.stringify(result, null, 2));
  writeFileSync(path.join(dir, `${stem}.md`), md.join('\n') + '\n');
  console.log(`\nwrote docs/delivery/spikes/ss4/canvas/results/${stem}.json and .md`);
}
console.log(result.pass ? '\nALL GATES PASS' : '\nGATES FAILED:\n' + summary.flatMap((s) => s.failures).join('\n'));
process.exit(result.pass ? 0 : 2);
