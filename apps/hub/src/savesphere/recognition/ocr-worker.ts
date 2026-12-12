import { readFile, writeFile } from 'node:fs/promises';
import { PermanentJobError } from '../../queue/job-error.js';
import type { WorkerJobImplementation } from '../../workers/job-worker-host.js';
import { OCR_MAX_PIXELS, OCR_RECYCLE_PAGES, OCR_WASM_MAX_MB, checkOcrImage } from './ocr-limits.js';
import { loadEmbeddedCore, loadEmbeddedModel } from './tesseract-assets.js';
import { TesseractDegradedError, TesseractImageError, createTesseractSession } from './tesseract-session.js';
import type { TesseractSession, TesseractSessionOptions } from './tesseract-session.js';

/**
 * The worker-side code of the OCR engine (32-SS4, Milestone 985; PD-229, PD-236): the implementation of the worker job kind `ocr.recognize-images`, registered in `workers/worker-job-handlers.ts`. It is the 512 MB
 * worker class: the Hub (`ocr-runner.ts`) starts it with `--max-old-space-size=512`, and BEFORE the core is instantiated it sets `--wasm-max-mem-pages` (384 MB), because Tesseract's memory is WebAssembly linear
 * memory and Leptonica's pixel buffers, which the V8 heap limit does not bound.
 *
 * - **One child, a few pages.** A child reads at most `OCR_RECYCLE_PAGES` (10) images and exits; the runner starts the next one for the rest, so the slow memory growth of the core never accumulates (196 to 272 MB
 *   over 12 pages in the Milestone 964 measurement). A request for more is refused here whatever the Hub says.
 * - **The header check runs again here** (the Hub ran it first): a stated size over the limits, or over the 25 MP Tesseract cap, is refused before a decoder sees the image.
 * - **Files, not lines.** Each input is a file in the child's private directory and each result is written to its output file (a result line is capped at 1 MiB); the answer is a small closed outcome per image.
 * - **A degraded session ends the child.** Once the core has printed an allocation failure (`pixdata_malloc fail`) the image that was running is reported `degraded` and every later image `not-run`; the runner
 *   starts a fresh child for those. Expected refusals are RETURNED, never thrown: a throw is an unexpected failure and is retried, and a retried bomb is still a bomb.
 */
export const OCR_WORKER_KIND = 'ocr.recognize-images';

export interface OcrWorkerImage { inputPath: string; outputPath: string; page: number }
export interface OcrWorkerPayload { images: OcrWorkerImage[]; wasmMaxMb: number; recyclePages: number }

export const OCR_IMAGE_OUTCOMES = ['ok', 'refused', 'unreadable', 'degraded', 'failed', 'not-run'] as const;
export type OcrImageOutcome = (typeof OCR_IMAGE_OUTCOMES)[number];
export interface OcrWorkerResult { outcome: OcrImageOutcome; reason?: string }

function parsePayload(payload: unknown): OcrWorkerPayload {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) throw new PermanentJobError('The OCR payload must be an object.');
  const p = payload as Record<string, unknown>;
  const images = p['images'];
  if (!Array.isArray(images) || images.length === 0 || images.length > OCR_RECYCLE_PAGES) throw new PermanentJobError(`The OCR payload must name between 1 and ${OCR_RECYCLE_PAGES} images.`);
  const parsed = images.map((raw): OcrWorkerImage => {
    const o = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
    if (typeof o['inputPath'] !== 'string' || typeof o['outputPath'] !== 'string' || !Number.isInteger(o['page']) || (o['page'] as number) < 0) throw new PermanentJobError('An OCR image entry is incomplete.');
    return { inputPath: o['inputPath'], outputPath: o['outputPath'], page: o['page'] as number };
  });
  const wasmMaxMb = p['wasmMaxMb'];
  const recyclePages = p['recyclePages'];
  return {
    images: parsed,
    wasmMaxMb: typeof wasmMaxMb === 'number' && Number.isFinite(wasmMaxMb) ? Math.min(OCR_WASM_MAX_MB, Math.max(16, wasmMaxMb)) : OCR_WASM_MAX_MB,
    recyclePages: typeof recyclePages === 'number' && Number.isInteger(recyclePages) && recyclePages >= 1 ? Math.min(OCR_RECYCLE_PAGES, recyclePages) : OCR_RECYCLE_PAGES,
  };
}

/** Reads the images through a session and writes the results; the testable heart of the worker (a spec passes a fake core). */
export async function recognizeImages(payload: OcrWorkerPayload, sessionOptions: TesseractSessionOptions): Promise<{ results: OcrWorkerResult[]; pages: number; appliedFlag: string | undefined }> {
  const results: OcrWorkerResult[] = payload.images.map(() => ({ outcome: 'not-run' as const }));
  let session: TesseractSession | undefined;
  let ran = 0;
  try {
    for (const [index, image] of payload.images.entries()) {
      if (ran >= payload.recyclePages) break;
      const bytes = await readFile(image.inputPath);
      const check = checkOcrImage(bytes);
      if (!check.ok) { results[index] = { outcome: 'refused', reason: check.reason }; continue; }
      try {
        session ??= await createTesseractSession({ ...sessionOptions, wasmMaxMb: payload.wasmMaxMb });
        ran += 1;
        const page = session.recognize(bytes, image.page);
        await writeFile(image.outputPath, JSON.stringify(page), { encoding: 'utf8', flag: 'w' });
        results[index] = { outcome: 'ok' };
      } catch (error) {
        if (error instanceof TesseractImageError) { results[index] = { outcome: 'unreadable', reason: 'unreadable' }; continue; }
        if (error instanceof TesseractDegradedError || session?.degraded === true) { results[index] = { outcome: 'degraded', reason: 'degraded' }; break; }
        results[index] = { outcome: 'failed', reason: 'engine-failed' };
        break;
      }
    }
  } finally {
    session?.end();
  }
  return { results, pages: session?.pages ?? 0, appliedFlag: session?.appliedFlag };
}

export const ocrWorker: WorkerJobImplementation = async ({ payload }) => {
  const request = parsePayload(payload);
  const { results, pages, appliedFlag } = await recognizeImages(request, { loadCore: loadEmbeddedCore, loadModel: loadEmbeddedModel });
  const ok = results.filter((r) => r.outcome === 'ok').length;
  return { summary: `${ok} of ${results.length} images read.`, data: { results, pages, wasmFlag: appliedFlag ?? null, maxPixels: OCR_MAX_PIXELS } };
};
