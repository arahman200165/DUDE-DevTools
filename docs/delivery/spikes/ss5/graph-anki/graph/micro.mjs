// node graph/micro.mjs [4] [--phone]  (run from the spike folder after `node build.mjs`): cost breakdown of ONE draw (edges, nodes, labels; software raster forced by a pixel read-back), median of 15, at the fit / mid / label zoom states, full and "interacting" LOD
import { createRequire } from 'node:module'; import { createServer } from 'node:http'; import { readFileSync } from 'node:fs'; import { resolve, extname } from 'node:path';
const root = process.cwd(); const require = createRequire(resolve(root, '../../../../../package.json')); const { chromium } = require('playwright');
const T = { '.html': 'text/html', '.js': 'text/javascript' };
const server = createServer((q, r) => { const p = q.url.split('?')[0]; try { const f = readFileSync(resolve(root, 'out', p === '/' ? 'bench.html' : p.slice(1))); r.writeHead(200, { 'content-type': T[extname(p)] ?? 'text/html' }); r.end(f); } catch { r.writeHead(404); r.end(); } });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const args = process.argv.slice(2); const profile = args.includes('--phone');
const b = await chromium.launch({ headless: true }); const ctx = await b.newContext({ viewport: profile ? { width: 412, height: 915 } : { width: 1620, height: 920 }, deviceScaleFactor: profile ? 3 : 1 }); const page = await ctx.newPage();
await page.goto(`http://127.0.0.1:${server.address().port}/bench.html`); await page.evaluate(() => window.__bench.init());
const cdp = await ctx.newCDPSession(page); const th = Number(args.find((a) => /^\d+$/.test(a)) ?? 1); if (th > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: th });
console.log(JSON.stringify(await page.evaluate(() => window.__bench.micro()), null, 1)); await b.close(); server.close();
