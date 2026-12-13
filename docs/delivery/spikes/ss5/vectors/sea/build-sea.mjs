// Builds out-of-tree: bundle-out/embed.cjs (esbuild, the Hub's settings) -> a real Node SEA (the flow of scripts/build-hub-sea.mjs) -> bundle-out/ss5-embed.exe + the ort-native side folder.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
const root = path.resolve(import.meta.dirname, '..'); const outDir = path.join(root, 'bundle-out');
rmSync(outDir, { recursive: true, force: true }); mkdirSync(outDir, { recursive: true });
await build({ entryPoints: [path.join(root, 'sea/entry.mjs')], bundle: true, platform: 'node', format: 'cjs', target: 'node24', outfile: path.join(outDir, 'embed.cjs'), logLevel: 'warning', external: ['onnxruntime-node'] });
const bundle = path.join(outDir, 'embed.cjs'), blob = path.join(outDir, 'sea-prep.blob'), cfg = path.join(outDir, 'sea-config.json');
writeFileSync(cfg, JSON.stringify({ main: bundle, output: blob, disableExperimentalSEAWarning: true, useCodeCache: false, useSnapshot: false }, null, 2));
execFileSync(process.execPath, ['--experimental-sea-config', cfg], { stdio: 'inherit' });
const exe = path.join(outDir, 'ss5-embed.exe'); cpSync(process.execPath, exe);
execFileSync(process.execPath, [path.join(root, 'node_modules/postject/dist/cli.js'), exe, 'NODE_SEA_BLOB', blob, '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'], { stdio: 'inherit' });
// the native side folder: onnxruntime-node (JS + the win32-x64 addon only) and onnxruntime-common (cjs only)
const side = path.join(outDir, 'ort-native', 'node_modules');
const nm = path.join(root, 'node_modules');
const keepBin = (src) => !src.includes(`${path.sep}bin${path.sep}`) || src.includes(`${path.sep}win32${path.sep}x64`) || src.endsWith('napi-v6') || src.endsWith('bin') || src.endsWith('win32') ;
cpSync(path.join(nm, 'onnxruntime-node'), path.join(side, 'onnxruntime-node'), { recursive: true, filter: (s) => !s.includes(`${path.sep}script`) && !/DirectML\.dll$|dxcompiler\.dll$/.test(s) && keepBin(s) });
cpSync(path.join(nm, 'onnxruntime-common'), path.join(side, 'onnxruntime-common'), { recursive: true, filter: (s) => !s.includes(`${path.sep}esm`) });
const size = (p) => { let t = 0; for (const e of readdirSync(p, { withFileTypes: true, recursive: true })) if (e.isFile()) t += statSync(path.join(e.parentPath, e.name)).size; return t; };
console.log(JSON.stringify({ exeBytes: statSync(exe).size, bundleBytes: statSync(bundle).size, sideFolderBytes: size(path.join(outDir, 'ort-native')), nodeExeBytes: statSync(process.execPath).size }));
