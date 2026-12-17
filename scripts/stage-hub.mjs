// Assembles dist/hub-stage/ from the built SEA, WinSW and the Hub web build (built on demand; DUDE_SKIP_HUB_WEB=1 makes a missing build fail):
//   dude-devtools-hub.exe, DudeDevToolsHub.exe (WinSW renamed), cloudflared.exe (the hash-pinned tunnel connector, 32-SS1), vec0.dll (the hash-pinned sqlite-vec library, 32-SS1), pdf-canvas/ (the PDF page renderer's native canvas, @napi-rs/canvas 1.2.1 and its platform addon, 32-SS4 Milestone 986), ort-native/ (the embedding runtime's native side folder, onnxruntime-node 1.31.1 and onnxruntime-common, win32 x64 only, 32-SS5 Milestone 1028), dude-transcriber/ (the whisper.cpp b5907 CLI sidecar: whisper-cli.exe, three libraries and all nine CPU backend DLLs together, 13 files, 32-SS5 Milestone 1030), dude-recognizer.exe (the ink-recognizer helper built from native/dude-recognizer, 32-SS4 Milestone 984), service/web/ and SHA256SUMS.
// Run through `npm run hub:stage`, which builds the SEA, fetches WinSW, cloudflared, sqlite-vec and the whisper.cpp transcriber and builds the ink-recognizer helper first.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { WHISPER_FILES } from './fetch-whisper.mjs';
import { installHubWeb } from './hub-web.mjs';

const root = path.resolve(import.meta.dirname, '..');
export const STAGE_DIR = path.join(root, 'dist', 'hub-stage');

function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out.sort();
}

/** The packages of `@napi-rs/canvas` the render worker loads from `pdf-canvas/node_modules/@napi-rs/`: the loader and the addon of THIS platform (a native addon cannot go inside the single-executable Hub). */
export function canvasPackages(platform = process.platform, arch = process.arch) {
  const platformPackage = platform === 'win32' ? `canvas-win32-${arch}-msvc` : undefined;
  if (platformPackage === undefined) throw new Error(`The Hub service is staged for Windows only (got ${platform}); a Docker or source Hub resolves @napi-rs/canvas from node_modules.`);
  return ['canvas', platformPackage];
}

/**
 * The embedding runtime's side folder (Milestone 1028, PD-263; the layout the vectors spike proved): `ort-native/node_modules/onnxruntime-node/{package.json, dist/, bin/napi-v6/win32/<arch>/{onnxruntime.dll, onnxruntime_binding.node}}` and
 * `onnxruntime-common/{package.json, dist/cjs}`, about 32.5 MB. `DirectML.dll` and `dxcompiler.dll` (the DirectML provider, 36.5 MB) and every other platform folder are left out: the CPU provider does not need them. Each entry is `[from, to]`
 * relative to `node_modules/` and to the side folder's `node_modules/`.
 */
export function ortNativeEntries(platform = process.platform, arch = process.arch) {
  if (platform !== 'win32' || (arch !== 'x64' && arch !== 'arm64')) throw new Error(`The Hub service is staged for Windows only (got ${platform} ${arch}); a Docker or source Hub resolves onnxruntime-node from node_modules.`);
  const bin = `onnxruntime-node/bin/napi-v6/win32/${arch}`;
  return [
    'onnxruntime-node/package.json',
    'onnxruntime-node/dist',
    `${bin}/onnxruntime.dll`,
    `${bin}/onnxruntime_binding.node`,
    'onnxruntime-common/package.json',
    'onnxruntime-common/dist/cjs',
  ];
}

export function stageHub({ outDir = STAGE_DIR, seaDir = path.join(root, 'dist', 'hub'), winsw = path.join(root, 'build', 'vendor', 'winsw', 'WinSW-x64.exe'), cloudflared = path.join(root, 'build', 'vendor', 'cloudflared', 'cloudflared.exe'), sqliteVec = path.join(root, 'build', 'vendor', 'sqlite-vec', 'vec0.dll'), recognizer = path.join(root, 'build', 'dude-recognizer.exe'), transcriber = path.join(root, 'build', 'vendor', 'dude-transcriber'), napiRs = path.join(root, 'node_modules', '@napi-rs') } = {}) {
  const exeName = process.platform === 'win32' ? 'dude-devtools-hub.exe' : 'dude-devtools-hub';
  const exe = path.join(seaDir, exeName);
  if (!existsSync(exe)) throw new Error(`Missing ${path.relative(root, exe)}. Run "npm run hub:sea" first.`);
  if (!existsSync(winsw)) throw new Error(`Missing ${path.relative(root, winsw)}. Run "npm run hub:winsw" first.`);
  if (!existsSync(cloudflared)) throw new Error(`Missing ${path.relative(root, cloudflared)}. Run "npm run hub:cloudflared" first.`);
  if (!existsSync(sqliteVec)) throw new Error(`Missing ${path.relative(root, sqliteVec)}. Run "npm run hub:sqlite-vec" first.`);
  if (!existsSync(recognizer)) throw new Error(`Missing ${path.relative(root, recognizer)}. Run "npm run hub:recognizer" first.`);

  for (const name of WHISPER_FILES) if (!existsSync(path.join(transcriber, name))) throw new Error(`Missing ${path.relative(root, path.join(transcriber, name))}. Run "npm run hub:transcriber" first.`);

  const canvasDirs = canvasPackages().map((name) => ({ name, dir: path.join(napiRs, name) }));
  for (const { name, dir } of canvasDirs) if (!existsSync(path.join(dir, 'package.json'))) throw new Error(`Missing @napi-rs/${name} (${path.relative(root, dir)}). Run "npm ci" first.`);

  const nodeModules = path.join(root, 'node_modules');
  const ortEntries = ortNativeEntries();
  for (const entry of ortEntries) if (!existsSync(path.join(nodeModules, entry))) throw new Error(`Missing ${path.join('node_modules', entry)} (onnxruntime-node ${'1.31.1'}). Run "npm ci" first.`);

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  cpSync(exe, path.join(outDir, exeName));
  cpSync(winsw, path.join(outDir, 'DudeDevToolsHub.exe'));
  cpSync(cloudflared, path.join(outDir, 'cloudflared.exe'));
  cpSync(sqliteVec, path.join(outDir, 'vec0.dll'));
  cpSync(recognizer, path.join(outDir, 'dude-recognizer.exe'));
  // The transcription sidecar (Milestone 1030): whisper-cli.exe and every DLL side by side in dude-transcriber/ (ggml loads its CPU backends from the executable's directory), 13 files, nothing else from the release zip.
  for (const name of WHISPER_FILES) cpSync(path.join(transcriber, name), path.join(outDir, 'dude-transcriber', name));
  // The PDF page renderer's native canvas (Milestone 986): the render worker loads it from pdf-canvas/node_modules beside the executable (savesphere/recognition/pdf-page-renderer.ts).
  for (const { name, dir } of canvasDirs) cpSync(dir, path.join(outDir, 'pdf-canvas', 'node_modules', '@napi-rs', name), { recursive: true });
  // The embedding runtime (Milestone 1028): the embedding worker loads onnxruntime-node from ort-native/node_modules beside the executable; the DirectML libraries and other platforms are not copied.
  for (const entry of ortEntries) cpSync(path.join(nodeModules, entry), path.join(outDir, 'ort-native', 'node_modules', entry), { recursive: true });
  installHubWeb(path.join(outDir, 'service', 'web'));

  const sums = listFiles(outDir)
    .filter((f) => f !== 'SHA256SUMS')
    .map((f) => `${createHash('sha256').update(readFileSync(path.join(outDir, f))).digest('hex')}  ${f}`);
  writeFileSync(path.join(outDir, 'SHA256SUMS'), `${sums.join('\n')}\n`);
  const size = statSync(path.join(outDir, exeName)).size;
  console.log(`Staged ${path.relative(root, outDir)}: ${listFiles(outDir).length} files (${exeName} ${(size / 1048576).toFixed(1)} MiB, unsigned).`);
  return outDir;
}

if (import.meta.filename === path.resolve(process.argv[1] ?? '')) stageHub();
