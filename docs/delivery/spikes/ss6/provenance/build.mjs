// Bundles each probe against the CURRENT package and Hub sources (not dist) and runs it. `node build.mjs [text|editor|surfaces]` from any directory.
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../../../..');
const packages = {
  name: 'workspace-sources',
  setup(b) {
    b.onResolve({ filter: /^@dude-devtools\// }, (a) => {
      const [, name, ...rest] = a.path.split('/');
      const base = path.join(root, 'packages', name, 'src', ...rest);
      for (const candidate of [`${base}.ts`, path.join(base, 'index.ts')]) if (existsSync(candidate)) return { path: candidate };
      return undefined;
    });
  },
};

// The Hub needs Node 24 (node:sqlite with FTS5). An older PATH node borrows the repository's Electron, which is Node 24.
const old = Number(process.versions.node.split('.')[0]) < 24;
const runtime = old ? path.join(root, 'node_modules/electron/dist/electron.exe') : process.execPath;
const env = old ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : process.env;
const names = process.argv.slice(2).length ? process.argv.slice(2) : ['text', 'editor', 'surfaces'];
let failed = 0;
for (const name of names) {
  const outfile = path.join(here, 'out', `${name}.cjs`);
  await build({ entryPoints: [path.join(here, `probe-${name}.ts`)], outfile, bundle: true, platform: 'node', format: 'cjs', plugins: [packages], external: ['jsdom'], logLevel: 'error', nodePaths: [path.join(root, 'node_modules')] });
  console.log(`\n=== ${name} ===`);
  const run = spawnSync(runtime, ['--no-warnings', outfile], { stdio: 'inherit', env });
  if (run.status !== 0) failed += 1;
}
process.exit(failed);
