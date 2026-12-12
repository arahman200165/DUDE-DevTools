import type { Loader } from 'esbuild';

/**
 * The esbuild loaders every bundle that contains the production worker table needs (32-SS4, Milestone 985): the `tessdata_fast` English model is imported as a `.traineddata` file and embedded as bytes.
 * `scripts/build-hub.mjs` sets the same loader for the Hub bundle itself; the spec helpers that bundle a worker entry (`test-worker-bundle.ts`, `test-extraction-bundle.ts`, `test-ocr-bundle.ts`) use this.
 */
export const HUB_BUNDLE_LOADERS: Record<string, Loader> = { '.traineddata': 'binary' };
