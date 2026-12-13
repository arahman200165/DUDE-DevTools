import path from 'node:path';
import { build } from 'esbuild';
await build({ entryPoints: ['hub-e2e/vec-e2e.ts'], bundle: true, platform: 'node', format: 'cjs', target: 'node24', outfile: 'out/vec-e2e.cjs', external: ['bufferutil', 'utf-8-validate'], logLevel: 'warning', nodePaths: [path.resolve(import.meta.dirname, '../../../../../node_modules')] });
console.log('built out/vec-e2e.cjs');
