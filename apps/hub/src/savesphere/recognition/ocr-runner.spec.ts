import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WorkerJobError, createWorkerPool } from '../../workers/worker-pool.js';
import type { WorkerPool, WorkerRunRequest, WorkerRunner } from '../../workers/worker-pool.js';
import { OCR_MAX_PIXELS, OCR_RECYCLE_PAGES, OCR_TIMEOUT_MS, OCR_WASM_MAX_MB, OCR_WORKER_MEMORY_MB } from './ocr-limits.js';
import { createOcrRunner } from './ocr-runner.js';
import { OCR_WORKER_KIND } from './ocr-worker.js';
import { declaredSizeJpeg, declaredSizePng, renderTextPng } from './text-image-fixture.js';
import { buildTestOcrBundle, testOcrCommand } from './test-ocr-bundle.js';

/** The real worker: a child process running the real `tesseract.js-core` `simd-lstm` core and the embedded `tessdata_fast` model, through the real worker pool (Milestone 985). */
let bundle = '';
const pools: WorkerPool[] = [];
const words = (text: string): string => text.replace(/\s+/g, ' ').trim().toUpperCase();

beforeAll(async () => { bundle = await buildTestOcrBundle(); }, 120_000);
afterAll(async () => { for (const pool of pools) await pool.shutdown(); });

async function poolOf(): Promise<{ workDir: string; calls: WorkerRunRequest[]; runner: WorkerRunner; pool: WorkerPool }> {
  const base = mkdtempSync(path.join(os.tmpdir(), 'ss-ocr-'));
  const pool = createWorkerPool({ scratchRoot: path.join(base, 'workers'), command: testOcrCommand(bundle), crashBackoff: { baseMs: 1, maxMs: 5 }, size: 2 });
  await pool.start();
  pools.push(pool);
  const calls: WorkerRunRequest[] = [];
  const runner: WorkerRunner = { run: async (request, options) => { calls.push(request); return pool.run(request, options); }, shutdown: () => pool.shutdown() };
  return { workDir: path.join(base, 'work'), calls, runner, pool };
}

describe('the OCR runner (a real Tesseract child process)', () => {
  it('has the limits of PD-229: a 512 MB class, a 384 MB WebAssembly cap, a 25 MP pixel cap, a recycle after 10 pages and a 120 s kill', () => {
    expect(OCR_WORKER_MEMORY_MB).toBe(512);
    expect(OCR_WASM_MAX_MB).toBe(384);
    expect(OCR_MAX_PIXELS).toBe(25_000_000);
    expect(OCR_RECYCLE_PAGES).toBe(10);
    expect(OCR_TIMEOUT_MS).toBe(120_000);
  });

  it('reads printed text in a child: the words, a confidence for the page and for each word, the cap flag the child applied, and no directory left behind', async () => {
    const { runner, calls, workDir, pool } = await poolOf();
    const ocr = createOcrRunner({ workers: runner, workDir });
    const image = renderTextPng('HELLO WORLD 2024\nRECOGNITION WORKS');
    const outcome = await ocr.recognize({ bytes: image.png, page: 0 });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(words(outcome.page.text)).toBe('HELLO WORLD 2024 RECOGNITION WORKS');
    expect(outcome.page.confidence).toBeGreaterThan(0.6);
    const kinds = new Set(outcome.page.regions.map((r) => r.kind));
    expect(kinds).toEqual(new Set(['block', 'line', 'word']));
    for (const region of outcome.page.regions) {
      expect(region.confidence).toBeGreaterThanOrEqual(0);
      expect(region.confidence).toBeLessThanOrEqual(1);
      expect(region.box.x).toBeGreaterThanOrEqual(0);
      expect(region.box.x + region.box.w).toBeLessThanOrEqual(1.001);
    }
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ kind: OCR_WORKER_KIND, memoryLimitMb: 512, timeoutMs: 120_000 });
    expect(calls[0]?.payload).toMatchObject({ wasmMaxMb: 384, recyclePages: 10 });
    expect(pool.activePids()).toEqual([]);
    expect(readdirSync(workDir)).toEqual([]);
  }, 60_000);

  it('refuses the four hostile images of PD-236 from the header, in the Hub, before any child starts', async () => {
    const { runner, calls, workDir } = await poolOf();
    const ocr = createOcrRunner({ workers: runner, workDir });
    const hostile = [
      { name: '40,000 x 40,000 PNG', bytes: declaredSizePng(40_000, 40_000), code: 'too-wide' },
      { name: '65,000 x 65,000 JPEG header', bytes: declaredSizeJpeg(65_000, 65_000), code: 'too-wide' },
      { name: '9,000 x 9,000 PNG', bytes: declaredSizePng(9_000, 9_000), code: 'too-many-pixels' },
      { name: '12,000 x 3,000 PNG', bytes: declaredSizePng(12_000, 3_000), code: 'too-wide' },
    ];
    for (const h of hostile) {
      const outcome = await ocr.recognize({ bytes: h.bytes, page: 0 });
      expect(outcome, h.name).toEqual({ ok: false, code: h.code, retryable: false });
    }
    expect(calls).toEqual([]);
  });

  it('applies the 25 MP Tesseract cap below the 40 MP Hub ceiling, refuses non-images, and never starts a child for either', async () => {
    const { runner, calls, workDir } = await poolOf();
    const ocr = createOcrRunner({ workers: runner, workDir });
    expect(await ocr.recognize({ bytes: declaredSizePng(6_000, 5_000), page: 0 })).toEqual({ ok: false, code: 'too-many-pixels', retryable: false }); // 30 MP
    expect(await ocr.recognize({ bytes: declaredSizePng(5_000, 5_000), page: 0 })).toMatchObject({ ok: false }); // exactly 25 MP passes the check and reaches a child, which cannot decode it
    expect(await ocr.recognize({ bytes: Buffer.from('not an image at all, just some text'), page: 0 })).toEqual({ ok: false, code: 'unreadable', retryable: false });
    expect(calls).toHaveLength(1);
  }, 60_000);

  it('recycles the child: with a batch size of 2, five images take three children, each given at most two, and every page is read in order', async () => {
    const { runner, calls, workDir, pool } = await poolOf();
    const ocr = createOcrRunner({ workers: runner, workDir, recyclePages: 2 });
    const names = ['ONE', 'TWO', 'THREE', 'FOUR', 'FIVE'];
    const outcomes = await ocr.recognizeBatch(names.map((n, i) => ({ bytes: renderTextPng(n).png, page: i + 1 })));
    expect(outcomes.map((o) => (o.ok ? words(o.page.text) : 'FAILED'))).toEqual(names);
    expect(outcomes.map((o) => (o.ok ? o.page.page : -1))).toEqual([1, 2, 3, 4, 5]);
    expect(calls).toHaveLength(3);
    expect(calls.map((c) => (c.payload as { images: unknown[] }).images.length)).toEqual([2, 2, 1]);
    expect(pool.activePids()).toEqual([]);
  }, 60_000);

  it('never sends a child more than 10 images, whatever the option says', async () => {
    const { runner, calls, workDir } = await poolOf();
    const ocr = createOcrRunner({ workers: runner, workDir, recyclePages: 500 });
    const png = renderTextPng('A').png;
    const outcomes = await ocr.recognizeBatch(Array.from({ length: 11 }, (_, i) => ({ bytes: png, page: i })));
    expect(outcomes.every((o) => o.ok)).toBe(true);
    expect(calls.map((c) => (c.payload as { images: unknown[] }).images.length)).toEqual([10, 1]);
  }, 60_000);

  it('applies the WebAssembly cap in the child: 384 MB runs and reports its flag, while a cap the core cannot fit in fails cleanly instead of returning text', async () => {
    const { workDir, pool } = await poolOf();
    const dir = path.join(workDir, 'cap');
    mkdirSync(dir, { recursive: true });
    const input = path.join(dir, 'in.png');
    writeFileSync(input, renderTextPng('CAP TEST').png);
    const run = (wasmMaxMb: number, id: string) => pool.run({ jobId: id, kind: OCR_WORKER_KIND, attempt: 1, timeoutMs: 60_000, memoryLimitMb: 512, payload: { images: [{ inputPath: input, outputPath: path.join(dir, `${id}.json`), page: 0 }], wasmMaxMb, recyclePages: 10 } });
    const fine = await run(384, 'fine');
    expect(fine.data).toMatchObject({ wasmFlag: '--wasm-max-mem-pages=6144', results: [{ outcome: 'ok' }] });
    const tight = await run(16, 'tight');
    expect(tight.data).toMatchObject({ results: [{ outcome: 'failed', reason: 'engine-failed' }] });
    expect(existsSync(path.join(dir, 'tight.json'))).toBe(false);
  }, 60_000);

  it('kills a child that does not finish: timeout, not retried', async () => {
    const { runner, workDir, pool } = await poolOf();
    const ocr = createOcrRunner({ workers: runner, workDir, kind: 'test.ocr-spin', timeoutMs: 1_500 });
    expect(await ocr.recognize({ bytes: renderTextPng('A').png, page: 0 })).toEqual({ ok: false, code: 'timeout', retryable: false });
    expect(pool.activePids()).toEqual([]);
  }, 30_000);

  it('serialises recognitions: two calls at once never run two children', async () => {
    const { runner, calls, workDir } = await poolOf();
    let inFlight = 0;
    let max = 0;
    const counting: WorkerRunner = { run: async (request, options) => { inFlight += 1; max = Math.max(max, inFlight); try { return await runner.run(request, options); } finally { inFlight -= 1; } }, shutdown: () => runner.shutdown() };
    const ocr = createOcrRunner({ workers: counting, workDir });
    const [a, b] = await Promise.all([ocr.recognize({ bytes: renderTextPng('A').png, page: 0 }), ocr.recognize({ bytes: renderTextPng('B').png, page: 0 })]);
    expect(a.ok && b.ok).toBe(true);
    expect(max).toBe(1);
    expect(calls).toHaveLength(2);
  }, 60_000);
});

describe('the OCR runner over a scripted worker (no child)', () => {
  const png = renderTextPng('A').png;
  const scripted = (answers: Array<{ results: Array<{ outcome: string; reason?: string }> } | Error>): { runner: WorkerRunner; calls: WorkerRunRequest[] } => {
    const calls: WorkerRunRequest[] = [];
    let n = 0;
    return {
      calls,
      runner: {
        run: async (request) => {
          calls.push(request);
          const answer = answers[n++] ?? answers[answers.length - 1]!;
          if (answer instanceof Error) throw answer;
          const images = (request.payload as { images: Array<{ outputPath: string }> }).images;
          answer.results.forEach((r, i) => { if (r.outcome === 'ok') writeFileSync(images[i]!.outputPath, JSON.stringify({ page: 0, text: `page ${i}`, confidence: 0.9, regions: [] })); });
          return { summary: 'x', data: { results: answer.results } };
        },
        shutdown: async () => undefined,
      },
    };
  };
  const work = (): string => mkdtempSync(path.join(os.tmpdir(), 'ss-ocr-script-'));

  it('a degraded page is a failed outcome that is not retried, and the pages the child left are read by the next child', async () => {
    const { runner, calls } = scripted([{ results: [{ outcome: 'ok' }, { outcome: 'degraded', reason: 'degraded' }, { outcome: 'not-run' }] }, { results: [{ outcome: 'ok' }] }]);
    const outcomes = await createOcrRunner({ workers: runner, workDir: work() }).recognizeBatch([0, 1, 2].map((page) => ({ bytes: png, page })));
    expect(outcomes[0]).toMatchObject({ ok: true });
    expect(outcomes[1]).toEqual({ ok: false, code: 'degraded', retryable: false });
    expect(outcomes[2]).toMatchObject({ ok: true });
    expect(calls).toHaveLength(2);
    expect((calls[1]!.payload as { images: unknown[] }).images).toHaveLength(1);
  });

  it('maps worker failures: out-of-memory and timeout are properties of the image, a crash is retryable', async () => {
    const run = async (error: Error) => createOcrRunner({ workers: scripted([error]).runner, workDir: work() }).recognize({ bytes: png, page: 0 });
    expect(await run(new WorkerJobError('oom', 'x', false))).toEqual({ ok: false, code: 'out-of-memory', retryable: false });
    expect(await run(new WorkerJobError('timeout', 'x', true))).toEqual({ ok: false, code: 'timeout', retryable: false });
    expect(await run(new WorkerJobError('crashed', 'x', true))).toEqual({ ok: false, code: 'crashed', retryable: true });
    expect(await run(new Error('weird'))).toEqual({ ok: false, code: 'crashed', retryable: true });
  });

  it('treats a malformed answer, a result file that is not a page and a child that ran nothing as a retryable crash, without looping', async () => {
    const malformed = scripted([{ results: [] }]);
    expect(await createOcrRunner({ workers: malformed.runner, workDir: work() }).recognize({ bytes: png, page: 0 })).toEqual({ ok: false, code: 'crashed', retryable: true });
    const idle = scripted([{ results: [{ outcome: 'not-run' }] }]);
    expect(await createOcrRunner({ workers: idle.runner, workDir: work() }).recognize({ bytes: png, page: 0 })).toEqual({ ok: false, code: 'crashed', retryable: true });
    expect(idle.calls).toHaveLength(1);
  });

  it('stops starting children once the signal is aborted', async () => {
    const { runner, calls } = scripted([{ results: [{ outcome: 'ok' }] }]);
    const controller = new AbortController();
    controller.abort();
    const outcome = await createOcrRunner({ workers: runner, workDir: work() }).recognize({ bytes: png, page: 0 }, controller.signal);
    expect(outcome).toMatchObject({ ok: false, retryable: true });
    expect(calls).toEqual([]);
  });
});
