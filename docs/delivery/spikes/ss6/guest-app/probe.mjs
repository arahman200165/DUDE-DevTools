// Serves a built guest dist on 127.0.0.1 under the proposed guest CSP, drives note, pdf and canvas in headless Chromium, and reports CSP
// violations, page errors, what rendered, every request path and anything written to browser storage.
// Usage: node probe.mjs <dist dir>
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const root = path.resolve(process.argv[2], 'browser');
const index = readFileSync(path.join(root, 'index.guest.html'), 'utf8');
const hashes = [...index.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`);
const CSP = `default-src 'none'; script-src 'self' ${hashes.join(' ')}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' blob:; worker-src 'self'; manifest-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`;
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const server = createServer((req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]).replace(/^\/guest\//, '/'); // the build may use --deploy-url /guest/
  let file = path.join(root, p);
  if (!path.extname(p)) file = path.join(root, 'index.guest.html');
  if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) return void res.writeHead(404).end();
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'content-security-policy': CSP, 'referrer-policy': 'no-referrer' });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
for (const route of ['note', 'pdf', 'canvas']) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [], requests = [];
  page.on('pageerror', (e) => errors.push(`pageerror ${e.message.slice(0, 200)}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`console ${m.text().slice(0, 200)}`));
  page.on('request', (r) => requests.push(new URL(r.url()).pathname));
  await page.addInitScript(() => {
    window.__csp = [];
    window.__writes = [];
    addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) { window.__writes.push(`${this === localStorage ? 'local' : 'session'}:${k}`); return set.call(this, k, v); };
    const open = indexedDB.open.bind(indexedDB);
    indexedDB.open = (name, v) => (window.__writes.push(`idb:${name}`), open(name, v));
  });
  await page.goto(`${base}/shared/${route}`);
  await page.waitForTimeout(3000);
  const state = await page.evaluate(async () => ({
    text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 260),
    prose: document.querySelector('.ProseMirror')?.textContent?.slice(0, 80) ?? null,
    editable: document.querySelector('.ProseMirror')?.getAttribute('contenteditable') ?? null,
    canvases: document.querySelectorAll('canvas').length,
    csp: window.__csp,
    writes: window.__writes,
    sentByReadOnlyClient: window.__sent ?? [],
    local: Object.keys(localStorage),
    idb: (await indexedDB.databases()).map((d) => d.name),
    caches: (await caches.keys()),
    serviceWorkers: (await navigator.serviceWorker.getRegistrations()).length,
  }));
  console.log(`== ${route}`, JSON.stringify({ ...state, errors, workerRequested: requests.filter((r) => r.includes('worker-')), apiRequests: requests.filter((r) => r.startsWith('/api')) }, null, 1));
  await context.close();
}
await browser.close();
server.close();
