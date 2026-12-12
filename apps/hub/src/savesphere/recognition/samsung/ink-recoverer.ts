import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import type { BlobRange } from '../../../blobs/blob-store.js';
import { WorkerJobError } from '../../../workers/worker-pool.js';
import type { WorkerRunner } from '../../../workers/worker-pool.js';
import { DOCUMENT_INPUT_LIMITS } from '../../processing/document-extractor.js';
import { RECOVERY_LIMITS } from './ink-recovery.js';
import type { Pt, RecoveryCounts } from './ink-recovery.js';
import { INK_RECOVERY_OUTPUT_MAX_BYTES, INK_RECOVERY_WORKER_KIND } from './ink-recovery-worker.js';

/**
 * The Hub side of the Samsung ink recovery (32-SS4, Milestone 987; PD-231, PD-236): the same shape as the page renderer (`pdf-page-renderer.ts`). The recovery runs in a CHILD PROCESS of the worker pool, never in the Hub; the
 * PDF is copied to a private directory (after a size check against the recorded size), the strokes come back as a small JSON file that is validated here before anything uses it (counts, finite numbers, the engine's own
 * stroke and point ceilings), and the directory is removed after every run. Outcomes are values: `retryable: false` is a property of the file (a closed code, recorded), `retryable: true` (`crashed`) of the process.
 */
export const INK_RECOVERY_TIMEOUT_MS = 60_000;
export const INK_RECOVERY_MEMORY_MB = 512;

export type RecoverFailureCode = 'encrypted' | 'malformed' | 'too-complex' | 'page-out-of-range' | 'too-many-bytes' | 'timeout' | 'out-of-memory' | 'crashed';

export interface RecoveredPage {
  width: number;
  height: number;
  strokes: Pt[][];
  counts: RecoveryCounts;
}

export type RecoverOutcome = ({ ok: true } & RecoveredPage) | { ok: false; code: RecoverFailureCode; retryable: boolean };

export interface RecoverRequest {
  open: (range?: BlobRange) => Promise<Readable>;
  size: number;
  /** 1-based. */
  page: number;
  signal?: AbortSignal;
}

export interface InkPageRecoverer {
  recover(request: RecoverRequest): Promise<RecoverOutcome>;
}

export interface InkRecovererOptions {
  workers: WorkerRunner;
  workDir: string;
  timeoutMs?: number;
  memoryLimitMb?: number;
  /** The worker kind to run (specs substitute a misbehaving one). */
  kind?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const REFUSALS = new Set<string>(['encrypted', 'malformed', 'too-complex', 'page-out-of-range']);
const COUNT_KEYS: ReadonlyArray<keyof RecoveryCounts> = ['operators', 'paintItems', 'penPaths', 'fillPaths', 'strokePaths', 'imageOps', 'skippedBackground', 'skippedTemplateRule', 'skippedPale', 'paired', 'skeleton'];

/** Strict reading of the worker's strokes file; undefined for anything outside the shape or the engine's ceilings. */
export function parseRecoveredStrokes(text: string): RecoveredPage | undefined {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return undefined; }
  if (!isRecord(value) || value['v'] !== 1) return undefined;
  const width = value['width'];
  const height = value['height'];
  if (typeof width !== 'number' || typeof height !== 'number' || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return undefined;
  const rawCounts = value['counts'];
  if (!isRecord(rawCounts)) return undefined;
  const counts = {} as Record<string, number>;
  for (const key of COUNT_KEYS) {
    const n = rawCounts[key];
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) return undefined;
    counts[key] = n;
  }
  const raw = value['strokes'];
  if (!Array.isArray(raw) || raw.length > RECOVERY_LIMITS.maxStrokes) return undefined;
  const strokes: Pt[][] = [];
  let points = 0;
  for (const flat of raw) {
    if (!Array.isArray(flat) || flat.length < 4 || flat.length % 2 !== 0 || flat.length / 2 > RECOVERY_LIMITS.maxPointsPerStroke) return undefined;
    points += flat.length / 2;
    if (points > RECOVERY_LIMITS.maxStrokePoints) return undefined;
    const stroke: Pt[] = [];
    for (let i = 0; i < flat.length; i += 2) {
      const x = flat[i];
      const y = flat[i + 1];
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1e6 || Math.abs(y) > 1e6) return undefined;
      stroke.push([x, y]);
    }
    strokes.push(stroke);
  }
  return { width, height, strokes, counts: counts as unknown as RecoveryCounts };
}

export function createInkRecoverer(options: InkRecovererOptions): InkPageRecoverer {
  const timeoutMs = options.timeoutMs ?? INK_RECOVERY_TIMEOUT_MS;
  const memoryLimitMb = options.memoryLimitMb ?? INK_RECOVERY_MEMORY_MB;
  const kind = options.kind ?? INK_RECOVERY_WORKER_KIND;
  let tail: Promise<unknown> = Promise.resolve();
  let counter = 0;

  async function runOne(request: RecoverRequest): Promise<RecoverOutcome> {
    if (request.size > DOCUMENT_INPUT_LIMITS.pdf) return { ok: false, code: 'too-many-bytes', retryable: false };
    await mkdir(options.workDir, { recursive: true });
    const dir = await mkdtemp(path.join(options.workDir, 'v-'));
    counter += 1;
    try {
      const inputPath = path.join(dir, 'original.pdf');
      const outputPath = path.join(dir, 'strokes.json');
      await pipeline(await request.open(), createWriteStream(inputPath, { flags: 'w' }));
      let outcome: Record<string, unknown> | undefined;
      try {
        const result = await options.workers.run(
          { jobId: `recover-${process.pid}-${counter}`, kind, attempt: 1, timeoutMs, memoryLimitMb, payload: { inputPath, outputPath, page: request.page } },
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
        return { ok: false, code: typeof reason === 'string' && REFUSALS.has(reason) ? (reason as RecoverFailureCode) : 'too-complex', retryable: false };
      }
      if (verdict !== 'ok') return { ok: false, code: 'crashed', retryable: true };
      if ((await stat(outputPath)).size > INK_RECOVERY_OUTPUT_MAX_BYTES) return { ok: false, code: 'too-complex', retryable: false };
      const parsed = parseRecoveredStrokes(await readFile(outputPath, 'utf8'));
      return parsed === undefined ? { ok: false, code: 'too-complex', retryable: false } : { ok: true, ...parsed };
    } catch {
      return { ok: false, code: 'crashed', retryable: true };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  return {
    recover(request) {
      const run = tail.then(() => (request.signal?.aborted === true ? ({ ok: false, code: 'crashed', retryable: true } as const) : runOne(request)));
      tail = run.catch(() => undefined);
      return run;
    },
  };
}
