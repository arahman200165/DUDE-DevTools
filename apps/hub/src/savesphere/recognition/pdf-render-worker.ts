import { readFile, writeFile } from 'node:fs/promises';
import { PermanentJobError } from '../../queue/job-error.js';
import type { WorkerJobImplementation } from '../../workers/job-worker-host.js';
import { renderPdfPage } from './pdf-page-render.js';

/**
 * The worker-side code of the PDF page renderer (32-SS4, Milestone 986; PD-230): the implementation of the worker job kind `ocr.render-pdf-page`, registered in `workers/worker-job-handlers.ts`. The Hub
 * (`pdf-page-renderer.ts`) copies the PDF into a private work directory and starts this in a child process of the worker pool (the Hub executable re-spawned as `--internal-worker job`, a heap ceiling, an
 * allowlisted environment, a wall-clock kill). The child has no database and no secret, reads one file and writes one PNG; the answer is a small closed outcome. Expected refusals are RETURNED, never thrown: a throw
 * is an unexpected failure the parent treats as retryable, and a retried hostile file is still hostile.
 */
export const PDF_RENDER_WORKER_KIND = 'ocr.render-pdf-page';
/** The largest PDF the child reads, whatever the parent says (the document extractor's ceiling). */
export const PDF_RENDER_INPUT_MAX_BYTES = 100 * 1024 * 1024;

export interface PdfRenderPayload {
  inputPath: string;
  outputPath: string;
  page: number;
  /** A directory `@napi-rs/canvas` resolves from; absent when the rendering component is not installed. */
  canvasRoot?: string;
}

function parsePayload(payload: unknown): PdfRenderPayload {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) throw new PermanentJobError('The render payload must be an object.');
  const p = payload as Record<string, unknown>;
  if (typeof p['inputPath'] !== 'string' || typeof p['outputPath'] !== 'string' || typeof p['page'] !== 'number' || !Number.isInteger(p['page']) || p['page'] < 1) throw new PermanentJobError('The render payload is incomplete.');
  return { inputPath: p['inputPath'], outputPath: p['outputPath'], page: p['page'], ...(typeof p['canvasRoot'] === 'string' ? { canvasRoot: p['canvasRoot'] } : {}) };
}

export const pdfRenderWorker: WorkerJobImplementation = async ({ payload }) => {
  const request = parsePayload(payload);
  const bytes = await readFile(request.inputPath);
  if (bytes.length > PDF_RENDER_INPUT_MAX_BYTES) return { summary: 'The file is too large.', data: { outcome: 'refused', reason: 'too-complex' } };
  const result = await renderPdfPage({ bytes, page: request.page, canvasRoot: request.canvasRoot });
  if (!result.ok) return { summary: 'The page was not rendered.', data: { outcome: 'refused', reason: result.reason } };
  await writeFile(request.outputPath, result.png, { flag: 'w' });
  return { summary: 'The page was rendered.', data: { outcome: 'ok', mode: result.mode, width: result.width, height: result.height, reduced: result.reducedResolution, dpi: result.effectiveDpi } };
};
