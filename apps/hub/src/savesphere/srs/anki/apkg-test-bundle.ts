import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { HUB_BUNDLE_LOADERS } from '../../../workers/bundle-loaders.js';

let bundled: Promise<string> | undefined;

/** Spec helper: bundles `apkg-test-entry.ts` with esbuild once per process, so a spec can run the real worker protocol, memory cap and kill around the real Anki parser (a spec cannot re-spawn TypeScript sources). */
export function buildApkgTestBundle(): Promise<string> {
  bundled ??= (async () => {
    const outfile = path.join(mkdtempSync(path.join(os.tmpdir(), 'dude-apkg-worker-')), 'apkg-worker.cjs');
    await build({
      entryPoints: [path.join(import.meta.dirname, 'apkg-test-entry.ts')],
      bundle: true, platform: 'node', format: 'cjs', target: 'node24', outfile, loader: HUB_BUNDLE_LOADERS, logLevel: 'silent',
    });
    return outfile;
  })();
  return bundled;
}
