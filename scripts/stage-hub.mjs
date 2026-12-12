// Assembles dist/hub-stage/ from the built SEA, WinSW and the Hub web build (built on demand; DUDE_SKIP_HUB_WEB=1 makes a missing build fail):
//   dude-devtools-hub.exe, DudeDevToolsHub.exe (WinSW renamed), cloudflared.exe (the hash-pinned tunnel connector, 32-SS1), vec0.dll (the hash-pinned sqlite-vec library, 32-SS1), dude-recognizer.exe (the ink-recognizer helper built from native/dude-recognizer, 32-SS4 Milestone 984), service/web/ and SHA256SUMS.
// Run through `npm run hub:stage`, which builds the SEA, fetches WinSW, cloudflared and sqlite-vec and builds the ink-recognizer helper first.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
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

export function stageHub({ outDir = STAGE_DIR, seaDir = path.join(root, 'dist', 'hub'), winsw = path.join(root, 'build', 'vendor', 'winsw', 'WinSW-x64.exe'), cloudflared = path.join(root, 'build', 'vendor', 'cloudflared', 'cloudflared.exe'), sqliteVec = path.join(root, 'build', 'vendor', 'sqlite-vec', 'vec0.dll'), recognizer = path.join(root, 'build', 'dude-recognizer.exe') } = {}) {
  const exeName = process.platform === 'win32' ? 'dude-devtools-hub.exe' : 'dude-devtools-hub';
  const exe = path.join(seaDir, exeName);
  if (!existsSync(exe)) throw new Error(`Missing ${path.relative(root, exe)}. Run "npm run hub:sea" first.`);
  if (!existsSync(winsw)) throw new Error(`Missing ${path.relative(root, winsw)}. Run "npm run hub:winsw" first.`);
  if (!existsSync(cloudflared)) throw new Error(`Missing ${path.relative(root, cloudflared)}. Run "npm run hub:cloudflared" first.`);
  if (!existsSync(sqliteVec)) throw new Error(`Missing ${path.relative(root, sqliteVec)}. Run "npm run hub:sqlite-vec" first.`);
  if (!existsSync(recognizer)) throw new Error(`Missing ${path.relative(root, recognizer)}. Run "npm run hub:recognizer" first.`);

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  cpSync(exe, path.join(outDir, exeName));
  cpSync(winsw, path.join(outDir, 'DudeDevToolsHub.exe'));
  cpSync(cloudflared, path.join(outDir, 'cloudflared.exe'));
  cpSync(sqliteVec, path.join(outDir, 'vec0.dll'));
  cpSync(recognizer, path.join(outDir, 'dude-recognizer.exe'));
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
