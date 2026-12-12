import { RECOGNITION_LANGUAGE } from '@dude-devtools/savesphere';
import type { DecodedStrokeSet, InkRecognizerAvailability, RecognizedInk } from '@dude-devtools/savesphere';
import type { InkEngineRegistry, InkRecognitionEngine } from './engine.js';
import { OcrEngineError } from './ocr-engine.js';
import type { OcrEngine, OcrEngineRegistry, OcrImageInput } from './ocr-engine.js';
import { OCR_MAX_PIXELS, OCR_RECYCLE_PAGES, OCR_TIMEOUT_MS, OCR_WASM_MAX_MB, OCR_WORKER_MEMORY_MB } from './ocr-limits.js';
import type { OcrRunner } from './ocr-runner.js';
import type { PageRecognition } from './processors.js';
import { renderStrokesToPng } from './stroke-png.js';
import { TESSERACT_CORE_VARIANT, TESSERACT_CORE_VERSION, TESSERACT_MODEL_NAME } from './tesseract-assets.js';

/**
 * Tesseract as the Hub's default OCR engine, and as the handwriting fallback on rendered strokes (32-SS4, Milestone 985; PD-224, PD-229). One engine file, two registrations over the ONE runner (`ocr-runner.ts`):
 *
 * - **`tesseract-ocr`** in the OCR registry (kind `tesseract`, the processor `ocr.tesseract`): an image, scan or rendered page in, text with per-region and per-page confidence out. It is the default on every Hub host,
 *   Windows included, so a Windows Hub and a Docker Hub return the same search results.
 * - **`tesseract`** in the ink registry (kind `tesseract`, the processor `ink.tesseract`): the strokes are rendered to a PNG (`stroke-png.ts`) and read as one image. The Windows ink recognizer is preferred where it
 *   is available; this is what runs everywhere else, and where the Windows helper fails (PD-229).
 *
 * The version is the core's (`7.0.0`), so a new core build is a new identity and never silently replaces text (the owner's "Re-run recognition" does that). `available()` is cheap and never spawns a worker:
 * it says `ready` when this Node supports WebAssembly SIMD (the `simd-lstm` build needs it; every Node 24 target has it) and the engine is not in the cooldown that follows a crash of the worker process. The
 * first real run is the proof that the worker, the core and the model start; a crash puts the engine in a 5-minute cooldown so the registry falls back (to Windows OCR, if registered, or "no engine").
 */
export const TESSERACT_OCR_ENGINE_ID = 'tesseract-ocr';
export const TESSERACT_INK_ENGINE_ID = 'tesseract';
export const TESSERACT_FAILURE_COOLDOWN_MS = 5 * 60_000;

/** The smallest module that uses a 128-bit SIMD instruction (the `wasm-feature-detect` probe). */
const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
export const wasmSimdSupported = (): boolean => { try { return WebAssembly.validate(SIMD_PROBE); } catch { return false; } };

/** The sentence Settings shows beside the engine (a fixed text: no path, no stderr). */
export const TESSERACT_STATUS_NOTE = `English, ${TESSERACT_MODEL_NAME}, core ${TESSERACT_CORE_VERSION} (${TESSERACT_CORE_VARIANT}); a ${OCR_WORKER_MEMORY_MB} MB worker, ${OCR_WASM_MAX_MB} MB WebAssembly cap, images up to ${OCR_MAX_PIXELS / 1_000_000} megapixels, a fresh worker every ${OCR_RECYCLE_PAGES} pages, stopped after ${OCR_TIMEOUT_MS / 1000} seconds.`;

export interface TesseractEngineOptions {
  runner: OcrRunner;
  now?: () => number;
  /** Specs: replaces the SIMD probe. */
  simd?: () => boolean;
  failureCooldownMs?: number;
}

export interface TesseractEngines {
  ocr: OcrEngine;
  ink: InkRecognitionEngine;
  /** Forgets a cooldown (an owner-triggered re-check, and specs). */
  reset(): void;
}

export function createTesseractEngines(options: TesseractEngineOptions): TesseractEngines {
  const now = options.now ?? Date.now;
  const simd = options.simd ?? wasmSimdSupported;
  const cooldownMs = options.failureCooldownMs ?? TESSERACT_FAILURE_COOLDOWN_MS;
  let coolUntil = 0;
  let lastNote: string | undefined;

  const available = async (): Promise<InkRecognizerAvailability> => {
    if (!simd()) { lastNote = 'This Node does not support WebAssembly SIMD, which the recognition core needs.'; return 'unavailable'; }
    if (now() < coolUntil) return 'unavailable';
    lastNote = undefined;
    return 'ready';
  };
  const statusNote = (): string => (lastNote !== undefined ? lastNote : now() < coolUntil ? 'The recognition worker failed to start recently; it is tried again in a few minutes.' : TESSERACT_STATUS_NOTE);

  async function readPage(bytes: Uint8Array, page: number, signal: AbortSignal): Promise<PageRecognition> {
    const outcome = await options.runner.recognize({ bytes, page }, signal);
    if (outcome.ok) return outcome.page;
    // A crashed worker process (not an image's fault) takes the engine out of the set for a while, so the registry falls back instead of retrying into the same failure.
    if (outcome.code === 'crashed') coolUntil = now() + cooldownMs;
    throw new OcrEngineError(outcome.code, outcome.retryable);
  }

  const ocr: OcrEngine = {
    id: TESSERACT_OCR_ENGINE_ID,
    kind: 'tesseract',
    version: TESSERACT_CORE_VERSION,
    language: RECOGNITION_LANGUAGE,
    source: 'hub',
    available,
    statusNote,
    parameters: { core: TESSERACT_CORE_VARIANT, model: TESSERACT_MODEL_NAME, pageSegmentation: 'auto' },
    recognize: (input: OcrImageInput, signal: AbortSignal) => readPage(input.bytes, input.page, signal),
  };

  const ink: InkRecognitionEngine = {
    id: TESSERACT_INK_ENGINE_ID,
    kind: 'tesseract',
    version: TESSERACT_CORE_VERSION,
    language: RECOGNITION_LANGUAGE,
    source: 'hub',
    available,
    statusNote,
    async recognize(strokes: DecodedStrokeSet, signal: AbortSignal): Promise<RecognizedInk> {
      const raster = renderStrokesToPng(strokes.strokes);
      if (raster === undefined) return { lines: [] };
      const page = await readPage(raster.png, 0, signal);
      const lines = page.text.split(/\r?\n/).map((text) => text.trim()).filter((text) => text.length > 0).map((text) => ({ text }));
      return { lines, ...(page.confidence === null ? {} : { confidence: page.confidence }) };
    },
  };

  return { ocr, ink, reset() { coolUntil = 0; lastNote = undefined; } };
}

/** Registers both engines (the Hub's default OCR and the handwriting fallback). Returns them so a caller can keep the handles. */
export function registerTesseractEngines(registries: { ocr: Pick<OcrEngineRegistry, 'register'>; ink: Pick<InkEngineRegistry, 'register'> }, options: TesseractEngineOptions): TesseractEngines {
  const engines = createTesseractEngines(options);
  registries.ocr.register(engines.ocr);
  registries.ink.register(engines.ink);
  return engines;
}
