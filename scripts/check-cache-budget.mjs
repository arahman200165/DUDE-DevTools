// Measures the offline Cache Storage footprint the Angular service worker will actually
// populate, broken down by asset group (DUDE_PRD.md §21 Phase 22 Item 8) — the CLI's
// angular.json budgets only cover individual build artifacts, never the aggregate PWA cache,
// so a large WASM/vendor addition (pyodide, sql.js, xmllint-wasm) could grow the offline
// footprint substantially without ever tripping a bundle budget.
//
// Enforces a hard limit only on the "app" group (installMode: prefetch — downloaded on
// every first visit before the page is even interactive); every lazy group is reported for
// visibility, not capped, since large-but-lazy WASM runtimes are a deliberate, already-lazy
// design choice (ngsw-config.json), not something that should fail a build.
//
// Usage: node scripts/check-cache-budget.mjs [distDir] (run as a postbuild step)

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BROWSER_DIR = path.resolve(ROOT, process.argv[2] ?? 'dist/dude-devtools/browser');
const NGSW_PATH = path.join(BROWSER_DIR, 'ngsw.json');

// The one group this fails the build over: everything downloaded unconditionally before the
// app is even interactive. Measured totals are in the budget note below — the limit leaves headroom while still catching a real regression (e.g. an
// eager import accidentally pulling a heavy library into the prefetched shell).
const PREFETCH_GROUP_NAME = 'app';
// Milestone 999: raised from 800 kB to 1600 kB with the Angular 22.3 update. @angular/build 22.3 merges the shared initial chunks into `main`
// (main 295 kB -> 1.34 MB) where 22.2 left them as separate files outside this group. The unconditional first-visit download did not grow: the
// build's own initial total is 1.40 MB before and 1.43 MB after, and its estimated transfer size fell from 363 kB to 332 kB. This check counts
// raw bytes of the files in the group, so the number moved without the user-visible cost moving. The limit still catches an eager heavy import
// (the next such regression is hundreds of kB, not the 5% of headroom left here).
const PREFETCH_BUDGET_BYTES = 1600 * 1024;

function formatBytes(bytes) {
  return `${(bytes / 1024).toFixed(1)} kB`;
}

if (!statSync(NGSW_PATH, { throwIfNoEntry: false })) {
  // The electron build configuration sets serviceWorker: false (angular.json) — no ngsw.json
  // is generated there, and this check is meaningless for a build with no offline cache at all.
  console.log(`No ${path.relative(ROOT, NGSW_PATH)} found (service worker disabled for this build configuration) — skipping cache budget check.`);
  process.exit(0);
}

const ngsw = JSON.parse(readFileSync(NGSW_PATH, 'utf8'));
const indexUrl = ngsw.index; // e.g. "/index.csr.html" — baseHref is everything before the index file name
const basePrefix = indexUrl.replace(/index(?:\.csr)?\.html$/, '');

let prefetchTotal = 0;
let sawError = false;

console.log('Offline cache footprint by asset group:');
for (const group of ngsw.assetGroups ?? []) {
  let total = 0;
  for (const url of group.urls) {
    const relativePath = url.startsWith(basePrefix) ? url.slice(basePrefix.length) : url.replace(/^\//, '');
    const filePath = path.join(BROWSER_DIR, relativePath);
    total += statSync(filePath).size;
  }
  console.log(`  ${group.name.padEnd(16)} ${group.installMode.padEnd(8)} ${group.urls.length} files, ${formatBytes(total)}`);
  if (group.name === PREFETCH_GROUP_NAME) prefetchTotal = total;
}

console.log(`\nPrefetched ("${PREFETCH_GROUP_NAME}") total: ${formatBytes(prefetchTotal)} (budget: ${formatBytes(PREFETCH_BUDGET_BYTES)})`);

// Group coverage (Phase 26 Items 1-3 verification): every deployed file must belong to some asset
// group, or it silently breaks offline. template-renderer's ejs.min.js did exactly that until
// Milestone 483. Only the service worker's own files and the GitHub Pages 404.html and app/index.html fallbacks (copies of the client-rendered shell) and the crawler files sitemap.xml and robots.txt (fetched only by search engines, never by the app) are exempt.
const UNCACHED_ALLOWLIST = new Set(['404.html', 'app/index.html', 'CNAME', 'sitemap.xml', 'robots.txt', 'ngsw.json', 'ngsw-worker.js', 'safety-worker.js', 'worker-basic.min.js',
  // The Hub build's own worker wrapper and its pure logic (apps/hub/web-static, Milestone 844): the browser fetches them itself, never through ngsw.
  'hub-worker.js', 'hub-offline-logic.js', 'hub-share-target.js',
]);
// Prerendered SEO pages (the `pages` build configuration, outputMode static) are for crawlers and first paint only: the service worker answers
// every navigation with the client-rendered shell, never with these files, so they are deliberately outside every asset group.
const PRERENDERED_ROUTES_PATH = path.join(path.dirname(BROWSER_DIR), 'prerendered-routes.json');
const prerenderedPages = existsSync(PRERENDERED_ROUTES_PATH)
  ? Object.keys(JSON.parse(readFileSync(PRERENDERED_ROUTES_PATH, 'utf8')).routes ?? {}).map((route) => {
      const withSlash = route.endsWith('/') ? route : `${route}/`;
      return `${withSlash.startsWith(basePrefix) ? withSlash.slice(basePrefix.length) : withSlash.replace(/^\//, '')}index.html`;
    })
  : [];
for (const page of prerenderedPages) UNCACHED_ALLOWLIST.add(page);
const cachedUrls = new Set(
  (ngsw.assetGroups ?? []).flatMap((group) =>
    group.urls.map((url) => (url.startsWith(basePrefix) ? url.slice(basePrefix.length) : url.replace(/^\//, ''))),
  ),
);
const uncovered = readdirSync(BROWSER_DIR, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => path.relative(BROWSER_DIR, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
  .filter((file) => !cachedUrls.has(file) && !UNCACHED_ALLOWLIST.has(file));
if (uncovered.length > 0) {
  console.error(
    `\nERROR: ${uncovered.length} deployed file(s) belong to no ngsw-config.json asset group, so they won't work offline:\n` +
      uncovered.map((file) => `  ${file}`).join('\n') +
      '\nAdd them to a lazy group (optional runtimes) or the prefetched "app" group (shell-critical).',
  );
  sawError = true;
}

if (prefetchTotal > PREFETCH_BUDGET_BYTES) {
  console.error(
    `\nERROR: the "${PREFETCH_GROUP_NAME}" group (installMode: prefetch) exceeds its ${formatBytes(PREFETCH_BUDGET_BYTES)} budget by ${formatBytes(prefetchTotal - PREFETCH_BUDGET_BYTES)}.\n` +
      'This is the code/CSS downloaded on every first visit before the app is interactive — check ngsw-config.json\'s "app" group and angular.json\'s "initial" budget for what grew.',
  );
  sawError = true;
}

if (sawError) process.exit(1);
