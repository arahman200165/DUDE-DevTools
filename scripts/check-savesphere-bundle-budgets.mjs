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
// Usage: node scripts/check-savesphere-bundle-budgets.mjs [distDir]   (a postbuild step; also imported by tests/savesphere-bundle-budgets.spec.ts)

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const ROOT = path.resolve(import.meta.dirname, '..');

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

/** @returns {{ problems: string[], initialJsBytes: number, initialFiles: number, lazy: Array<{ id: string, file: string, bytes: number, ceiling: number }> }} */
export function evaluateWebBuild(stats, ngsw) {
  const outputs = stats.outputs;
  const problems = [];
  const { files } = initialClosure(outputs);
  let initialJsBytes = 0;
  for (const key of files) {
    initialJsBytes += outputs[key].bytes;
    for (const input of Object.keys(outputs[key].inputs ?? {})) {
      if (FORBIDDEN_INITIAL.test(input)) problems.push(`the initial closure (${key}) holds ${input}: ink, PDF, canvas, formula and query code must load lazily`);
    }
  }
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
  return { problems, initialJsBytes, initialFiles: files.size, lazy };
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
    console.log(`SaveSphere web chunks: the entry closure is ${web.initialFiles} files, ${kb(web.initialJsBytes)} of JavaScript, with no ink, PDF, canvas, formula, query, Yjs or Tiptap module.`);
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
