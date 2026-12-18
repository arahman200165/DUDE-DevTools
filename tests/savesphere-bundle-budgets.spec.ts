import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The 32-SS4 bundle budgets (Milestone 996, PD-237, PD-238) and the 32-SS5 Track A areas (Milestone 1014): `scripts/check-savesphere-bundle-budgets.mjs` is the gate (a postbuild step); this spec
 * proves its judgement on synthetic build stats (a canvas, PDF, ink, formula-engine, query-evaluator, Yjs or Tiptap module in the entry closure fails; a lazy chunk over its ceiling, missing, in the prefetch group or in no group fails), pins its WebView ceilings
 * to the ones the bundle specs hold, and, when a production build exists, runs it on the real output and on the three Android WebView bundles.
 */
const ROOT = path.resolve(__dirname, '..');
interface Module {
  FORBIDDEN_INITIAL: RegExp;
  LAZY_CHUNKS: Array<{ id: string; marker: string; ceiling: number }>;
  WEBVIEW_BUNDLES: Array<{ id: string; file: string; rawCeiling: number; gzipCeiling: number; spec: string }>;
  initialClosure(outputs: Outputs): { entry: string; files: Set<string> };
  evaluateWebBuild(stats: { outputs: Outputs }, ngsw: Ngsw): { problems: string[]; initialJsBytes: number; initialFiles: number; lazy: Array<{ id: string; bytes: number }> };
  evaluateWebviewBundles(root?: string): { problems: string[]; sizes: Array<{ id: string; raw: number; gzip: number }> };
}
type Outputs = Record<string, { bytes: number; inputs: Record<string, unknown>; imports: Array<{ path: string; kind: string }> }>;
interface Ngsw { assetGroups: Array<{ name: string; installMode: string; urls: string[] }> }
const load = async (): Promise<Module> => (await import(pathToFileURL(path.join(ROOT, 'scripts/check-savesphere-bundle-budgets.mjs')).href)) as Module;

/** A tiny build: an entry that statically imports one shared chunk, and one lazy chunk per budget named in the script. */
async function fakeBuild(mutate?: (outputs: Outputs, ngsw: Ngsw) => void): Promise<{ stats: { outputs: Outputs }; ngsw: Ngsw }> {
  const { LAZY_CHUNKS } = await load();
  const outputs: Outputs = {
    'main-AAAA.js': { bytes: 1000, inputs: { 'apps/web/src/main.ts': {} }, imports: [{ path: 'chunk-shared.js', kind: 'import-statement' }, ...LAZY_CHUNKS.map((_, i) => ({ path: `chunk-lazy${i}.js`, kind: 'dynamic-import' }))] },
    'chunk-shared.js': { bytes: 500, inputs: { 'apps/web/src/app/shell/shell.ts': {} }, imports: [] },
  };
  LAZY_CHUNKS.forEach((spec, i) => { outputs[`chunk-lazy${i}.js`] = { bytes: Math.floor(spec.ceiling / 2), inputs: { [spec.marker]: {} }, imports: [] }; });
  const ngsw: Ngsw = {
    assetGroups: [
      { name: 'app', installMode: 'prefetch', urls: ['/index.csr.html', '/main-AAAA.js', '/styles-BBBB.css', '/manifest.webmanifest'] },
      { name: 'tool-chunks', installMode: 'lazy', urls: ['/chunk-shared.js', ...LAZY_CHUNKS.map((_, i) => `/chunk-lazy${i}.js`)] },
    ],
  };
  const stats = { outputs };
  mutate?.(outputs, ngsw);
  return { stats, ngsw };
}

describe('the web chunk budgets judge a build', () => {
  it('accepts a build whose lazy chunks are lazy, under their ceilings and in a lazy group', async () => {
    const { evaluateWebBuild, LAZY_CHUNKS } = await load();
    const { stats, ngsw } = await fakeBuild();
    const result = evaluateWebBuild(stats, ngsw);
    expect(result.problems).toEqual([]);
    expect(result.initialFiles).toBe(2);
    expect(result.initialJsBytes).toBe(1500);
    expect(result.lazy).toHaveLength(LAZY_CHUNKS.length);
  });

  it('names the lazy chunks of the SS4 features (canvas, PDF, ink), of the Track A areas (formula engine, query validator, types, properties, views, searches) and of the Track B, C and D areas (Milestone 1046)', async () => {
    const { LAZY_CHUNKS } = await load();
    expect(LAZY_CHUNKS.map((c) => c.id).sort()).toEqual([
      'agenda-page', 'ai-processing', 'ai-settings', 'ask-item-panel', 'ask-page', 'canvas-engine', 'canvas-page', 'canvas-text-editor', 'desktop-purge', 'desktop-vault', 'formula-engine', 'graph-canvas', 'graph-page',
      'ink-engine', 'ink-store', 'journal-page', 'notification-settings', 'pdf-page', 'pdf-reader', 'pdfjs-library', 'pdfjs-worker', 'properties-area', 'purge-panel', 'query-validate', 'related-panel',
      'reminders-page', 'resurfaced-page', 'resurfaced-panel', 'review-page', 'searches-area', 'summary-panel', 'types-area', 'views-area',
    ]);
  });

  it('every marker names a module, every ceiling is positive and ids are unique', async () => {
    const { LAZY_CHUNKS } = await load();
    expect(new Set(LAZY_CHUNKS.map((c) => c.id)).size).toBe(LAZY_CHUNKS.length);
    for (const c of LAZY_CHUNKS) {
      expect(c.marker, c.id).toMatch(/\.(ts|js|mjs)$/);
      expect(c.ceiling, c.id).toBeGreaterThan(0);
    }
  });

  it.each([
    ['pdf.js', 'node_modules/pdfjs-dist/legacy/build/pdf.mjs'],
    ['the canvas engine', 'packages/savesphere-canvas/dist/engine/viewport.js'],
    ['the ink engine', 'packages/savesphere-ink/dist/hit-test.js'],
    ['the PDF layer', 'packages/savesphere-pdf/dist/viewer/coordinates.js'],
    ['Yjs', 'node_modules/yjs/dist/yjs.mjs'],
    ['Tiptap', 'node_modules/@tiptap/core/dist/index.js'],
    ['the editor package', 'packages/savesphere-editor/dist/index.js'],
    ['the formula engine (interpreter)', 'packages/savesphere-formula/dist/interpreter.js'],
    ['the formula engine (schema)', 'packages/savesphere-formula/dist/schema.js'],
    ['the query evaluator', 'packages/savesphere/dist/query-eval.js'],
    ['the query SQL compiler', 'packages/savesphere/dist/query-sql.js'],
    ['the query validator', 'packages/savesphere/dist/query-validate.js'],
    ['the query model', 'packages/savesphere/dist/query-model.js'],
    ['the query pruner', 'packages/savesphere/dist/query-prune.js'],
  ])('fails when %s is in the entry closure', async (_name, input) => {
    const { evaluateWebBuild } = await load();
    const { stats, ngsw } = await fakeBuild((o) => { o['chunk-shared.js']!.inputs[input] = {}; });
    expect(evaluateWebBuild(stats, ngsw).problems.join('\n')).toContain('must load lazily');
  });

  it.each([
    ['ids', 'packages/savesphere/dist/ids.js'],
    ['limits', 'packages/savesphere/dist/limits.js'],
    ['the structure models', 'packages/savesphere/dist/structure.js'],
    ['the item model', 'packages/savesphere/dist/item.js'],
  ])('does not forbid %s of the portable core in the entry closure (the shell imports its barrel)', async (_name, input) => {
    const { evaluateWebBuild } = await load();
    const { stats, ngsw } = await fakeBuild((o) => { o['chunk-shared.js']!.inputs[input] = {}; });
    expect(evaluateWebBuild(stats, ngsw).problems).toEqual([]);
  });

  it.each(['formula-engine', 'query-validate', 'types-area', 'properties-area', 'views-area', 'searches-area'])('fails when the Track A chunk %s is over its ceiling, in the entry closure or missing', async (id) => {
    const { evaluateWebBuild, LAZY_CHUNKS } = await load();
    const index = LAZY_CHUNKS.findIndex((c) => c.id === id);
    expect(index).toBeGreaterThanOrEqual(0);
    const big = await fakeBuild((o) => { o[`chunk-lazy${index}.js`]!.bytes = LAZY_CHUNKS[index]!.ceiling + 1; });
    expect(evaluateWebBuild(big.stats, big.ngsw).problems.join('\n')).toContain(`lazy chunk ${id}`);
    expect(evaluateWebBuild(big.stats, big.ngsw).problems.join('\n')).toContain('over its');
    const asStatic = await fakeBuild((o) => { o['main-AAAA.js']!.imports.push({ path: `chunk-lazy${index}.js`, kind: 'import-statement' }); });
    expect(evaluateWebBuild(asStatic.stats, asStatic.ngsw).problems.join('\n')).toContain(`lazy chunk ${id}`);
    const missing = await fakeBuild((o) => { delete o[`chunk-lazy${index}.js`]; });
    expect(evaluateWebBuild(missing.stats, missing.ngsw).problems.join('\n')).toContain(`lazy chunk ${id}: expected exactly one output`);
  });

  it('fails when a lazy chunk becomes a static import of the entry, is over its ceiling, is missing, or sits outside a lazy group', async () => {
    const { evaluateWebBuild, LAZY_CHUNKS } = await load();
    const asStatic = await fakeBuild((o) => { o['main-AAAA.js']!.imports.push({ path: 'chunk-lazy0.js', kind: 'import-statement' }); });
    expect(evaluateWebBuild(asStatic.stats, asStatic.ngsw).problems.join('\n')).toContain('is in the initial closure');
    const big = await fakeBuild((o) => { o['chunk-lazy3.js']!.bytes = LAZY_CHUNKS[3]!.ceiling + 1; });
    expect(evaluateWebBuild(big.stats, big.ngsw).problems.join('\n')).toContain('over its');
    const missing = await fakeBuild((o) => { delete o['chunk-lazy5.js']; });
    expect(evaluateWebBuild(missing.stats, missing.ngsw).problems.join('\n')).toContain('found 0');
    const prefetched = await fakeBuild((_o, n) => { n.assetGroups[0]!.urls.push('/chunk-lazy2.js'); n.assetGroups[1]!.urls = n.assetGroups[1]!.urls.filter((u) => u !== '/chunk-lazy2.js'); });
    const problems = evaluateWebBuild(prefetched.stats, prefetched.ngsw).problems.join('\n');
    expect(problems).toContain('is in the prefetch group app');
    expect(problems).toContain('the prefetched app group holds /chunk-lazy2.js');
    const ungrouped = await fakeBuild((_o, n) => { n.assetGroups[1]!.urls = n.assetGroups[1]!.urls.filter((u) => u !== '/chunk-lazy1.js'); });
    expect(evaluateWebBuild(ungrouped.stats, ungrouped.ngsw).problems.join('\n')).toContain('is in no ngsw asset group');
  });
});

describe('the Android WebView ceilings are the ones the bundle specs hold', () => {
  it.each(['note', 'pdf', 'canvas'])('%s: the script and the bundle spec state the same raw and gzip ceilings', async (id) => {
    const { WEBVIEW_BUNDLES } = await load();
    const bundle = WEBVIEW_BUNDLES.find((b) => b.id === id)!;
    const text = readFileSync(path.join(ROOT, bundle.spec), 'utf8');
    const read = (name: string): number => { const m = new RegExp(`const ${name} = ([0-9.]+) \\* 1024 \\* 1024;`).exec(text); expect(m, `${bundle.spec} ${name}`).not.toBeNull(); return Number(m![1]) * 1024 * 1024; };
    expect(read('RAW_BUDGET_BYTES')).toBe(bundle.rawCeiling);
    expect(read('GZIP_BUDGET_BYTES')).toBe(bundle.gzipCeiling);
  });

  it('the bundles on disk are within them (the committed assets; `check:*webview` keeps them fresh)', async () => {
    const { evaluateWebviewBundles } = await load();
    const result = evaluateWebviewBundles();
    expect(result.problems).toEqual([]);
    expect(result.sizes.map((s) => s.id)).toEqual(['note', 'pdf', 'canvas']);
  });
});

const BUILD = path.join(ROOT, 'dist/dude-devtools');
// Skipped, with this title, when dist is absent: it needs `npm run build` (the script prints "skipping the web chunk budgets" in the same case).
describe.skipIf(!existsSync(path.join(BUILD, 'browser-stats.json')) || !existsSync(path.join(BUILD, 'browser/ngsw.json')))('the production build on disk (skipped without dist: needs `npm run build`)', () => {
  it('has no ink, PDF, canvas, formula, query, Yjs or Tiptap module in its entry closure, and every lazy chunk (SS4 and Track A) is lazy, under its ceiling and in a lazy group', async () => {
    const { evaluateWebBuild, LAZY_CHUNKS } = await load();
    const stats = JSON.parse(readFileSync(path.join(BUILD, 'browser-stats.json'), 'utf8')) as { outputs: Outputs };
    const ngsw = JSON.parse(readFileSync(path.join(BUILD, 'browser/ngsw.json'), 'utf8')) as Ngsw;
    const result = evaluateWebBuild(stats, ngsw);
    expect(result.problems).toEqual([]);
    expect(result.lazy).toHaveLength(LAZY_CHUNKS.length);
    // The entry closure plus the stylesheet is the "initial total" angular.json holds (1.5 MB warning, 1.6 MB error; the Milestone 996 build: 1.39 MB); keep the JavaScript under the warning.
    expect(result.initialJsBytes).toBeLessThan(1.5 * 1000 * 1000);
  });
});
