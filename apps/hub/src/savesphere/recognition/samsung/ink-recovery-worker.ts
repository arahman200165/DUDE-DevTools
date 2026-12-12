import { readFile, writeFile } from 'node:fs/promises';
import { PermanentJobError } from '../../../queue/job-error.js';
import type { WorkerJobImplementation } from '../../../workers/job-worker-host.js';
import { recoverPdfPageInk } from './ink-recovery-page.js';

/**
 * The worker-side code of the Samsung ink recovery (32-SS4, Milestone 987; PD-231, PD-236): the implementation of the worker job kind `samsung.recover-pdf-page`, registered in `workers/worker-job-handlers.ts`. The Hub
 * (`ink-recoverer.ts`) copies the PDF into a private work directory and starts this in a child process of the worker pool (heap ceiling, allowlisted environment, wall-clock kill). The child has no database, no secret and no
 * canvas, reads one file and writes one small JSON file of strokes; the answer is a closed outcome. Expected refusals are RETURNED, never thrown: a throw is an unexpected failure the parent treats as retryable.
 */
export const INK_RECOVERY_WORKER_KIND = 'samsung.recover-pdf-page';
export const INK_RECOVERY_INPUT_MAX_BYTES = 100 * 1024 * 1024;
/** The largest strokes file the child writes and the Hub reads (150,000 points at about 16 bytes is 2.4 MB; this is the hard ceiling). */
export const INK_RECOVERY_OUTPUT_MAX_BYTES = 8 * 1024 * 1024;

export interface InkRecoveryPayload { inputPath: string; outputPath: string; page: number }

function parsePayload(payload: unknown): InkRecoveryPayload {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) throw new PermanentJobError('The recovery payload must be an object.');
  const p = payload as Record<string, unknown>;
  if (typeof p['inputPath'] !== 'string' || typeof p['outputPath'] !== 'string' || typeof p['page'] !== 'number' || !Number.isInteger(p['page']) || p['page'] < 1) throw new PermanentJobError('The recovery payload is incomplete.');
  return { inputPath: p['inputPath'], outputPath: p['outputPath'], page: p['page'] };
}

const r2 = (n: number): number => Math.round(n * 100) / 100;

export const inkRecoveryWorker: WorkerJobImplementation = async ({ payload }) => {
  const request = parsePayload(payload);
  const bytes = await readFile(request.inputPath);
  if (bytes.length > INK_RECOVERY_INPUT_MAX_BYTES) return { summary: 'The file is too large.', data: { outcome: 'refused', reason: 'too-complex' } };
  const result = await recoverPdfPageInk({ bytes, page: request.page });
  if (!result.ok) return { summary: 'The page was not recovered.', data: { outcome: 'refused', reason: result.reason } };
  const file = JSON.stringify({ v: 1, width: r2(result.width), height: r2(result.height), counts: result.counts, strokes: result.strokes.filter((s) => s.length >= 2).map((s) => s.flatMap(([x, y]) => [r2(x), r2(y)])) });
  if (Buffer.byteLength(file) > INK_RECOVERY_OUTPUT_MAX_BYTES) return { summary: 'The page holds too much ink.', data: { outcome: 'refused', reason: 'too-complex' } };
  await writeFile(request.outputPath, file, { flag: 'w' });
  return { summary: 'The page was recovered.', data: { outcome: 'ok', strokes: result.strokes.filter((s) => s.length >= 2).length } };
};
