// Browser harness for the graph spike (32-SS5 spike 1005). window.__bench.{init, run, scenarios, info}. Driven by run-chromium.mjs.
import { generateGraph, graphStats, aggregateByCollection, NODE_TYPES } from './gen.mjs';
import { GraphView } from './renderer.mjs';
import { ENGINES, phyllotaxis } from './layouts.mjs';

const sync = new URLSearchParams(location.search).has('sync'); // read one pixel back after each draw: forces the software raster into the measured work
const pct = (a, f) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * f))] : 0; };
const r1 = (x) => +x.toFixed(2);
const raf = () => new Promise((r) => requestAnimationFrame(r));

const canvas = document.getElementById('c');
const W = innerWidth, H = innerHeight, DPR = devicePixelRatio;
const S = { g5: null, g12: null, agg: null, views: {}, base: {}, info: {} };

function worker(engine) {
  const w = new Worker('worker.js', { type: 'module' });
  return w;
}
/** Runs a layout in a worker. Calls onPositions(Float32Array) on the main thread for every message (the handler's own cost is accumulated in `msgMs`). */
function layoutInWorker(engine, g, { budget = 300, init = null, onPositions = null, postEveryMs = 16 } = {}) {
  return new Promise((resolve) => {
    const w = worker(engine); const t0 = performance.now(); let msgMs = 0, msgs = 0, last = null;
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'ready') { w.postMessage({ type: 'run', budget, postEveryMs }); }
      else if (m.type === 'positions') { const a = performance.now(); last = m.p; msgs++; if (onPositions) onPositions(m.p); msgMs += performance.now() - a; }
      else if (m.type === 'settled') resolve({ worker: w, ticks: m.ticks, computeMs: m.computeMs, workerWallMs: m.wallMs, wallMs: performance.now() - t0, msgMs, msgs, final: last });
    };
    w.postMessage({ type: 'init', engine, n: g.n, src: g.src, dst: g.dst, init });
  });
}

function makeView(g, opts) { const v = new GraphView(canvas, g, opts); v.resize(W, H, DPR); return v; }

async function init() {
  const t0 = performance.now();
  S.g5 = generateGraph({ nodes: 5000, edges: 20000, collections: 40 });
  S.info.genMs5k = r1(performance.now() - t0);
  S.info.stats5k = graphStats(S.g5);
  const t1 = performance.now(); S.g12 = generateGraph({ nodes: 12000, edges: 48000, collections: 80, seed: 1006 }); S.info.genMs12k = r1(performance.now() - t1); S.info.stats12k = graphStats(S.g12);
  const lay = await layoutInWorker('bh', S.g5); S.base.g5 = lay.final; S.info.baseLayout5k = { engine: 'bh', ticks: lay.ticks, computeMs: r1(lay.computeMs), wallMs: r1(lay.wallMs) }; lay.worker.terminate();
  S.views.g5 = makeView(S.g5); S.views.g5.setPositions(S.base.g5); S.views.g5.fit();
  S.info.viewport = { cssW: W, cssH: H, dpr: DPR, canvasPx: [canvas.width, canvas.height], fitZoom: r1(S.views.g5.k) };
  // aggregated view of the 12k graph
  const a0 = performance.now(); S.agg = aggregateByCollection(S.g12); S.info.aggregateMs = r1(performance.now() - a0);
  S.info.aggregated = { aggregated: S.agg.aggregated, nodes: S.agg.n, edges: S.agg.m, banner: S.agg.banner };
  const aggLay = ENGINES.bh(S.agg.n, S.agg.src, S.agg.dst); const l0 = performance.now(); for (let i = 0; i < 300; i++) aggLay.tick(); S.info.aggLayoutMs = r1(performance.now() - l0);
  S.views.agg = makeView(S.agg); S.views.agg.setPositions(aggLay.positions()); S.views.agg.fit();
  // raw 12k/48k (over the cap, the case aggregation replaces)
  const lay12 = await layoutInWorker('bh', S.g12); S.base.g12 = lay12.final; S.info.baseLayout12k = { engine: 'bh', ticks: lay12.ticks, computeMs: r1(lay12.computeMs), wallMs: r1(lay12.wallMs) }; lay12.worker.terminate();
  S.views.g12 = makeView(S.g12); S.views.g12.setPositions(S.base.g12); S.views.g12.fit();
  S.info.draw = {};
  return S.info;
}

const GPU = () => { const c = document.createElement('canvas').getContext('webgl'); const e = c?.getExtension('WEBGL_debug_renderer_info'); return e ? c.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'n/a'; };

/** frame loop: calls frame(tMs, dtMs) then view.draw(); returns the metrics. */
async function loop(view, name, dur, frame, { until = null, focus = () => -1, extra = null, interactive = true } = {}) {
  for (let i = 0; i < 30; i++) { frame(i * 16, 16, true); view.draw(focus()); await raf(); } // warm-up, discarded
  const frames = [], work = [], draws = []; let sumN = 0, sumE = 0, sumL = 0, sumPx = 0, sumS = 0, nDraw = 0; const heap0 = performance.memory?.usedJSHeapSize ?? 0;
  let last = null, t0 = null; let finished = false;
  await new Promise((resolve) => {
    const step = (ts) => {
      if (t0 === null) t0 = ts; const t = ts - t0; const w0 = performance.now();
      frame(t, last === null ? 16.7 : ts - last, false);
      const d0 = performance.now(); view.draw(focus(), interactive); if (sync) view.ctx.getImageData(0, 0, 1, 1); const d1 = performance.now();
      work.push(d1 - w0); draws.push(d1 - d0); sumN += view.stats.nodesDrawn; sumE += view.stats.edgesDrawn; sumL += view.stats.labels; sumPx += view.stats.edgePx; sumS += view.stats.stride; nDraw++; if (last !== null) frames.push(ts - last); last = ts;
      if ((until ? until() : t >= dur) || t > 30000) { finished = true; resolve(); } else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  const elapsed = frames.reduce((a, b) => a + b, 0);
  const over = (a, lim) => +(100 * a.filter((x) => x > lim).length / Math.max(1, a.length)).toFixed(1);
  return { scenario: name, sync, frames: frames.length, seconds: r1(elapsed / 1000), fps: r1(frames.length / (elapsed / 1000)), frameMsMedian: r1(pct(frames, 0.5)), frameMsP95: r1(pct(frames, 0.95)), frameMsP99: r1(pct(frames, 0.99)), frameMsMax: r1(Math.max(...frames)),
    over33msPct: over(frames, 33.4), over25msPct: over(frames, 25), workMsMedian: r1(pct(work, 0.5)), workMsP95: r1(pct(work, 0.95)), workMsMax: r1(Math.max(...work)), drawMsP95: r1(pct(draws, 0.95)),
    fpsFromP95: r1(1000 / pct(frames, 0.95)), drawn: { nodesDrawn: Math.round(sumN / nDraw), edgesDrawn: Math.round(sumE / nDraw), labels: Math.round(sumL / nDraw), edgePx: Math.round(sumPx / nDraw), avgStride: r1(sumS / nDraw) }, heapDeltaMB: r1(((performance.memory?.usedJSHeapSize ?? 0) - heap0) / 1048576), ...(extra ? extra() : {}) };
}

const lis = (t, ax, ay, fx, fy) => [Math.cos(t / 1000 * fx) * ax, Math.cos(t / 1000 * fy) * ay];
/** pan along a Lissajous path of the given half-extent (px): moves the view by the difference of the path between frames, so the view never leaves the area. */
function panPath(v, ax, ay) { let px = 0, py = 0; return (t) => { const x = Math.sin(t / 1000 * 1.3) * ax, y = Math.sin(t / 1000 * 1.9) * ay; v.panBy(x - px, y - py); px = x; py = y; }; }

const SCEN = {
  // all 5,000 nodes and 20,000 edges in view, panned (worst case for draw cost)
  'pan-fit': (v) => { v.fit(); return { dur: 6000, frame: panPath(v, 200, 120) }; },
  // zoomed so about a quarter of the graph is visible, plus the LOD tier below the label zoom
  'pan-mid': (v) => { v.fit(); v.zoomAt(W / 2, H / 2, 3, 0.02, 12); return { dur: 6000, frame: panPath(v, 500, 300) }; },
  // labels on (zoom >= labelZoom)
  'pan-labels': (v) => { v.fit(); const f = v.k; v.zoomAt(W / 2, H / 2, Math.max(1.4, 1.6) / f, 0.02, 12); return { dur: 6000, frame: panPath(v, 400, 250), extra: () => ({ labelZoomK: r1(v.k) }) }; },
  // zoom in and out about a drifting cursor, over the full range fit*0.8 .. 4
  'zoom-sweep': (v) => { v.fit(); const k0 = v.k * 0.8, k1 = 4; return { dur: 10000, frame: (t) => { const ph = (1 - Math.cos(2 * Math.PI * t / 10000)) / 2; const want = k0 * Math.pow(k1 / k0, ph); const [cx, cy] = lis(t, 300, 200, 0.7, 1.1); v.zoomAt(W / 2 + cx, H / 2 + cy, want / v.k, 0.02, 12); } }; },
  // drag the biggest hub in circles with a static layout
  'drag-static': (v) => { const hub = v.byDegree[0]; v.fit(); v.zoomAt(W / 2, H / 2, 3, 0.02, 12); v.panBy(W / 2 - (v.px[hub] * v.k + v.tx), H / 2 - (v.py[hub] * v.k + v.ty)); return { dur: 6000, focus: () => hub, frame: (t) => { const sx = W / 2 + Math.cos(t / 1000 * 3) * 120, sy = H / 2 + Math.sin(t / 1000 * 3) * 120; const [wx, wy] = v.toWorld(sx, sy); v.px[hub] = wx; v.py[hub] = wy; } }; },
};

async function run(name, target = 'g5', params = {}) {
  const view = S.views[target]; view.draw();
  if (SCEN[name]) { const s = SCEN[name](view); const r = await loop(view, `${target}:${name}`, s.dur, s.frame, { focus: s.focus, extra: s.extra }); r.graph = { nodes: view.n, edges: view.m }; return r; }
  if (name === 'drag-live') { // drag the hub; the worker keeps the layout live (pinned hub, alpha held at 0.3), positions stream back
    const hub = view.byDegree[0]; view.setPositions(S.base[target]); view.fit(); view.zoomAt(W / 2, H / 2, 3, 0.02, 12); view.panBy(W / 2 - (view.px[hub] * view.k + view.tx), H / 2 - (view.py[hub] * view.k + view.ty));
    const g = view.g; const w = worker(params.engine ?? 'bh'); let msgMs = 0, msgs = 0;
    await new Promise((r) => { w.onmessage = (e) => { if (e.data.type === 'ready') r(); }; w.postMessage({ type: 'init', engine: params.engine ?? 'bh', n: g.n, src: g.src, dst: g.dst, init: S.base[target] ? Float64Array.from(S.base[target]) : null }); });
    w.onmessage = (e) => { if (e.data.type === 'positions') { const a = performance.now(); const p = e.data.p; for (let i = 0; i < view.n; i++) { if (i !== hub) { view.px[i] = p[2 * i]; view.py[i] = p[2 * i + 1]; } } msgs++; msgMs += performance.now() - a; } };
    w.postMessage({ type: 'reheat', alpha: 0.3, hold: true, postEveryMs: 8 });
    const r = await loop(view, `${target}:drag-live-${params.engine ?? 'bh'}`, 6000, (t) => { const sx = W / 2 + Math.cos(t / 1000 * 3) * 120, sy = H / 2 + Math.sin(t / 1000 * 3) * 120; const [wx, wy] = view.toWorld(sx, sy); view.px[hub] = wx; view.py[hub] = wy; w.postMessage({ type: 'pin', i: hub, x: wx, y: wy }); }, { focus: () => hub, extra: () => ({ workerMsgs: msgs, msgHandlerMsTotal: r1(msgMs), msgHandlerMsPerMsg: r1(msgMs / Math.max(1, msgs)) }) });
    w.postMessage({ type: 'release' }); w.postMessage({ type: 'stop' }); w.terminate(); r.graph = { nodes: view.n, edges: view.m }; return r;
  }
  if (name === 'layout-worker') { // render continuously while the worker settles from the initial placement
    const eng = params.engine; const g = view.g; let done = false, res = null;
    view.setPositions(phyllotaxis(g.n).map((x) => x)); view.fit(); let msgMs = 0, msgs = 0;
    const p = layoutInWorker(eng, g, { onPositions: (pp) => { view.setPositions(pp); }, postEveryMs: 33 }).then((r) => { res = r; done = true; });
    const r = await loop(view, `${target}:layout-worker-${eng}`, 0, () => { if (!done) view.fit(); }, { until: () => done, extra: () => ({}) });
    await p; res.worker.terminate();
    return { ...r, graph: { nodes: g.n, edges: g.m }, engine: eng, ticks: res.ticks, layoutComputeMs: r1(res.computeMs), layoutWallMs: r1(res.wallMs), mainThreadMsgHandlerMsTotal: r1(res.msgMs), messages: res.msgs };
  }
  if (name === 'layout-main') { // the baseline that must not ship: the same 300 ticks in one main-thread task
    const g = view.g; const eng = params.engine; view.draw(); await raf(); await raf(); const tBefore = performance.now();
    const L = ENGINES[eng](g.n, g.src, g.dst); let maxTick = 0; const t0 = performance.now(); for (let i = 0; i < 300; i++) { const a = performance.now(); L.tick(); maxTick = Math.max(maxTick, performance.now() - a); } const blockMs = performance.now() - t0;
    const ts1 = await raf(); const ts2 = await raf();
    return { scenario: `${target}:layout-main-${eng}`, engine: eng, mainThreadBlockMs: r1(blockMs), maxSingleTickMs: r1(maxTick), noFrameForMs: r1(ts1 - (tBefore)), note: 'one synchronous task of 300 ticks; no rAF can run while it executes' };
  }
  throw new Error('unknown scenario ' + name);
}

async function micro() { // cost breakdown of one draw (software raster forced by a pixel read-back), median of 15, at three view states
  const v = S.views.g5; const out = {}; const states = { fit: () => v.fit(), mid: () => { v.fit(); v.zoomAt(W / 2, H / 2, 3, 0.02, 12); }, labels: () => { v.fit(); v.zoomAt(W / 2, H / 2, 1.6 / v.k, 0.02, 12); } };
  for (const [sn, set] of Object.entries(states)) { set(); out[sn] = { k: r1(v.k) };
    for (const [pn, o] of Object.entries({ all: {}, allInteracting: {}, noEdges: { skipEdges: true }, noLabels: { skipLabels: true }, edgesOnly: { skipNodes: true, skipLabels: true }, nodesOnly: { skipEdges: true, skipLabels: true }, labelsOnly: { skipEdges: true, skipNodes: true } })) {
      Object.assign(v.o, { skipEdges: false, skipNodes: false, skipLabels: false }, o); const ts = []; const inter = pn === 'allInteracting'; for (let i = 0; i < 15; i++) { const a = performance.now(); v.draw(-1, inter); v.ctx.getImageData(0, 0, 1, 1); ts.push(performance.now() - a); } out[sn][pn] = r1(pct(ts, 0.5)); if (pn === 'all') out[sn].drawnAll = { ...v.stats }; }
    Object.assign(v.o, { skipEdges: false, skipNodes: false, skipLabels: false }); out[sn].drawn = { ...v.stats }; }
  return out;
}
window.__bench = { micro, init, run, scenarios: [...Object.keys(SCEN), 'drag-live'], info: () => ({ ...S.info, gpu: GPU(), ua: navigator.userAgent, hw: navigator.hardwareConcurrency, nodeTypes: NODE_TYPES }), setToken: () => { for (const v of Object.values(S.views)) v.readTokens(); } };
