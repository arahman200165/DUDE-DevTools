import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { WorkerJobError } from '../../workers/worker-pool.js';
import type { WorkerRunner } from '../../workers/worker-pool.js';
import { OCR_RECYCLE_PAGES, OCR_TIMEOUT_MS, OCR_WASM_MAX_MB, OCR_WORKER_MEMORY_MB, checkOcrImage } from './ocr-limits.js';
import { OCR_WORKER_KIND } from './ocr-worker.js';
import type { OcrWorkerResult } from './ocr-worker.js';
import type { PageRecognition } from './processors.js';

/**
 * The Hub side of the OCR engine (32-SS4, Milestone 985; PD-229, PD-236). Tesseract runs in a CHILD PROCESS of the Hub's worker pool (the 512 MB class), never in the Hub:
 *
 * - **Checks first, in the Hub.** The header check (10,000 px a side, 40 MP, 50 MiB) and the Tesseract 25 MP cap run on the bytes before a file is written, so a hostile image never starts a child.
 * - **A recycled child.** At most `recyclePages` (default 10) images go to one child; the next batch starts a fresh process, so the core's memory growth never accumulates. A child that reports a degraded session
 *   (an allocation failure) ends its batch; the image that hit it is `degraded`, the rest are run by the next child.
 * - **A 512 MB heap class, a 384 MB WebAssembly cap and a 120 s wall-clock kill** per child. A kill is `timeout`, an out-of-memory abort `out-of-memory`; both are properties of the image and are not retried. A crash
 *   is `crashed` and is retried by the queue.
 * - **Concurrency 1.** Recognitions are serialised here (the pool may run more children for other work); further calls wait their turn.
 * - **Files, not lines.** Each image goes to a file in a private directory under `workDir` and each page comes back as a file; the directory is removed after every run.
 *
 * Outcomes are values. A refusal (`too-many-bytes`, `unreadable`, `too-wide`, `too-many-pixels`) is a property of the image and is recorded, not retried; `degraded` is a failed run, never a clean result.
 */
export type OcrFailureCode = 'too-many-bytes' | 'unreadable' | 'too-wide' | 'too-many-pixels' | 'degraded' | 'timeout' | 'out-of-memory' | 'crashed' | 'engine-failed';

export type OcrOutcome =
  | { ok: true; page: PageRecognition }
  | { ok: false; code: OcrFailureCode; retryable: boolean };

export interface OcrImageRequest {
  bytes: Uint8Array;
  /** 1-based for a PDF page, 0 for a single image. */
  page: number;
}

export interface OcrRunner {
  /** One image. */
  recognize(request: OcrImageRequest, signal?: AbortSignal): Promise<OcrOutcome>;
  /** Many images, in order, in children of at most `recyclePages` each. One outcome per request. */
  recognizeBatch(requests: readonly OcrImageRequest[], signal?: AbortSignal): Promise<OcrOutcome[]>;
}

export interface OcrRunnerOptions {
  workers: WorkerRunner;
  /** A directory the runner may create private per-run directories in. */
  workDir: string;
  timeoutMs?: number;
  memoryLimitMb?: number;
  wasmMaxMb?: number;
  recyclePages?: number;
  /** The worker kind to run (default `ocr.recognize-images`); specs substitute a misbehaving one. */
  kind?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const PAGE_OUTPUT_MAX_BYTES = 24 * 1024 * 1024;

function parsePage(raw: unknown, page: number): PageRecognition | undefined {
  if (!isRecord(raw) || typeof raw['text'] !== 'string' || !Array.isArray(raw['regions'])) return undefined;
  const confidence = typeof raw['confidence'] === 'number' && Number.isFinite(raw['confidence']) ? raw['confidence'] : null;
  return { page, text: raw['text'], confidence, regions: raw['regions'] as PageRecognition['regions'] };
}

function readResults(data: unknown, expected: number): OcrWorkerResult[] | undefined {
  if (!isRecord(data) || !Array.isArray(data['results']) || data['results'].length !== expected) return undefined;
  const results: OcrWorkerResult[] = [];
  for (const raw of data['results']) {
    if (!isRecord(raw) || typeof raw['outcome'] !== 'string') return undefined;
    results.push({ outcome: raw['outcome'] as OcrWorkerResult['outcome'], ...(typeof raw['reason'] === 'string' ? { reason: raw['reason'] } : {}) });
  }
  return results;
}

const REFUSALS = new Set<string>(['too-many-bytes', 'unreadable', 'too-wide', 'too-many-pixels']);

export function createOcrRunner(options: OcrRunnerOptions): OcrRunner {
  const timeoutMs = options.timeoutMs ?? OCR_TIMEOUT_MS;
  const memoryLimitMb = options.memoryLimitMb ?? OCR_WORKER_MEMORY_MB;
  const wasmMaxMb = options.wasmMaxMb ?? OCR_WASM_MAX_MB;
  const recyclePages = Math.max(1, Math.min(OCR_RECYCLE_PAGES, Math.trunc(options.recyclePages ?? OCR_RECYCLE_PAGES)));
  const kind = options.kind ?? OCR_WORKER_KIND;
  let tail: Promise<unknown> = Promise.resolve();
  let counter = 0;

  /** One child for `batch` (at most `recyclePages` images). Returns one outcome per image, or 'not-run' for the ones the child left. */
  async function runChild(batch: ReadonlyArray<{ index: number; request: OcrImageRequest }>, signal: AbortSignal | undefined): Promise<Array<OcrOutcome | 'not-run'>> {
    await mkdir(options.workDir, { recursive: true });
    const dir = await mkdtemp(path.join(options.workDir, 'o-'));
    counter += 1;
    try {
      const images = batch.map(({ request }, i) => ({ inputPath: path.join(dir, `in-${i}.img`), outputPath: path.join(dir, `out-${i}.json`), page: request.page }));
      for (const [i, { request }] of batch.entries()) await writeFile(images[i]!.inputPath, request.bytes);
      let data: unknown;
      try {
        const result = await options.workers.run(
          { jobId: `ocr-${process.pid}-${counter}`, kind, attempt: 1, timeoutMs, memoryLimitMb, payload: { images, wasmMaxMb, recyclePages } },
          signal === undefined ? {} : { signal },
        );
        data = result.data;
      } catch (error) {
        const code: OcrFailureCode = error instanceof WorkerJobError ? (error.code === 'timeout' ? 'timeout' : error.code === 'oom' ? 'out-of-memory' : 'crashed') : 'crashed';
        return batch.map(() => ({ ok: false as const, code, retryable: code === 'crashed' }));
      }
      const results = readResults(data, batch.length);
      if (results === undefined) return batch.map(() => ({ ok: false as const, code: 'crashed' as const, retryable: true }));
      const outcomes: Array<OcrOutcome | 'not-run'> = [];
      for (const [i, result] of results.entries()) {
        if (result.outcome === 'not-run') { outcomes.push('not-run'); continue; }
        if (result.outcome === 'ok') {
          const { outputPath } = images[i]!;
          try {
            if ((await stat(outputPath)).size > PAGE_OUTPUT_MAX_BYTES) { outcomes.push({ ok: false, code: 'engine-failed', retryable: false }); continue; }
            const page = parsePage(JSON.parse(await readFile(outputPath, 'utf8')) as unknown, batch[i]!.request.page);
            outcomes.push(page === undefined ? { ok: false, code: 'crashed', retryable: true } : { ok: true, page });
          } catch {
            outcomes.push({ ok: false, code: 'crashed', retryable: true });
          }
          continue;
        }
        if (result.outcome === 'degraded') outcomes.push({ ok: false, code: 'degraded', retryable: false });
        else if (result.outcome === 'refused' || result.outcome === 'unreadable') outcomes.push({ ok: false, code: (REFUSALS.has(result.reason ?? '') ? result.reason : 'unreadable') as OcrFailureCode, retryable: false });
        else outcomes.push({ ok: false, code: 'engine-failed', retryable: false });
      }
      return outcomes;
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async function runAll(requests: readonly OcrImageRequest[], signal: AbortSignal | undefined): Promise<OcrOutcome[]> {
    const outcomes: Array<OcrOutcome | undefined> = requests.map(() => undefined);
    let pending: Array<{ index: number; request: OcrImageRequest }> = [];
    requests.forEach((request, index) => {
      // The Hub-side header check: a refused image never starts a child.
      const check = checkOcrImage(request.bytes);
      if (!check.ok) outcomes[index] = { ok: false, code: check.reason, retryable: false };
      else pending.push({ index, request });
    });
    while (pending.length > 0) {
      if (signal?.aborted === true) {
        for (const { index } of pending) outcomes[index] = { ok: false, code: 'crashed', retryable: true };
        break;
      }
      const batch = pending.slice(0, recyclePages);
      const rest = pending.slice(recyclePages);
      const done = await runChild(batch, signal);
      const left: typeof pending = [];
      batch.forEach(({ index }, i) => {
        const outcome = done[i];
        if (outcome === undefined || outcome === 'not-run') left.push(batch[i]!);
        else outcomes[index] = outcome;
      });
      // A child that ran nothing at all cannot make progress: fail the images it left rather than spin.
      if (left.length === batch.length) { for (const { index } of left) outcomes[index] = { ok: false, code: 'crashed', retryable: true }; pending = rest; continue; }
      pending = [...left, ...rest];
    }
    return outcomes.map((o) => o ?? { ok: false, code: 'crashed', retryable: true });
  }

  const serialised = <T>(work: () => Promise<T>): Promise<T> => {
    const run = tail.then(work);
    tail = run.catch(() => undefined);
    return run;
  };

  return {
    recognizeBatch: (requests, signal) => serialised(() => runAll(requests, signal)),
    async recognize(request, signal) {
      const [outcome] = await serialised(() => runAll([request], signal));
      return outcome ?? { ok: false, code: 'crashed', retryable: true };
    },
  };
}
