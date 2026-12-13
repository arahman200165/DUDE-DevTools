// Layout Web Worker (32-SS5 spike 1005). Runs either engine behind the same message protocol; never touches the DOM.
// Messages in:  init{engine,n,src,dst,init?}  run{budget,alphaMin,postEveryMs}  pin{i,x,y}  unpin{i}  reheat{alpha,hold}  release  stop
// Messages out: ready{}  positions{p (transferred Float32Array)}  settled{ticks,computeMs,wallMs,alpha}
import { ENGINES, phyllotaxis, DEFAULTS } from './layouts.mjs';
let L = null, running = false, hold = false, stopFlag = false;
const ch = new MessageChannel(); let wake = null; ch.port1.onmessage = () => { const w = wake; wake = null; if (w) w(); };
const yieldNow = () => new Promise((r) => { wake = r; ch.port2.postMessage(0); });

async function run({ budget = 300, alphaMin = DEFAULTS.alphaMin, postEveryMs = 16 }) {
  if (running) return; running = true; stopFlag = false; let ticks = 0, computeMs = 0, lastPost = -1e9; const t0 = performance.now();
  while (!stopFlag && ticks < budget && (L.alpha() > alphaMin || hold)) {
    const a = performance.now(); L.tick(); computeMs += performance.now() - a; ticks++;
    const now = performance.now(); if (now - lastPost >= postEveryMs) { const p = L.positions(); postMessage({ type: 'positions', p }, [p.buffer]); lastPost = now; }
    await yieldNow();
  }
  const p = L.positions(); postMessage({ type: 'positions', p }, [p.buffer]);
  running = false; postMessage({ type: 'settled', ticks, computeMs, wallMs: performance.now() - t0, alpha: L.alpha() });
}
onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') { L = ENGINES[m.engine](m.n, m.src, m.dst, m.init ? Float64Array.from(m.init) : phyllotaxis(m.n)); postMessage({ type: 'ready' }); }
  else if (m.type === 'run') run(m);
  else if (m.type === 'pin') L.pin(m.i, m.x, m.y);
  else if (m.type === 'unpin') L.unpin(m.i);
  else if (m.type === 'reheat') { L.reheat(m.alpha); hold = !!m.hold; if (!running) run({ budget: 100000, postEveryMs: m.postEveryMs ?? 16 }); }
  else if (m.type === 'release') hold = false;
  else if (m.type === 'stop') stopFlag = true;
};
