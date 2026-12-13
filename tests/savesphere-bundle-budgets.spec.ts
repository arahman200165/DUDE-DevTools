import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The 32-SS4 bundle budgets (Milestone 996, PD-237, PD-238): `scripts/check-savesphere-bundle-budgets.mjs` is the gate (a postbuild step); this spec proves its judgement on synthetic build
 * stats (a canvas, PDF, ink, Yjs or Tiptap module in the entry closure fails; a lazy chunk over its ceiling, missing, in the prefetch group or in no group fails), pins its WebView ceilings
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

  it('names the nine lazy chunks of the three features: canvas (page, engine, text editor), PDF (reader, page, pdf.js library and worker) and ink (engine, store)', async () => {
    const { LAZY_CHUNKS } = await load();
    expect(LAZY_CHUNKS.map((c) => c.id).sort()).toEqual(['canvas-engine', 'canvas-page', 'canvas-text-editor', 'ink-engine', 'ink-store', 'pdf-page', 'pdf-reader', 'pdfjs-library', 'pdfjs-worker']);
  });

  it.each([
    ['pdf.js', 'node_modules/pdfjs-dist/legacy/build/pdf.mjs'],
    ['the canvas engine', 'packages/savesphere-canvas/dist/engine/viewport.js'],
    ['the ink engine', 'packages/savesphere-ink/dist/hit-test.js'],
    ['the PDF layer', 'packages/savesphere-pdf/dist/viewer/coordinates.js'],
    ['Yjs', 'node_modules/yjs/dist/yjs.mjs'],
    ['Tiptap', 'node_modules/@tiptap/core/dist/index.js'],
    ['the editor package', 'packages/savesphere-editor/dist/index.js'],
  ])('fails when %s is in the entry closure', async (_name, input) => {
    const { evaluateWebBuild } = await load();
    const { stats, ngsw } = await fakeBuild((o) => { o['chunk-shared.js']!.inputs[input] = {}; });
    expect(evaluateWebBuild(stats, ngsw).problems.join('\n')).toContain('must load lazily');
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
describe.skipIf(!existsSync(path.join(BUILD, 'browser-stats.json')) || !existsSync(path.join(BUILD, 'browser/ngsw.json')))('the production build on disk (after `npm run build`)', () => {
  it('has no ink, PDF, canvas, Yjs or Tiptap module in its entry closure, and every lazy chunk is lazy, under its ceiling and in a lazy group', async () => {
    const { evaluateWebBuild, LAZY_CHUNKS } = await load();
    const stats = JSON.parse(readFileSync(path.join(BUILD, 'browser-stats.json'), 'utf8')) as { outputs: Outputs };
    const ngsw = JSON.parse(readFileSync(path.join(BUILD, 'browser/ngsw.json'), 'utf8')) as Ngsw;
    const result = evaluateWebBuild(stats, ngsw);
    expect(result.problems).toEqual([]);
    expect(result.lazy).toHaveLength(LAZY_CHUNKS.length);
    // The entry closure plus the stylesheet is the "initial total" angular.json holds under 1.5 MB (the Milestone 996 build: 1.39 MB).
    expect(result.initialJsBytes).toBeLessThan(1.5 * 1000 * 1000);
  });
});
