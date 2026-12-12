import type { CoreFactory } from './tesseract-session.js';

/**
 * The two big things the Tesseract engine ships inside the Hub bundle (32-SS4, Milestone 985; PD-229), each loaded only when an OCR worker child needs it, so the Hub process, the other workers and every
 * spec that merely imports the worker table never parse them:
 *
 * - **The core:** `tesseract.js-core` 7.0.0 (Apache-2.0), the `simd-lstm` `.wasm.js` variant ONLY. The WebAssembly binary is inline in that file (3.8 MiB), so it bundles into the esbuild CJS bundle and the
 *   Node SEA with no side file. Not `tesseract.js` itself, and not `relaxedsimd-lstm`, which aborts on `tessdata_best` (missing `DotProductSSE`); every Node 24 target supports WebAssembly SIMD.
 * - **The model:** `apps/hub/assets/tessdata/eng.traineddata`, the `tessdata_fast` English LSTM model (4.1 MB, Apache-2.0, from github.com/tesseract-ocr/tessdata_fast), embedded with esbuild's `binary` loader
 *   (`scripts/build-hub.mjs` and every spec bundler that bundles the worker table set `loader: { '.traineddata': 'binary' }`). A second language later is one more model file, not a code change.
 */
export const TESSERACT_CORE_VARIANT = 'simd-lstm';
export const TESSERACT_CORE_VERSION = '7.0.0';
export const TESSERACT_MODEL_NAME = 'tessdata_fast';
export const TESSERACT_MODEL_LANGUAGE = 'eng';
/** SHA-256 of the embedded model (identical to the upstream `tessdata_fast` `eng.traineddata`); a spec pins it so a swapped model is a deliberate change. */
export const TESSERACT_MODEL_SHA256 = '7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2';

/**
 * Both are `require()`d, not `import`ed, ON PURPOSE. esbuild wraps a `.traineddata` (binary loader) and a CommonJS core as CommonJS modules, and an ES `import` of one (static or dynamic) is compiled to `__toESM(...)`, which
 * copies every own property of the export onto a namespace object: for a 4.1 MB `Uint8Array` that is four million properties and about 1 GB of heap (measured: the first version of this file hit the 512 MB heap limit of the
 * worker). `require` hands the bytes over as they are. The bundle always has `require` (CJS output); a source run that reaches here without the bundle fails with a plain message instead.
 */
const NOT_BUNDLED = 'The Tesseract core and model exist only in the Hub bundle (npm run hub:compile).';

export async function loadEmbeddedCore(): Promise<CoreFactory> {
  // esbuild bundles a `require` whose argument is a string literal; the guard keeps a source run (no `require`) from failing with a bare ReferenceError.
  if (typeof require !== 'function') throw new Error(NOT_BUNDLED);
  const factory: unknown = require('tesseract.js-core/tesseract-core-simd-lstm.wasm.js');
  if (typeof factory !== 'function') throw new Error('The embedded Tesseract core did not export a factory.');
  return factory as CoreFactory;
}

export async function loadEmbeddedModel(): Promise<Uint8Array> {
  if (typeof require !== 'function') throw new Error(NOT_BUNDLED);
  const model: unknown = require('../../../assets/tessdata/eng.traineddata');
  if (!(model instanceof Uint8Array) || model.length === 0) throw new Error('The embedded tessdata_fast model is missing.');
  return model;
}
