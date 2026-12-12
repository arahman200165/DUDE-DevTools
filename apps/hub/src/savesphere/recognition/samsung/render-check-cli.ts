import { readFileSync, statSync } from 'node:fs';
import { renderCheckPdf } from './render-check.js';

// Entry of `scripts/samsung-render-check.mjs` (bundled by esbuild, run with node): `node samsung-render-check.cjs <export.pdf>... [--no-render] [--canvas-root <dir>] [--dpi <n>] [--pages]`.
// Prints COUNTS ONLY as JSON (no file name, no text, no coordinates); with `--pages` it also prints the per-page counts. Exit 0 when every file opened, 1 when one did not, 2 on usage.
const args = process.argv.slice(2);
const flag = (name: string): boolean => args.includes(`--${name}`);
const option = (name: string): string | undefined => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const valueIndexes = new Set(['--canvas-root', '--dpi'].flatMap((n) => { const i = args.indexOf(n); return i >= 0 ? [i, i + 1] : []; }));
const files = args.filter((a, i) => !a.startsWith('--') && !valueIndexes.has(i));
if (files.length === 0) {
  process.stderr.write('usage: samsung-render-check <export.pdf>... [--no-render] [--canvas-root <dir>] [--dpi <n>] [--pages]\n');
  process.exit(2);
}
void (async () => {
  let code = 0;
  const out: unknown[] = [];
  for (const [index, file] of files.entries()) {
    let result;
    try {
      if (!statSync(file).isFile()) throw new Error('not a file');
      result = await renderCheckPdf(readFileSync(file), { render: !flag('no-render'), canvasRoot: option('canvas-root') ?? process.cwd(), ...(option('dpi') === undefined ? {} : { dpi: Number(option('dpi')) }) });
    } catch {
      result = { opened: false, reason: 'unreadable-file', fileBytes: 0, pageCount: 0, pages: [], totals: {} };
    }
    if (!result.opened) code = 1;
    out.push({ file: index + 1, ...(flag('pages') ? result : { ...result, pages: undefined }) });
  }
  process.stdout.write(`${JSON.stringify({ samsungRenderCheck: 'counts only; no content, no file names', files: out }, null, 1)}\n`);
  process.exit(code);
})();
