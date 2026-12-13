// node bench/summarize.mjs out/node-compile-page.json [out/node-scan.json ...] : prints the markdown tables used in RESULTS.md
import { readFileSync } from 'node:fs';
for (const f of process.argv.slice(2)) {
  const j = JSON.parse(readFileSync(f, 'utf8'));
  console.log(`\n### ${f}  (${j.when}; ${j.host?.cpu ?? j.browser ?? ''}${j.throttle ? ', CPU throttle ' + j.throttle + 'x' : ''})`);
  if (j.compile) console.log(`compile: p50 ${j.compile.ms.p50} ms, p95 ${j.compile.ms.p95} ms (n=${j.compile.ms.n})`);
  const pages = j.page ?? j.pages;
  if (pages) {
    console.log('\n| Case | Source | Memo | p50 ms | p95 ms | n | steps (page) | max steps (cell) | error cells |\n|---|---|---|---|---|---|---|---|---|');
    for (const r of pages) console.log(`| ${r.case} | ${r.source ?? 'memory'} | ${r.memo} | ${r.ms.p50} | ${r.ms.p95} | ${r.ms.n} | ${r.stepsTotal ?? ''} | ${r.maxStepsOneCell ?? ''} | ${r.errorCells} |`);
  }
  const scans = j.scan;
  if (scans) {
    console.log('\n| Scan | Source | Memo | p50 ms | p95 ms | n | errors | matches |\n|---|---|---|---|---|---|---|---|');
    for (const r of scans) console.log(`| ${r.case} | ${r.source} | ${r.memo} | ${r.ms.p50} | ${r.ms.p95} | ${r.ms.n} | ${r.errors} | ${r.matches ?? r.matchesAbove20 ?? ''} |`);
  }
  if (j.mat) console.log(JSON.stringify(j.mat, null, 1));
  if (j.init) console.log('init', JSON.stringify(j.init));
}
