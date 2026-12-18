import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The 32-SS5 bundle budget exit suite (Milestone 1046, PD-262, PD-265 "the bundle budgets"). It is STATIC: it reads `angular.json`, `package.json`, the checked-in baseline
 * (`scripts/savesphere-bundle-baseline.json`) and the per-chunk table of `scripts/check-savesphere-bundle-budgets.mjs`, and it needs no build, so it passes in the normal suite. What
 * measures a build is the budget script itself (the `postbuild` step), whose judgement `tests/savesphere-bundle-budgets.spec.ts` proves on synthetic stats and, when `dist` exists, on the
 * real output. This file pins what PD-262 states so that a number cannot move without a dated change here:
 *
 *  - the `angular.json` initial budget is the dated PD-262 value (1.5 MB warning, 1.6 MB error), and the other two production budgets are unchanged;
 *  - the initial CEILING is the Milestone 1000 baseline (1,427.57 kB) plus 40 kB, held in the baseline file, enforced by the script on the entry closure plus the stylesheet, and the last
 *    recorded measurement is under it;
 *  - every lazy SS5 area has its own per-chunk ceiling (the Ask page and item panel, summaries, related items, resurfacing, the notification and email digest settings, the AI settings and
 *    processing pages, the graph, the review session, the agenda, the journal, reminders, the desktop vault page and the purge panel), each with a marker module that exists;
 *  - the two Milestone 1045 regressions cannot return unseen: a dynamic import of the package ROOT (which stopped the tree-shaking of `@dude-devtools/savesphere`) and an eager import
 *    of the lazy desktop purge module.
 */
const ROOT = path.resolve(__dirname, '..');
const file = (p: string): string => path.join(ROOT, p);
const read = (p: string): string => readFileSync(file(p), 'utf8');
const BUDGET_SCRIPT = 'scripts/check-savesphere-bundle-budgets.mjs';

interface Baseline {
  baselineInitialBytes: number;
  growthCeilingBytes: number;
  ceilingBytes: number;
  baselineMeasuredAt: { date: string; milestone: number };
  lastMeasured: { date: string; milestone: number; configuration: string; mainBytes: number; stylesBytes: number; initialBytes: number; prefetchGroupBytes: number };
}
interface Module {
  LAZY_CHUNKS: Array<{ id: string; marker: string; ceiling: number }>;
  BASELINE: Baseline;
  evaluateWebBuild(stats: { outputs: Outputs }, ngsw: Ngsw): { problems: string[]; initialJsBytes: number; initialCssBytes: number; initialTotalBytes: number };
}
type Outputs = Record<string, { bytes: number; inputs: Record<string, unknown>; imports: Array<{ path: string; kind: string }> }>;
interface Ngsw { assetGroups: Array<{ name: string; installMode: string; urls: string[] }> }
const load = async (): Promise<Module> => (await import(pathToFileURL(file(BUDGET_SCRIPT)).href)) as Module;
const baseline = JSON.parse(read('scripts/savesphere-bundle-baseline.json')) as Baseline;

/** The lazy areas the exit gate requires a per-chunk budget for: the id of a `LAZY_CHUNKS` row, and the source module its marker names. */
const SS5_AREAS: ReadonlyArray<{ area: string; id: string; source: string }> = [
  { area: 'ask (page)', id: 'ask-page', source: 'apps/web/src/app/shell/savesphere/ask/savesphere-ask-page.ts' },
  { area: 'ask (item panel)', id: 'ask-item-panel', source: 'apps/web/src/app/shell/savesphere/ask/savesphere-ask-item-panel.ts' },
  { area: 'summary', id: 'summary-panel', source: 'apps/web/src/app/shell/savesphere/summaries/savesphere-summary-panel.ts' },
  { area: 'related items', id: 'related-panel', source: 'apps/web/src/app/shell/savesphere/summaries/savesphere-related-panel.ts' },
  { area: 'resurface (page)', id: 'resurfaced-page', source: 'apps/web/src/app/shell/savesphere/resurface/savesphere-resurfaced-page.ts' },
  { area: 'resurface (Home panel)', id: 'resurfaced-panel', source: 'apps/web/src/app/shell/savesphere/resurface/savesphere-resurfaced-panel.ts' },
  { area: 'notification and email digest settings', id: 'notification-settings', source: 'apps/web/src/app/shell/savesphere/notify/savesphere-notification-settings.ts' },
  { area: 'AI settings', id: 'ai-settings', source: 'apps/web/src/app/shell/savesphere/ai-settings/savesphere-ai-settings-page.ts' },
  { area: 'graph (page)', id: 'graph-page', source: 'apps/web/src/app/shell/savesphere/graph/savesphere-graph-page/savesphere-graph-page.ts' },
  { area: 'graph (canvas)', id: 'graph-canvas', source: 'apps/web/src/app/shell/savesphere/graph/graph-canvas.ts' },
  { area: 'review session', id: 'review-page', source: 'apps/web/src/app/shell/savesphere/review/savesphere-review-page/savesphere-review-page.ts' },
  { area: 'AI processing', id: 'ai-processing', source: 'apps/web/src/app/shell/savesphere/ai-processing/savesphere-ai-processing-page.ts' },
  { area: 'desktop vault page', id: 'desktop-vault', source: 'apps/web/src/app/shell/savesphere/desktop-vault/desktop-vault-page.ts' },
  { area: 'purge panel', id: 'purge-panel', source: 'apps/web/src/app/shell/savesphere/savesphere-purge-panel/savesphere-purge-panel.ts' },
  { area: 'desktop purge adapter', id: 'desktop-purge', source: 'apps/web/src/app/core/savesphere/desktop-purge.ts' },
  { area: 'agenda', id: 'agenda-page', source: 'apps/web/src/app/shell/savesphere/tasks/savesphere-agenda-page/savesphere-agenda-page.ts' },
  { area: 'journal', id: 'journal-page', source: 'apps/web/src/app/shell/savesphere/journal/savesphere-journal-page/savesphere-journal-page.ts' },
  { area: 'reminders', id: 'reminders-page', source: 'apps/web/src/app/shell/savesphere/reminders/savesphere-reminders-page/savesphere-reminders-page.ts' },
];

describe('angular.json holds the dated PD-262 initial budget', () => {
  const production = (JSON.parse(read('angular.json')) as { projects: Record<string, { architect: { build: { configurations: { production: { budgets: Array<Record<string, string>> } } } } }> })
    .projects['dude']?.architect.build.configurations.production.budgets;
  const budgets = production ?? [];

  it('finds the production budgets (a parser that read nothing would pass everything)', () => {
    expect(budgets.map((b) => b['type']).sort()).toEqual(['anyComponentStyle', 'anyScript', 'initial']);
  });

  it('the initial budget is exactly 1.5 MB warning and 1.6 MB error (PD-262, raised once at Milestone 1013)', () => {
    const initial = budgets.find((b) => b['type'] === 'initial');
    expect(initial).toEqual({ type: 'initial', maximumWarning: '1.5MB', maximumError: '1.6MB' });
  });

  it('the component style and script budgets are unchanged (no SS5 raise)', () => {
    expect(budgets.find((b) => b['type'] === 'anyComponentStyle')).toEqual({ type: 'anyComponentStyle', maximumWarning: '6.5kB', maximumError: '8kB' });
    expect(budgets.find((b) => b['type'] === 'anyScript')).toEqual({ type: 'anyScript', maximumWarning: '2.4MB', maximumError: '3MB' });
  });
});

describe('the initial ceiling is the Milestone 1000 baseline plus 40 kB, recorded in a checked-in file', () => {
  it('the baseline is 1,427.57 kB, the growth ceiling 40 kB and the ceiling their sum (1,467.57 kB)', () => {
    expect(baseline.baselineInitialBytes).toBe(1_427_570);
    expect(baseline.growthCeilingBytes).toBe(40_000);
    expect(baseline.ceilingBytes).toBe(baseline.baselineInitialBytes + baseline.growthCeilingBytes);
    expect(baseline.ceilingBytes).toBe(1_467_570);
    expect(baseline.baselineMeasuredAt).toEqual({ date: '2026-12-13', milestone: 1000 });
  });

  it('the ceiling sits under the angular.json warning budget, so the CLI budget is never the first to fail', () => {
    expect(baseline.ceilingBytes).toBeLessThan(1.5 * 1000 * 1000);
  });

  it('the last recorded Pages build is under the ceiling, and its parts add up', () => {
    const m = baseline.lastMeasured;
    expect(m.configuration).toBe('production,pages');
    expect(m.mainBytes + m.stylesBytes).toBe(m.initialBytes);
    expect(m.initialBytes, `last measured ${String(m.initialBytes)} against the ceiling ${String(baseline.ceilingBytes)}`).toBeLessThanOrEqual(baseline.ceilingBytes);
    // The initial bundle of the first release is BELOW the baseline measured before SS5 added anything (Milestone 1045 trimmed 128 kB of eager code).
    expect(m.initialBytes).toBeLessThan(baseline.baselineInitialBytes);
  });

  it('the prefetch group of that build is under the cache budget the postbuild step enforces', () => {
    const script = read('scripts/check-cache-budget.mjs');
    const limit = /const PREFETCH_BUDGET_BYTES = (\d+) \* 1024;/.exec(script);
    expect(limit, 'check-cache-budget.mjs states the prefetch budget').not.toBeNull();
    expect(baseline.lastMeasured.prefetchGroupBytes).toBeLessThanOrEqual(Number(limit![1]) * 1024);
  });

  it('the budget script reads the same baseline, and fails a build whose initial total is over the ceiling', async () => {
    const mod = await load();
    expect(mod.BASELINE).toEqual(baseline);
    const entry = (bytes: number, cssBytes: number): { stats: { outputs: Outputs }; ngsw: Ngsw } => ({
      stats: {
        outputs: {
          'main-AAAA.js': { bytes, inputs: { 'apps/web/src/main.ts': {} }, imports: [] },
          'styles-BBBB.css': { bytes: cssBytes, inputs: {}, imports: [] },
          ...Object.fromEntries(mod.LAZY_CHUNKS.map((c, i) => [`chunk-${String(i)}.js`, { bytes: 100, inputs: { [c.marker]: {} }, imports: [] }])),
        },
      },
      ngsw: {
        assetGroups: [
          { name: 'app', installMode: 'prefetch', urls: ['/main-AAAA.js', '/styles-BBBB.css'] },
          { name: 'lazy', installMode: 'lazy', urls: mod.LAZY_CHUNKS.map((_, i) => `/chunk-${String(i)}.js`) },
        ],
      },
    });
    const atCeiling = entry(baseline.ceilingBytes - 90_000, 90_000);
    const ok = mod.evaluateWebBuild(atCeiling.stats, atCeiling.ngsw);
    expect(ok.problems).toEqual([]);
    expect(ok.initialTotalBytes).toBe(baseline.ceilingBytes);
    const over = entry(baseline.ceilingBytes - 90_000 + 1, 90_000);
    expect(mod.evaluateWebBuild(over.stats, over.ngsw).problems.join('\n')).toContain('over the PD-262 ceiling');
  });

  it('the Pages build runs the budget script after the build (the script is what measures)', () => {
    const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    expect(pkg.scripts['postbuild']).toContain('node scripts/check-savesphere-bundle-budgets.mjs');
    expect(pkg.scripts['postbuild']).toContain('node scripts/check-cache-budget.mjs');
    expect(pkg.scripts['build']).toContain('production,pages');
  });
});

describe('every lazy SS5 area has its own per-chunk ceiling', () => {
  it.each(SS5_AREAS)('$area: a ceiling row "$id" whose marker module exists', async ({ id, source }) => {
    const { LAZY_CHUNKS } = await load();
    const rows = LAZY_CHUNKS.filter((c) => c.id === id);
    expect(rows, `one row for ${id}`).toHaveLength(1);
    const row = rows[0]!;
    expect(row.ceiling).toBeGreaterThan(0);
    expect(Number.isInteger(row.ceiling)).toBe(true);
    expect(existsSync(file(source)), source).toBe(true);
    expect(source.replaceAll('\\', '/').endsWith(row.marker), `${id}: the marker ${row.marker} names ${source}`).toBe(true);
  });

  it('the table has no duplicate id or marker, and no SS5 area is missing from this suite', async () => {
    const { LAZY_CHUNKS } = await load();
    expect(new Set(LAZY_CHUNKS.map((c) => c.id)).size).toBe(LAZY_CHUNKS.length);
    expect(new Set(LAZY_CHUNKS.map((c) => c.marker)).size).toBe(LAZY_CHUNKS.length);
    // Every row whose marker is a first-party Hub-web module is claimed by an SS4/SS5 area here or by the SS4 and Track A tables of tests/savesphere-bundle-budgets.spec.ts.
    const claimed = new Set(SS5_AREAS.map((a) => a.id));
    const earlier = new Set(['canvas-page', 'canvas-engine', 'canvas-text-editor', 'pdf-reader', 'pdf-page', 'pdfjs-library', 'pdfjs-worker', 'ink-engine', 'ink-store', 'formula-engine', 'query-validate', 'types-area', 'properties-area', 'views-area', 'searches-area']);
    for (const row of LAZY_CHUNKS) expect(claimed.has(row.id) || earlier.has(row.id), `unclaimed lazy chunk row ${row.id}`).toBe(true);
  });

  it('a chunk ceiling is set at a measurement plus about 10 %, never as a round allowance (each Track B, C and D ceiling is under twice a plausible measurement: at most 105 kB)', async () => {
    const { LAZY_CHUNKS } = await load();
    for (const { id } of SS5_AREAS) expect(LAZY_CHUNKS.find((c) => c.id === id)!.ceiling, id).toBeLessThanOrEqual(105_000);
  });
});

describe('the Milestone 1045 eager-bundle regressions stay fixed', () => {
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const entry of readdirSync(file(dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(rel, out);
      else if (/\.ts$/.test(entry.name) && !/\.(spec|test)\.ts$/.test(entry.name) && !rel.includes('/testing/')) out.push(rel);
    }
    return out;
  };
  const withoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'])\/\/.*$/gm, '$1');
  const WEB = walk('apps/web/src/app');

  it('no web module imports the ROOT of @dude-devtools/savesphere dynamically (a whole-namespace use stops tree-shaking and put 120 kB in main)', () => {
    expect(WEB.length).toBeGreaterThan(1000);
    const offenders = WEB.filter((f) => /import\(\s*['"]@dude-devtools\/savesphere['"]\s*\)/.test(withoutComments(read(f))));
    expect(offenders).toEqual([]);
  });

  it('the desktop adapter imports the purge BRIDGE check, never the lazy desktop-purge module statically', () => {
    const adapter = withoutComments(read('apps/web/src/app/core/savesphere/desktop-savesphere.adapter.ts'));
    // A type-only import is erased by the compiler; a value import would put the module in the entry.
    expect(adapter).not.toMatch(/^import\s+(?!type\b)[^;]*from\s+['"]\.\/desktop-purge['"]/m);
    expect(adapter).toMatch(/import\(\s*['"]\.\/desktop-purge['"]\s*\)/);
    expect(adapter).toMatch(/from\s+['"]\.\/desktop-purge-bridge['"]/);
  });

  it('the entry never statically imports a lazy SS5 page, panel or the graph (their only importer is a dynamic import or a defer block)', () => {
    const lazyFiles = SS5_AREAS.map((a) => a.source.replace(/^apps\/web\/src\/app\//, '').replace(/\.ts$/, ''));
    const entryFiles = ['apps/web/src/main.ts', 'apps/web/src/app/app.config.ts', 'apps/web/src/app/core/routing/app.routes.ts'].filter((f) => existsSync(file(f)));
    expect(entryFiles.length).toBeGreaterThan(0);
    for (const f of entryFiles) {
      const text = withoutComments(read(f));
      for (const lazy of lazyFiles) {
        const base = lazy.split('/').pop()!;
        expect(text, `${f} statically imports ${base}`).not.toMatch(new RegExp(`from\\s+['"][^'"]*${base}['"]`));
      }
    }
  });
});
