// node graph/run-chromium.mjs [--throttle 4] [--profile desktop|phone] [--sync] [--runs 3] [--only a,b] [--out results/x.json] [--headed]
// Serves out/ over http://127.0.0.1:<port> (a Worker cannot be created from a file: page), drives the page in Chromium via Playwright (root devDependency), CDP CPU throttling as the
// Android WebView proxy. Default is the headless shell: virtual 60 Hz BeginFrame clock, SwiftShader/software raster (pessimistic).
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
const here = dirname(fileURLToPath(import.meta.url)); const root = resolve(here, '..');
const require = createRequire(resolve(root, '../../../../../package.json'));
const { chromium } = require('playwright');
const args = process.argv.slice(2); const flag = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const throttle = Number(flag('--throttle', '1')), profile = flag('--profile', 'desktop'), runs = Number(flag('--runs', '3')), sync = args.includes('--sync'), headed = args.includes('--headed'), uncapped = args.includes('--uncapped');
const only = flag('--only', '')?.split(',').filter(Boolean);
const out = flag('--out', `results/chromium-${headed ? 'headed' : 'headless'}${uncapped ? '-uncapped' : ''}-${profile}${throttle > 1 ? `-throttle${throttle}x` : ''}${sync ? '-sync' : ''}.json`);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript' };
const server = createServer((req, res) => { const p = req.url.split('?')[0]; try { const f = readFileSync(resolve(root, 'out', p === '/' ? 'bench.html' : p.slice(1))); res.writeHead(200, { 'content-type': TYPES[extname(p)] ?? 'text/html' }); res.end(f); } catch { res.writeHead(404); res.end(); } });
await new Promise((r) => server.listen(0, '127.0.0.1', r)); const port = server.address().port;
const cpuLoad = () => new Promise((r) => { const a = os.cpus(); setTimeout(() => { const b = os.cpus(); let idle = 0, tot = 0; a.forEach((c, i) => { for (const k in c.times) { const d = b[i].times[k] - c.times[k]; tot += d; if (k === 'idle') idle += d; } }); r(+(100 * (1 - idle / tot)).toFixed(1)); }, 500); });
const viewport = profile === 'phone' ? { width: 412, height: 915 } : { width: 1620, height: 920 }; const dpr = profile === 'phone' ? 3 : 1;

const browser = await chromium.launch({ headless: !headed, args: ['--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--enable-precise-memory-info', ...(uncapped ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : []), ...(headed ? ['--window-size=1700,1000', '--window-position=0,0'] : [])] });
const ctx = await browser.newContext({ viewport, deviceScaleFactor: dpr, isMobile: profile === 'phone', hasTouch: profile === 'phone' });
const page = await ctx.newPage(); page.on('pageerror', (e) => console.error('PAGE ERROR', e.message)); page.on('console', (m) => { if (m.type() === 'error') console.error('console:', m.text()); });
await page.goto(`http://127.0.0.1:${port}/bench.html${sync ? '?sync=1' : ''}`);
const cdp = await ctx.newCDPSession(page); await page.bringToFront();
const init = await page.evaluate(() => window.__bench.init());
if (throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
const list = [['g5', 'pan-fit'], ['g5', 'pan-mid'], ['g5', 'pan-labels'], ['g5', 'zoom-sweep'], ['g5', 'drag-static'], ['g5', 'drag-live', { engine: 'bh' }], ['g5', 'drag-live', { engine: 'd3' }],
  ['g5', 'layout-worker', { engine: 'bh' }], ['g5', 'layout-worker', { engine: 'd3' }], ['g5', 'layout-main', { engine: 'bh' }], ['g5', 'layout-main', { engine: 'd3' }],
  ['agg', 'pan-fit'], ['agg', 'zoom-sweep'], ['g12', 'pan-fit']].filter(([t, n, p]) => !only?.length || only.includes(`${t}:${n}${p?.engine ? '-' + p.engine : ''}`) || only.includes(n));
const result = { when: new Date().toISOString(), browser: browser.version(), playwright: require('playwright/package.json').version, profile, viewport, dpr, throttle, sync, host: { cpus: os.cpus().length, model: os.cpus()[0].model, platform: process.platform + ' ' + os.release() }, info: { ...init, ...(await page.evaluate(() => window.__bench.info())) }, runs: [] };
for (let r = 0; r < runs; r++) {
  const row = { run: r + 1, cpuLoadBefore: await cpuLoad(), scenarios: [] };
  for (const [t, n, p] of list) {
    const res = await page.evaluate(([t, n, p]) => window.__bench.run(n, t, p ?? {}), [t, n, p]); row.scenarios.push(res);
    console.log(`run ${r + 1} ${res.scenario}: ${res.fps ?? '-'} fps, p95 ${res.frameMsP95 ?? '-'} ms, >33ms ${res.over33msPct ?? '-'}%, work p95 ${res.workMsP95 ?? '-'} ms, drawn ${res.drawn ? res.drawn.nodesDrawn + 'n/' + res.drawn.edgesDrawn + 'e/' + res.drawn.labels + 'l' : '-'}${res.mainThreadBlockMs ? ' block ' + res.mainThreadBlockMs + ' ms' : ''}${res.layoutWallMs ? ' layout wall ' + res.layoutWallMs + ' ms' : ''}`);
  }
  result.runs.push(row);
}
await ctx.close(); await browser.close(); server.close();
mkdirSync(resolve(root, 'results'), { recursive: true }); writeFileSync(resolve(root, out), JSON.stringify(result, null, 2)); console.log('wrote', out);
