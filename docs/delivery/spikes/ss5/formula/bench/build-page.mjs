// node bench/build-page.mjs : bundles bench/page.ts (esbuild from the repo root) into out/page.js and writes out/page.html
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(resolve(here, '../../../../../../package.json'));
const esbuild = require('esbuild');
mkdirSync(resolve(here, '../out'), { recursive: true });
const r = await esbuild.build({ entryPoints: [resolve(here, 'page.ts')], bundle: true, format: 'iife', target: 'es2022', outfile: resolve(here, '../out/page.js'), minify: true, metafile: true, logLevel: 'warning' });
writeFileSync(resolve(here, '../out/page.html'), '<!doctype html><meta charset="utf-8"><title>ss5 formula bench</title><script src="page.js"></script>');
const out = Object.values(r.metafile.outputs)[0];
console.log('bundle bytes (min):', out.bytes);
