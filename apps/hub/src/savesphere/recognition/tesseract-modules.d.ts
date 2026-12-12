// The two things the Tesseract engine imports that TypeScript cannot type (32-SS4, Milestone 985; see `tesseract-assets.ts`): the `.wasm.js` core variant of `tesseract.js-core` (no types shipped) and the
// `tessdata_fast` model, which esbuild's `binary` loader turns into a `Uint8Array` at bundle time.
declare module 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js';
declare module '*.traineddata' {
  const data: Uint8Array;
  export default data;
}
