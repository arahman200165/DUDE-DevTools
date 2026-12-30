#!/usr/bin/env node
/**
 * Copies the guest app (the `guest` build target, 32-SS6, Milestone 1063, PD-278) into the Hub web build as `guest/`, which the Hub's static handler serves at `/shared` and `/guest/*`.
 * It runs AFTER `ngsw.json` is made (`postbuild:hub-web`), so the owner service worker neither lists nor caches any guest file.
 *
 * Usage: node scripts/add-guest-app.mjs <guest browser dist dir> <Hub browser dist dir>
 */
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const [source, hub] = process.argv.slice(2).map((dir) => path.resolve(ROOT, dir));
if (!source || !hub) {
  console.error('Usage: node scripts/add-guest-app.mjs <guest browser dist dir> <Hub browser dist dir>');
  process.exit(2);
}
for (const dir of [source, hub]) {
  if (!existsSync(path.join(dir, 'index.html'))) {
    console.error(`ERROR: ${dir} is not a web build (no index.html).`);
    process.exit(1);
  }
}
const ngsw = path.join(hub, 'ngsw.json');
if (existsSync(ngsw) && readFileSync(ngsw, 'utf8').includes('"/guest/')) {
  console.error('ERROR: ngsw.json lists guest files; the guest app must be copied after the service worker manifest is made, into a clean build.');
  process.exit(1);
}
const target = path.join(hub, 'guest');
rmSync(target, { recursive: true, force: true });
cpSync(source, target, { recursive: true });
console.log(`Added the guest app to ${path.relative(ROOT, target)}.`);
