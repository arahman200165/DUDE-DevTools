import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { HUB_BUNDLE_LOADERS } from '../../workers/bundle-loaders.js';
import { internalWorkerArgs } from '../../workers/worker-mode.js';
import type { InternalWorkerCommand } from '../../workers/worker-mode.js';

let bundled: Promise<string> | undefined;

/** Spec helper: bundles `test-ocr-entry.ts` (with the `tesseract.js-core` `simd-lstm` core and the embedded model inside, like the Hub bundle) once per process, so a spec can spawn a real OCR child. */
export function buildTestOcrBundle(): Promise<string> {
  bundled ??= (async () => {
    const outfile = path.join(mkdtempSync(path.join(os.tmpdir(), 'dude-test-ocr-')), 'test-ocr.cjs');
    await build({
      entryPoints: [path.join(import.meta.dirname, 'test-ocr-entry.ts')],
      bundle: true, platform: 'node', format: 'cjs', target: 'node24', outfile, loader: HUB_BUNDLE_LOADERS, external: ['bufferutil', 'utf-8-validate'], logLevel: 'silent',
    });
    return outfile;
  })();
  return bundled;
}

export const testOcrCommand = (bundle: string): (() => InternalWorkerCommand) => () => internalWorkerArgs('job', { sea: false, scriptPath: bundle });
