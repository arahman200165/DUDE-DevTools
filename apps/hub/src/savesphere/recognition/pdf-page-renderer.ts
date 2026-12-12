import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { isSea } from 'node:sea';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import type { BlobRange } from '../../blobs/blob-store.js';
import { WorkerJobError } from '../../workers/worker-pool.js';
import type { WorkerRunner } from '../../workers/worker-pool.js';
import { DOCUMENT_INPUT_LIMITS } from '../processing/document-extractor.js';
import { PDF_RENDER_WORKER_KIND } from './pdf-render-worker.js';
import { RENDER_MAX_PIXELS } from './pdf-page-render.js';

/**
 * The Hub side of the PDF page renderer (32-SS4, Milestone 986; PD-230). The rendering runs in a CHILD PROCESS of the Hub's worker pool (`pdf-render-worker.ts`), never in the Hub, and it is a different child from the OCR
 * one: the canvas (native memory the heap cap does not bound) is gone before Tesseract starts.
 *
 * - **A size check first.** The PDF ceiling (100 MiB, the document extractor's) is checked against the recorded size BEFORE a byte is copied.
 * - **A heap ceiling AND a wall-clock kill.** 512 MB heap and a 90 s kill: a hostile page that hangs the renderer ends in `timeout`, one that exhausts memory in `out-of-memory`; both are properties of the file and are not retried.
 * - **Concurrency 1.** Renders are serialised here (the pool may run other children); further calls wait their turn.
 * - **Files, not lines.** The PDF is copied to a private directory under `workDir`, the PNG comes back as a file, the directory is removed after every run.
 * - **The rendering component.** `@napi-rs/canvas` is a native addon that cannot go inside the SEA. It ships as a side folder beside the executable (`pdf-canvas/`, staged by `hub:stage` like `cloudflared` and `vec0.dll`); a source or Docker run
 *   resolves it from `node_modules`. `locatePdfCanvasRoot` finds it; without it a scanned page still works and any other page answers `needs-canvas`, which the page job records as "page not rendered: needs the rendering component".
 *
 * Outcomes are values. `retryable: false` is a property of the file (recorded, not retried); `retryable: true` (`crashed`) is a failure of the process.
 */
export const PDF_RENDER_TIMEOUT_MS = 90_000;
export const PDF_RENDER_MEMORY_MB = 512;
/** The side folder staged beside the Hub executable. */
export const PDF_CANVAS_DIR = 'pdf-canvas';

export type RenderFailureCode = 'encrypted' | 'malformed' | 'too-complex' | 'page-out-of-range' | 'needs-canvas' | 'render-failed' | 'too-many-bytes' | 'timeout' | 'out-of-memory' | 'crashed';

export type RenderOutcome =
  | { ok: true; png: Buffer; mode: 'scanned' | 'rendered'; width: number; height: number; reducedResolution: boolean }
  | { ok: false; code: RenderFailureCode; retryable: boolean };

export interface RenderRequest {
  open: (range?: BlobRange) => Promise<Readable>;
  size: number;
  /** 1-based. */
  page: number;
  signal?: AbortSignal;
}

export interface PdfPageRenderer {
  render(request: RenderRequest): Promise<RenderOutcome>;
}

export interface PdfPageRendererOptions {
  workers: WorkerRunner;
  workDir: string;
  /** A directory `@napi-rs/canvas` resolves from; undefined when the rendering component is not installed (scanned pages still work). */
  canvasRoot?: string | undefined;
  timeoutMs?: number;
  memoryLimitMb?: number;
  /** The worker kind to run (default `ocr.render-pdf-page`); specs substitute a misbehaving one. */
  kind?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const REFUSALS = new Set<string>(['encrypted', 'malformed', 'too-complex', 'page-out-of-range', 'needs-canvas', 'render-failed']);
const OUTPUT_MAX_BYTES = 64 * 1024 * 1024;

/**
 * Where `@napi-rs/canvas` can be loaded from, mirroring how the Windows helper is found: beside the executable in the single-executable Hub (`<directory of the executable>/pdf-canvas`, whose `node_modules` holds the package and
 * the platform addon; the installed layout, `hub:stage` copies it there like `vec0.dll`), and the repository root (two levels above `dist/hub`, whose `node_modules` holds it) when running as a Node process from a build. There is no
 * environment or configuration override: the Hub never loads a native addon from a path an environment variable names. Undefined when it is nowhere (then a scanned page still works and any other page needs the component).
 */
export function locatePdfCanvasRoot(deps: { sea?: boolean; execPath?: string; scriptPath?: string; exists?: (file: string) => boolean } = {}): string | undefined {
  const exists = deps.exists ?? existsSync;
  const root = (deps.sea ?? isSea())
    ? path.join(path.dirname(deps.execPath ?? process.execPath), PDF_CANVAS_DIR)
    : path.resolve(path.dirname(deps.scriptPath ?? process.argv[1] ?? '.'), '..', '..');
  return exists(path.join(root, 'node_modules', '@napi-rs', 'canvas', 'package.json')) ? root : undefined;
}

export function createPdfPageRenderer(options: PdfPageRendererOptions): PdfPageRenderer {
  const timeoutMs = options.timeoutMs ?? PDF_RENDER_TIMEOUT_MS;
  const memoryLimitMb = options.memoryLimitMb ?? PDF_RENDER_MEMORY_MB;
  const kind = options.kind ?? PDF_RENDER_WORKER_KIND;
  let tail: Promise<unknown> = Promise.resolve();
  let counter = 0;

  async function runOne(request: RenderRequest): Promise<RenderOutcome> {
    if (request.size > DOCUMENT_INPUT_LIMITS.pdf) return { ok: false, code: 'too-many-bytes', retryable: false };
    await mkdir(options.workDir, { recursive: true });
    const dir = await mkdtemp(path.join(options.workDir, 'r-'));
    counter += 1;
    try {
      const inputPath = path.join(dir, 'original.pdf');
      const outputPath = path.join(dir, 'page.png');
      await pipeline(await request.open(), createWriteStream(inputPath, { flags: 'w' }));
      let outcome: Record<string, unknown> | undefined;
      try {
        const result = await options.workers.run(
          {
            jobId: `render-${process.pid}-${counter}`, kind, attempt: 1, timeoutMs, memoryLimitMb,
            payload: { inputPath, outputPath, page: request.page, ...(options.canvasRoot === undefined ? {} : { canvasRoot: options.canvasRoot }) },
          },
          request.signal === undefined ? {} : { signal: request.signal },
        );
        outcome = isRecord(result.data) ? result.data : undefined;
      } catch (error) {
        if (error instanceof WorkerJobError) {
          if (error.code === 'timeout') return { ok: false, code: 'timeout', retryable: false };
          if (error.code === 'oom') return { ok: false, code: 'out-of-memory', retryable: false };
        }
        return { ok: false, code: 'crashed', retryable: true };
      }
      const verdict = outcome?.['outcome'];
      if (verdict === 'refused') {
        const reason = outcome?.['reason'];
        return { ok: false, code: typeof reason === 'string' && REFUSALS.has(reason) ? (reason as RenderFailureCode) : 'too-complex', retryable: false };
      }
      if (verdict !== 'ok') return { ok: false, code: 'crashed', retryable: true };
      if ((await stat(outputPath)).size > OUTPUT_MAX_BYTES) return { ok: false, code: 'too-complex', retryable: false };
      const mode = outcome?.['mode'] === 'scanned' ? 'scanned' : 'rendered';
      const width = Number(outcome?.['width']);
      const height = Number(outcome?.['height']);
      if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > RENDER_MAX_PIXELS) return { ok: false, code: 'crashed', retryable: true };
      return { ok: true, png: await readFile(outputPath), mode, width, height, reducedResolution: outcome?.['reduced'] === true };
    } catch {
      return { ok: false, code: 'crashed', retryable: true };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  return {
    render(request) {
      const run = tail.then(() => (request.signal?.aborted === true ? ({ ok: false, code: 'crashed', retryable: true } as const) : runOne(request)));
      tail = run.catch(() => undefined);
      return run;
    },
  };
}
