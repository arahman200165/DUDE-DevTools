// The 32-SS4 bundle budgets (Milestone 996, PD-237, PD-238 row "The initial web bundle budget (PD-203)"): ink, PDF and canvas code is LAZY. 32-SS5 Track A
// (Milestone 1014) adds the structure areas: the formula engine, the query validator and evaluator, and the types, properties, views and searches components.
//
// (a) Web: from the production build's `browser-stats.json` (angular.json `statsJson`) it computes the static-import closure of the entry
//     chunk (everything the page loads before it is interactive) and fails if that closure holds a module of pdf.js, the PDF layer, the ink
//     engine, the canvas engine, the editor package, Yjs, Tiptap, lib0 or rbush, or (Track A) a module of the formula engine
//     (`packages/savesphere-formula/dist/`) or the portable query model, validator, evaluator, SQL compiler or pruner (`packages/savesphere/dist/query-*.js`); it fails if a named lazy chunk is missing (a parser that
//     read nothing would pass everything), is over its ceiling, or is not in a LAZY ngsw asset group; and it fails if the `app` (prefetch)
//     group holds anything but the shell. The initial total itself is held by angular.json (1.5 MB warning, 1.6 MB error) and the prefetch
//     total by check-cache-budget.mjs (1600 kB).
// (b) Android: the three self-contained WebView bundles (note, PDF, canvas) in apps/mobile/assets, raw and gzip, against the ceilings the
//     packages/savesphere-editor bundle specs hold (the specs keep the same numbers; a test here compares them).
//
// 32-SS5 Track D (Milestone 1046, PD-262) adds the per-chunk ceilings of the Track B, C and D lazy areas (the Ask page and item panel, summaries, related
// items, resurfacing, the notification and email digest settings, the AI settings and processing pages, the graph, the review session, the agenda, the
// journal, reminders, the desktop vault page and the purge panel) and the INITIAL ceiling of PD-262: the entry closure plus the stylesheet may not exceed
// the Milestone 1000 baseline plus 40 kB, both recorded in `scripts/savesphere-bundle-baseline.json` (with the last measured figures).
//
// Usage: node scripts/check-savesphere-bundle-budgets.mjs [distDir]   (a postbuild step; also imported by tests/savesphere-bundle-budgets.spec.ts)

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const ROOT = path.resolve(import.meta.dirname, '..');

/** The PD-262 initial baseline, its growth ceiling and the last measurement (a checked-in file: a ceiling is never raised silently). */
export const BASELINE_FILE = 'scripts/savesphere-bundle-baseline.json';
export const BASELINE = JSON.parse(readFileSync(path.join(ROOT, BASELINE_FILE), 'utf8'));

/**
 * Modules that must never be in the static closure of the entry chunk. The Track A part names only the query modules of `packages/savesphere/dist/`
 * (not the whole package: the shell entry legitimately imports its barrel for ids, limits, tag and mirror helpers, and esbuild keeps only the modules
 * whose values are used), plus the whole formula engine package, which only the lazy structure areas import.
 */
export const FORBIDDEN_INITIAL = /node_modules\/(pdfjs-dist|yjs|lib0|rbush|@tiptap|tiptap-markdown|y-protocols)\/|packages\/savesphere-(canvas|pdf|ink|editor|doc|formula)\/dist\/|packages\/savesphere\/dist\/query-(model|validate|eval|sql|prune)\.js/;

/**
 * The lazy chunks, found by a module each must hold. The SS4 ceilings are about 1.35x the Milestone 996 measurement (raw bytes of the chunk), so a
 * real growth fails while a small change does not. `marker` is a substring of an input path of the build's metafile.
 */
export const LAZY_CHUNKS = [
  { id: 'canvas-page', marker: 'shell/savesphere/canvas/savesphere-canvas-page.ts', ceiling: 16_000 },
  { id: 'canvas-engine', marker: 'shell/savesphere/canvas/savesphere-canvas-view.ts', ceiling: 130_000 },
  { id: 'canvas-text-editor', marker: 'packages/savesphere-editor/dist/canvas-text-editor.js', ceiling: 4_000 },
  { id: 'pdf-reader', marker: 'shell/savesphere/savesphere-pdf-reader/savesphere-pdf-reader.ts', ceiling: 180_000 },
  { id: 'pdf-page', marker: 'shell/savesphere/savesphere-pdf-page/savesphere-pdf-page.ts', ceiling: 24_000 },
  { id: 'pdfjs-library', marker: 'node_modules/pdfjs-dist/legacy/build/pdf.mjs', ceiling: 680_000 },
  { id: 'pdfjs-worker', marker: 'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs', ceiling: 1_700_000 },
  { id: 'ink-engine', marker: 'packages/savesphere-ink/dist/hit-test.js', ceiling: 180_000 },
  { id: 'ink-store', marker: 'packages/savesphere-ink/dist/store.js', ceiling: 12_000 },
  // 32-SS5 Track A (Milestone 1014). The ceilings were measured at Milestone 1014 (the real production build; raw bytes of each chunk) and are about 1.35x
  // the measurement, like Milestone 996, with a 60 kB floor for the small chunks: formula-engine 54.7 kB, query-validate 15.0, types-area 53.8, properties-area
  // 13.6, views-area 157.4, searches-area 12.4. Each marker is a module of the lazy chunk: the formula engine and the query validator are reached only from
  // lazy code (`evaluateQuery` is not imported by the web at all, so `query-eval.js` has no chunk and cannot be a marker). The four components are `@defer`
  // blocks of the lazy list and detail routes, so each is its own chunk.
  { id: 'formula-engine', marker: 'packages/savesphere-formula/dist/interpreter.js', ceiling: 74_000 },
  { id: 'query-validate', marker: 'packages/savesphere/dist/query-validate.js', ceiling: 60_000 },
  { id: 'types-area', marker: 'shell/savesphere/types/savesphere-types-page/savesphere-types-page.ts', ceiling: 73_000 },
  { id: 'properties-area', marker: 'shell/savesphere/properties/savesphere-property-panel/savesphere-property-panel.ts', ceiling: 60_000 },
  { id: 'views-area', marker: 'shell/savesphere/views/savesphere-views-page/savesphere-views-page.ts', ceiling: 213_000 },
  { id: 'searches-area', marker: 'shell/savesphere/searches/savesphere-searches-panel/savesphere-searches-panel.ts', ceiling: 60_000 },
  // 32-SS5 Tracks B, C and D (Milestone 1046). Measured on the real Pages production build of 2026-12-18 (raw bytes of the chunk); each ceiling is the measurement
  // plus 10 % rounded up to 500 bytes, set at the first measurement and never raised silently (PD-262). Several components that share one importer share one chunk
  // (the resurfaced page holds the settings form, the notification settings hold the email digest); a marker names one module of the chunk. Measured: ask-page 9,440,
  // ask-item-panel 3,706, summary-panel 15,656, related-panel 5,193, resurfaced-page 5,982, resurfaced-panel 2,713, notification-settings 34,507, ai-settings 70,658,
  // graph-page 15,392, graph-canvas 46,390, review-page 26,516, ai-processing 16,846, desktop-vault 17,565, purge-panel 92,569, desktop-purge 1,776, agenda-page 18,215,
  // journal-page 24,033, reminders-page 5,116.
  { id: 'ask-page', marker: 'shell/savesphere/ask/savesphere-ask-page.ts', ceiling: 10_500 },
  { id: 'ask-item-panel', marker: 'shell/savesphere/ask/savesphere-ask-item-panel.ts', ceiling: 4_500 },
  { id: 'summary-panel', marker: 'shell/savesphere/summaries/savesphere-summary-panel.ts', ceiling: 17_500 },
  { id: 'related-panel', marker: 'shell/savesphere/summaries/savesphere-related-panel.ts', ceiling: 6_000 },
  { id: 'resurfaced-page', marker: 'shell/savesphere/resurface/savesphere-resurfaced-page.ts', ceiling: 7_000 },
  { id: 'resurfaced-panel', marker: 'shell/savesphere/resurface/savesphere-resurfaced-panel.ts', ceiling: 3_000 },
  { id: 'notification-settings', marker: 'shell/savesphere/notify/savesphere-notification-settings.ts', ceiling: 38_000 },
  { id: 'ai-settings', marker: 'shell/savesphere/ai-settings/savesphere-ai-settings-page.ts', ceiling: 78_000 },
  { id: 'graph-page', marker: 'shell/savesphere/graph/savesphere-graph-page/savesphere-graph-page.ts', ceiling: 17_000 },
  { id: 'graph-canvas', marker: 'shell/savesphere/graph/graph-canvas.ts', ceiling: 51_500 },
  { id: 'review-page', marker: 'shell/savesphere/review/savesphere-review-page/savesphere-review-page.ts', ceiling: 29_500 },
  { id: 'ai-processing', marker: 'shell/savesphere/ai-processing/savesphere-ai-processing-page.ts', ceiling: 19_000 },
  { id: 'desktop-vault', marker: 'shell/savesphere/desktop-vault/desktop-vault-page.ts', ceiling: 19_500 },
  { id: 'purge-panel', marker: 'shell/savesphere/savesphere-purge-panel/savesphere-purge-panel.ts', ceiling: 102_000 },
  { id: 'desktop-purge', marker: 'core/savesphere/desktop-purge.ts', ceiling: 2_000 },
  { id: 'agenda-page', marker: 'shell/savesphere/tasks/savesphere-agenda-page/savesphere-agenda-page.ts', ceiling: 20_500 },
  { id: 'journal-page', marker: 'shell/savesphere/journal/savesphere-journal-page/savesphere-journal-page.ts', ceiling: 26_500 },
  { id: 'reminders-page', marker: 'shell/savesphere/reminders/savesphere-reminders-page/savesphere-reminders-page.ts', ceiling: 6_000 },
];

/** The Android WebView bundles (Milestones 861, 979, 994): the SAME ceilings as `packages/savesphere-editor/src/*-webview-bundle.spec.ts`. */
const MIB = 1024 * 1024;
export const WEBVIEW_BUNDLES = [
  { id: 'note', file: 'apps/mobile/assets/savesphere-editor/index.html', rawCeiling: 1.4 * MIB, gzipCeiling: 0.65 * MIB, spec: 'packages/savesphere-editor/src/webview-bundle.spec.ts' },
  { id: 'pdf', file: 'apps/mobile/assets/savesphere-pdf/index.html', rawCeiling: 3 * MIB, gzipCeiling: 1 * MIB, spec: 'packages/savesphere-editor/src/pdf-webview-bundle.spec.ts' },
  { id: 'canvas', file: 'apps/mobile/assets/savesphere-canvas/index.html', rawCeiling: 1.0 * MIB, gzipCeiling: 0.4 * MIB, spec: 'packages/savesphere-editor/src/canvas-webview-bundle.spec.ts' },
];

/** The assets the `app` (prefetch) group may hold: the shell, never a lazy chunk. */
const APP_GROUP_ALLOWED = /^\/(favicon\.ico|favicon\.svg|index\.csr\.html|main-[A-Za-z0-9_-]+\.js|manifest(\.hub)?\.webmanifest|offline-map\.json|styles-[A-Za-z0-9_-]+\.css)$/;

/** The static-import closure of the entry chunk. */
export function initialClosure(outputs) {
  const entry = Object.keys(outputs).find((k) => /^main-[A-Za-z0-9_-]+\.js$/.test(k.split('/').pop()));
  if (!entry) throw new Error('no main-*.js output in the build stats');
  const seen = new Set();
  const queue = [entry];
  while (queue.length) {
    const key = queue.pop();
    if (seen.has(key)) continue;
    seen.add(key);
    for (const imp of outputs[key].imports ?? []) if (imp.kind === 'import-statement' && outputs[imp.path]) queue.push(imp.path);
  }
  return { entry, files: seen };
}

/** @returns {{ problems: string[], initialJsBytes: number, initialCssBytes: number, initialTotalBytes: number, initialFiles: number, lazy: Array<{ id: string, file: string, bytes: number, ceiling: number }> }} */
export function evaluateWebBuild(stats, ngsw) {
  const outputs = stats.outputs;
  const problems = [];
  const { files } = initialClosure(outputs);
  let initialJsBytes = 0;
  let initialCssBytes = 0;
  for (const [key, out] of Object.entries(outputs)) if (/^styles-[A-Za-z0-9_-]+\.css$/.test(key.split('/').pop())) initialCssBytes += out.bytes;
  for (const key of files) {
    initialJsBytes += outputs[key].bytes;
    for (const input of Object.keys(outputs[key].inputs ?? {})) {
      if (FORBIDDEN_INITIAL.test(input)) problems.push(`the initial closure (${key}) holds ${input}: ink, PDF, canvas, formula and query code must load lazily`);
    }
  }
  // PD-262: the initial total (entry closure plus stylesheet) stays within the baseline plus the growth ceiling.
  const initialTotalBytes = initialJsBytes + initialCssBytes;
  if (initialTotalBytes > BASELINE.ceilingBytes) problems.push(`the initial total is ${initialTotalBytes} bytes, over the PD-262 ceiling of ${BASELINE.ceilingBytes} (the ${BASELINE.baselineInitialBytes} baseline plus ${BASELINE.growthCeilingBytes})`);
  const lazy = [];
  for (const spec of LAZY_CHUNKS) {
    const hits = Object.entries(outputs).filter(([k, v]) => k.endsWith('.js') && Object.keys(v.inputs ?? {}).some((i) => i.replaceAll('\\', '/').includes(spec.marker)));
    if (hits.length !== 1) { problems.push(`lazy chunk ${spec.id}: expected exactly one output holding ${spec.marker}, found ${hits.length}`); continue; }
    const [file, out] = hits[0];
    lazy.push({ id: spec.id, file, bytes: out.bytes, ceiling: spec.ceiling });
    if (files.has(file)) problems.push(`lazy chunk ${spec.id} (${file}) is in the initial closure`);
    if (out.bytes > spec.ceiling) problems.push(`lazy chunk ${spec.id} (${file}) is ${out.bytes} bytes, over its ${spec.ceiling} ceiling`);
    const group = (ngsw.assetGroups ?? []).find((g) => g.urls.includes(`/${file}`));
    if (!group) problems.push(`lazy chunk ${spec.id} (${file}) is in no ngsw asset group (it would not work offline)`);
    else if (group.installMode !== 'lazy') problems.push(`lazy chunk ${spec.id} (${file}) is in the ${group.installMode} group ${group.name}`);
  }
  const app = (ngsw.assetGroups ?? []).find((g) => g.name === 'app');
  if (!app) problems.push('the ngsw `app` asset group is missing');
  else for (const url of app.urls) if (!APP_GROUP_ALLOWED.test(url)) problems.push(`the prefetched app group holds ${url}`);
  return { problems, initialJsBytes, initialCssBytes, initialTotalBytes, initialFiles: files.size, lazy };
}

/** Raw and gzip sizes of the three WebView bundles (a bundle that does not exist is a problem). */
export function evaluateWebviewBundles(root = ROOT) {
  const problems = [];
  const sizes = [];
  for (const b of WEBVIEW_BUNDLES) {
    const file = path.join(root, b.file);
    if (!existsSync(file)) { problems.push(`${b.id} WebView bundle ${b.file} is missing`); continue; }
    const bytes = readFileSync(file);
    const raw = bytes.length;
    const gzip = gzipSync(bytes, { level: 9 }).length;
    sizes.push({ id: b.id, raw, gzip, rawCeiling: b.rawCeiling, gzipCeiling: b.gzipCeiling });
    if (raw >= b.rawCeiling) problems.push(`${b.id} WebView bundle is ${raw} bytes raw, over ${b.rawCeiling}`);
    if (gzip >= b.gzipCeiling) problems.push(`${b.id} WebView bundle is ${gzip} bytes gzip, over ${b.gzipCeiling}`);
  }
  return { problems, sizes };
}

const kb = (n) => `${(n / 1000).toFixed(1)} kB`;

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const dist = path.resolve(ROOT, process.argv[2] ?? 'dist/dude-devtools');
  const statsFile = path.join(dist, 'browser-stats.json');
  const ngswFile = path.join(dist, 'browser', 'ngsw.json');
  if (!existsSync(statsFile) || !existsSync(ngswFile)) {
    console.log(`No ${path.relative(ROOT, statsFile)} or ngsw.json (a build without statsJson or a service worker): skipping the web chunk budgets.`);
  }
  const problems = [];
  if (existsSync(statsFile) && existsSync(ngswFile)) {
    const web = evaluateWebBuild(JSON.parse(readFileSync(statsFile, 'utf8')), JSON.parse(readFileSync(ngswFile, 'utf8')));
    console.log(`SaveSphere web chunks: the entry closure is ${web.initialFiles} files, ${kb(web.initialJsBytes)} of JavaScript, with no ink, PDF, canvas, formula, query, Yjs or Tiptap module; the initial total with the stylesheet is ${kb(web.initialTotalBytes)} (PD-262 ceiling ${kb(BASELINE.ceilingBytes)}).`);
    for (const l of web.lazy) console.log(`  lazy ${l.id.padEnd(20)} ${l.file.padEnd(24)} ${kb(l.bytes).padStart(10)} (ceiling ${kb(l.ceiling)})`);
    problems.push(...web.problems);
  }
  const wv = evaluateWebviewBundles();
  for (const s of wv.sizes) console.log(`  Android WebView ${s.id.padEnd(7)} raw ${kb(s.raw).padStart(10)} (ceiling ${kb(s.rawCeiling)}), gzip ${kb(s.gzip).padStart(10)} (ceiling ${kb(s.gzipCeiling)})`);
  problems.push(...wv.problems);
  if (problems.length) {
    console.error(`\nERROR: ${problems.length} SaveSphere bundle budget problem(s):\n${problems.map((p) => `  ${p}`).join('\n')}`);
    process.exit(1);
  }
}
