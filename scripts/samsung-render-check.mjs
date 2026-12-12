// The Samsung Notes render check (32-SS4, Milestone 987, PD-231). Renders every page of the given PDFs with pdf.js and prints COUNTS ONLY: page count, page sizes, render outcome, blank-page anomalies and the vector-ink
// recovery counts (paint paths, pen paths, skipped classes, strokes, points). It prints no text, no coordinates and no file name.
//
//   node scripts/samsung-render-check.mjs <export.pdf> [more.pdf ...] [--pages] [--no-render] [--canvas-root <dir>] [--dpi <n>]
//
// The run on the owner's REAL Samsung Notes exports is a guided acceptance step (OWED-LIVE-PASS): nothing in the repository claims a real export works until it has been run.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(path.join(tmpdir(), 'samsung-render-check-'));
try {
  const outfile = path.join(dir, 'samsung-render-check.cjs');
  await build({
    entryPoints: [path.join(root, 'apps', 'hub', 'src', 'savesphere', 'recognition', 'samsung', 'render-check-cli.ts')],
    bundle: true, platform: 'node', format: 'cjs', target: 'node24', outfile, logLevel: 'silent', external: ['@napi-rs/canvas', 'bufferutil', 'utf-8-validate'],
    loader: { '.traineddata': 'binary' },
  });
  const run = spawnSync(process.execPath, [outfile, ...process.argv.slice(2)], { stdio: 'inherit', cwd: root });
  process.exitCode = run.status ?? 2;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
