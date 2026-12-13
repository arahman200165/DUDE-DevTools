// node bench/size.mjs : minified and gzipped size of the engine alone (src/index.ts), for the Android WebView / web bundle budget
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(resolve(here, '../../../../../../package.json'));
const esbuild = require('esbuild');
const r = await esbuild.build({ entryPoints: [resolve(here, '../src/index.ts')], bundle: true, format: 'esm', target: 'es2022', minify: true, write: false, logLevel: 'warning' });
const code = r.outputFiles[0].contents;
const src = ['types', 'parse', 'compile', 'interp', 'memory-source'].map((f) => readFileSync(resolve(here, `../src/${f}.ts`), 'utf8').split('\n').length);
console.log(JSON.stringify({ minBytes: code.length, gzipBytes: gzipSync(code).length, srcLinesByFile: src, srcLinesTotal: src.reduce((a, b) => a + b, 0) }));
