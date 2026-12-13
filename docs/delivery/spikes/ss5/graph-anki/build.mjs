// node build.mjs : bundles the browser harness, the layout worker and the Anki code (which reuses the Hub's archive reader and html-to-markdown) with the repo's esbuild.
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyFileSync, mkdirSync } from 'node:fs';
const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(resolve(here, '../../../../../package.json'));
const esbuild = require('esbuild');
mkdirSync(resolve(here, 'out'), { recursive: true });
const common = { bundle: true, minify: true, sourcemap: false, logLevel: 'warning' };
await esbuild.build({ ...common, entryPoints: [resolve(here, 'graph/app.mjs')], outfile: resolve(here, 'out/app.js'), format: 'esm', platform: 'browser', target: 'chrome120' });
await esbuild.build({ ...common, entryPoints: [resolve(here, 'graph/layout-worker.mjs')], outfile: resolve(here, 'out/worker.js'), format: 'esm', platform: 'browser', target: 'chrome120' });
copyFileSync(resolve(here, 'bench.html'), resolve(here, 'out/bench.html'));
// Hub modules the Anki prototype reuses unmodified (zip safety layer, HTML allowlist converter), bundled once.
await esbuild.build({ ...common, minify: false, entryPoints: [resolve(here, 'anki/hub-reuse.ts')], outfile: resolve(here, 'out/hub-reuse.mjs'), format: 'esm', platform: 'node', target: 'node24', packages: 'external' });
console.log('built');
