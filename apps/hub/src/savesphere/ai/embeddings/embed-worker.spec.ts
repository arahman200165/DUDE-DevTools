import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { JobResult } from '../../../queue/job-kinds.js';
import { PRODUCTION_WORKER_JOB_HANDLERS } from '../../../workers/worker-job-handlers.js';
import { WorkerJobError } from '../../../workers/worker-pool.js';
import type { WorkerRunRequest, WorkerRunner } from '../../../workers/worker-pool.js';
import { EMBEDDING_DIMENSION, EMBED_CHILD_MAX_PASSAGES, EMBED_THREADS_MAX, EMBED_THREADS_MIN, EMBED_WORKER_KIND, EMBED_WORKER_MEMORY_MB } from './embed-constants.js';
import { capPassageText, EmbedError } from './embed-core.js';
import { createEmbedRunner } from './embed-runner.js';
import { embedWorker, runEmbedRequest } from './embed-worker.js';
import type { EmbedWorkerPayload, EmbedWorkerSeams } from './embed-worker.js';
import type { OrtModule } from './ort-session.js';
import { createPassageTokenizer } from './tokenize.js';

/**
 * Milestone 1028 (PD-254): the `embed.passages` worker kind is registered in the production table, the child class is 384 MB with one child at a time, the child embeds at batch size 1 with the model by path, outcomes
 * are values, and the Hub-side runner turns every failure into a closed code.
 */
const dirs: string[] = [];
afterEach(() => { while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const tmp = (): string => { const d = mkdtempSync(path.join(os.tmpdir(), 'dude-embed-')); dirs.push(d); return d; };

/** One token per character; a fake runtime whose hidden state is [length, 0, ...] so the unit vector is [1, 0, ...]. */
const tokenizer = createPassageTokenizer({ encode: (text) => { const c = [...text]; return { ids: [101, ...c.map((x) => 1000 + x.charCodeAt(0)), 102], tokens: ['[CLS]', ...c, '[SEP]'] }; } });
const runLog: Array<{ length: number }> = [];
const ort: OrtModule = {
  InferenceSession: { async create() { return { inputNames: ['input_ids', 'attention_mask'], outputNames: ['h'], async run(feeds) { const dims = (feeds['input_ids'] as { dims: number[] }).dims; runLog.push({ length: dims[1] as number }); return { h: { dims: [1, dims[1] as number, EMBEDDING_DIMENSION], data: Float32Array.from({ length: (dims[1] as number) * EMBEDDING_DIMENSION }, (_, i) => (i % EMBEDDING_DIMENSION === 0 ? 2 : 0)) } }; } }; } },
  Tensor: class { constructor(readonly type: string, readonly data: BigInt64Array, readonly dims: readonly number[]) {} },
};
const seams: EmbedWorkerSeams = { loadOrt: (root) => (root === undefined ? undefined : ort), loadTokenizer: async () => tokenizer };

function request(dir: string, texts: string[], extra: Partial<EmbedWorkerPayload> = {}): EmbedWorkerPayload {
  writeFileSync(path.join(dir, 'in.json'), JSON.stringify({ texts }));
  return { inputPath: path.join(dir, 'in.json'), outputPath: path.join(dir, 'out.f32'), modelPath: path.join(dir, 'm.onnx'), tokenizerPath: path.join(dir, 't.json'), ortRoot: '/ort', ...extra };
}

describe('the worker kind', () => {
  it('is registered in the production worker table, the 384 MB class, 2 to 4 threads', () => {
    expect(EMBED_WORKER_KIND).toBe('embed.passages');
    expect(PRODUCTION_WORKER_JOB_HANDLERS[EMBED_WORKER_KIND]).toBe(embedWorker);
    expect(EMBED_WORKER_MEMORY_MB).toBe(384);
    expect([EMBED_THREADS_MIN, EMBED_THREADS_MAX]).toEqual([2, 4]);
  });
});

describe('the child (runEmbedRequest)', () => {
  it('embeds each window at batch size 1 and writes one float32 file of unit vectors in order', async () => {
    const dir = tmp();
    runLog.length = 0;
    const data = await runEmbedRequest(request(dir, ['abc', `${'a'.repeat(700)}`, 'z']), seams);
    expect(data).toMatchObject({ outcome: 'ok', dimension: 384, chunksPerPassage: [1, 2, 1], chunks: 4, contentTokens: 3 + 700 + 1 });
    expect(runLog.map((r) => r.length)).toEqual([5, 510 + 2, 190 + 2, 3]);
    const bytes = readFileSync(path.join(dir, 'out.f32'));
    expect(bytes.length).toBe(4 * 384 * 4);
    const flat = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
    for (let i = 0; i < 4; i += 1) expect([flat[i * 384], flat[i * 384 + 1]]).toEqual([1, 0]);
  });

  it('returns closed outcomes instead of throwing: a missing runtime, and requests over the bounds are refused', async () => {
    const dir = tmp();
    expect(await runEmbedRequest(request(dir, ['x'], { ortRoot: undefined as never }), seams)).toEqual({ outcome: 'failed', code: 'runtime-missing', retryable: false });
    await expect(runEmbedRequest(request(dir, new Array(EMBED_CHILD_MAX_PASSAGES + 1).fill('x')), seams)).rejects.toThrow(/1 to 48 passages/);
    await expect(runEmbedRequest(request(dir, []), seams)).rejects.toThrow();
    // More windows than one child may embed (512): refused as too-large, nothing written.
    const many = await runEmbedRequest(request(dir, new Array(EMBED_CHILD_MAX_PASSAGES).fill('y'.repeat(8000))), seams);
    expect(many).toEqual({ outcome: 'failed', code: 'too-large', retryable: false });
  });

  it('ends a request whose window overran the per-chunk budget as a retryable timeout', async () => {
    const dir = tmp();
    const data = await runEmbedRequest(request(dir, ['abc'], { chunkTimeoutMs: 0.0000001 }), { ...seams, loadTokenizer: async () => tokenizer });
    expect(data).toEqual({ outcome: 'failed', code: 'timeout', retryable: true });
  });

  it('caps a passage at 8,000 characters (without splitting a surrogate pair)', () => {
    expect(capPassageText('a'.repeat(9000))).toHaveLength(8000);
    expect(capPassageText(`${'a'.repeat(7999)}😀tail`)).toBe('a'.repeat(7999));
    expect(capPassageText('short')).toBe('short');
  });
});

/** A WorkerRunner that runs the child's code in this process, as the pool's child would, and records the request. */
function inProcessPool(behaviour: 'ok' | 'timeout' | 'oom' | 'crash' | 'failed' = 'ok') {
  const requests: WorkerRunRequest[] = [];
  let running = 0;
  let maxRunning = 0;
  const pool: WorkerRunner = {
    async run(req): Promise<JobResult> {
      requests.push(req);
      running += 1; maxRunning = Math.max(maxRunning, running);
      try {
        await new Promise((r) => setTimeout(r, 5));
        if (behaviour === 'timeout') throw new WorkerJobError('timeout', 'x', true);
        if (behaviour === 'oom') throw new WorkerJobError('oom', 'x', false);
        if (behaviour === 'crash') throw new WorkerJobError('crashed', 'x', true);
        if (behaviour === 'failed') return { summary: 's', data: { outcome: 'failed', code: 'runtime-missing', retryable: false } };
        const data = await runEmbedRequest(req.payload as EmbedWorkerPayload, seams);
        return { summary: 's', data };
      } finally { running -= 1; }
    },
    async shutdown() { /* nothing */ },
  };
  return { pool, requests, maxRunning: () => maxRunning };
}

describe('the Hub-side runner', () => {
  const modelPaths = () => ({ modelPath: '/m/model.onnx', tokenizerPath: '/m/tokenizer.json' });

  it('hands the model BY FILE PATH to a 384 MB child, clamps the threads, splits 100 passages across children and returns the vectors in order', async () => {
    const work = tmp();
    const { pool, requests } = inProcessPool();
    const runner = createEmbedRunner({ workers: pool, workDir: work, modelPaths, ortRoot: '/ort', threads: 16 });
    const texts = Array.from({ length: 100 }, (_, i) => `passage ${i}`);
    const out = await runner.embed(texts);
    expect(out).toHaveLength(100);
    expect(out.every((windows) => windows.length === 1 && windows[0]!.length === 384)).toBe(true);
    expect(requests).toHaveLength(3); // 48 + 48 + 4
    for (const r of requests) {
      expect(r).toMatchObject({ kind: 'embed.passages', memoryLimitMb: 384 });
      expect(r.payload).toMatchObject({ modelPath: '/m/model.onnx', tokenizerPath: '/m/tokenizer.json', ortRoot: '/ort', threads: 4 });
      expect(r.timeoutMs).toBeGreaterThanOrEqual(30_000);
      expect(r.timeoutMs).toBeLessThanOrEqual(240_000);
    }
  });

  it('runs one embed child at a time even for concurrent calls', async () => {
    const { pool, maxRunning } = inProcessPool();
    const runner = createEmbedRunner({ workers: pool, workDir: tmp(), modelPaths, ortRoot: '/ort' });
    await Promise.all([runner.embed(['a']), runner.embed(['b']), runner.embed(['c'])]);
    expect(maxRunning()).toBe(1);
  });

  it('fails closed without starting a child: no model is model-not-installed, no runtime is runtime-missing', async () => {
    const { pool, requests } = inProcessPool();
    await expect(createEmbedRunner({ workers: pool, workDir: tmp(), modelPaths: () => undefined, ortRoot: '/ort' }).embed(['a'])).rejects.toMatchObject({ code: 'model-not-installed', retryable: false });
    await expect(createEmbedRunner({ workers: pool, workDir: tmp(), modelPaths, ortRoot: undefined }).embed(['a'])).rejects.toMatchObject({ code: 'runtime-missing', retryable: false });
    expect(requests).toEqual([]);
  });

  it('maps a kill, an out-of-memory abort, a crash and a child-reported failure to closed codes and removes its scratch directory', async () => {
    for (const [behaviour, expected] of [['timeout', { code: 'timeout', retryable: true }], ['oom', { code: 'out-of-memory', retryable: false }], ['crash', { code: 'crashed', retryable: true }], ['failed', { code: 'runtime-missing', retryable: false }]] as const) {
      const work = tmp();
      const runner = createEmbedRunner({ workers: inProcessPool(behaviour).pool, workDir: work, modelPaths, ortRoot: '/ort' });
      const error = await runner.embed(['a']).catch((e: unknown) => e);
      expect(error, behaviour).toBeInstanceOf(EmbedError);
      expect(error, behaviour).toMatchObject(expected);
      expect(readdirSync(work), behaviour).toEqual([]);
    }
  });
});
