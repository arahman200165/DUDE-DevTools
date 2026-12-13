// node bench/tables.mjs : prints the combined page-case table (p50 / p95 ms) used in RESULTS.md from out/*.json
import { readFileSync } from 'node:fs';
const rd = (f) => JSON.parse(readFileSync(f, 'utf8'));
const node = rd('out/node-compile-page.json').page, c1 = rd('out/chromium-1x.json').pages, c4 = rd('out/chromium-4x.json').pages;
const cell = (r) => r ? `${r.ms.p50} / ${r.ms.p95}` : '';
const cases = [...new Set(node.map((r) => r.case))];
console.log('| Page case (200 rows; formula + rollup) | Memo | Node memory (Agent replica) | Chromium 1x | Chromium 4x CPU throttle (Android proxy) | Node SQLite point reads (Hub) | Node SQLite rollup pushdown (Hub) |\n|---|---|---|---|---|---|---|');
for (const c of cases) for (const m of ['per-item', 'page-shared']) {
  const f = (arr, src) => arr.find((r) => r.case === c && r.memo === m && (src === undefined || r.source === src));
  console.log(`| ${c} | ${m} | ${cell(f(node, 'memory'))} | ${cell(f(c1))} | ${cell(f(c4))} | ${cell(f(node, 'sqlite-point-reads'))} | ${cell(f(node, 'sqlite-rollup-pushdown'))} |`);
}
const sc = rd('out/node-scan.json').scan, s1 = rd('out/chromium-1x.json').scan, s4 = rd('out/chromium-4x.json').scan;
console.log('\n| Scan (filter on a computed value, sort desc, first 200) | Memo | Node memory | Chromium 1x | Chromium 4x | Node SQLite point reads | Node SQLite pushdown |\n|---|---|---|---|---|---|---|');
const names = [...new Set(sc.map((r) => r.case))];
for (const n of names) for (const m of ['per-item', 'scan-shared']) {
  const g = (arr, src) => arr?.find((r) => (r.case === n || r.case.replace(' rank', '').startsWith(n.split(' ')[0] + ' rank') && n.startsWith(r.case.split(' ')[0])) && r.memo === m && (src === undefined || r.source === src));
  const cr = (arr) => arr?.find((r) => r.memo === m && ((n.startsWith('all-50000') && r.case.startsWith('all-50000')) || (n.startsWith('task rank') && r.case.startsWith('task rank'))));
  const cc = (r) => r ? `${r.ms.p50} / ${r.ms.p95}${r.ms.n < 30 ? ` (n=${r.ms.n})` : ''}` : '';
  console.log(`| ${n} | ${m} | ${cc(g(sc, 'memory'))} | ${cc(cr(s1))} | ${cc(cr(s4))} | ${cc(g(sc, 'sqlite-point-reads'))} | ${cc(g(sc, 'sqlite-rollup-pushdown'))} |`);
}
