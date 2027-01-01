import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { quantizeInt8, VECTOR_DEFAULT_INT8_SCALE } from '../vectors/vector-constants.js';
import { clampThreads, createEmbedSession, loadOrt, locateOrtRoot, poolAndNormalize } from './ort-session.js';
import type { OrtModule } from './ort-session.js';

/** Milestone 1028 (PD-254, PD-255): pooling and normalizing exactly as the spike's `lib-embed.mjs` does, the session options (path, batch 1, 2 to 4 threads) and the quantization the vector store applies to the result. */
const norm = (v: ArrayLike<number>): number => Math.sqrt([...(v as number[])].reduce((s, x) => s + x * x, 0));

describe('poolAndNormalize', () => {
  // Three tokens, dimension 4.
  const hidden = [3, 0, 4, 0, /**/ 1, 1, 1, 1, /**/ 0, 2, 0, 2];
  it('CLS pooling takes the first token and L2-normalizes it', () => {
    const v = poolAndNormalize(hidden, 3, 4, 'cls');
    expect([...v].map((x) => +x.toFixed(6))).toEqual([0.6, 0, 0.8, 0]);
    expect(norm(v)).toBeCloseTo(1, 6);
  });
  it('mean pooling averages the tokens, then normalizes', () => {
    const v = poolAndNormalize(hidden, 3, 4, 'mean');
    const mean = [4 / 3, 1, 5 / 3, 1];
    const n = Math.sqrt(mean.reduce((s, x) => s + x * x, 0));
    mean.forEach((x, i) => expect(v[i]).toBeCloseTo(x / n, 6));
    expect(norm(v)).toBeCloseTo(1, 6);
  });
  it('defaults to CLS (the model\'s own pooling) and keeps a zero vector zero, never NaN', () => {
    expect([...poolAndNormalize(hidden, 3, 4)]).toEqual([...poolAndNormalize(hidden, 3, 4, 'cls')]);
    expect([...poolAndNormalize([0, 0, 0, 0], 1, 4)]).toEqual([0, 0, 0, 0]);
  });
  it('quantizes consistently with the vector store: a unit vector fills the int8 range with the fixed global scale and the cosine survives', () => {
    const a = poolAndNormalize([0.5, -0.5, 0.5, 0.4, 0.1, 0.2, -0.3, 0.05], 1, 8);
    const b = poolAndNormalize([0.4, -0.5, 0.45, 0.5, 0.1, 0.25, -0.25, 0.1], 1, 8);
    const qa = quantizeInt8(a, VECTOR_DEFAULT_INT8_SCALE);
    const qb = quantizeInt8(b, VECTOR_DEFAULT_INT8_SCALE);
    expect(Math.max(...[...qa].map(Math.abs))).toBeGreaterThan(60);
    expect(Math.max(...[...qa].map(Math.abs))).toBeLessThanOrEqual(127);
    const dot = (x: ArrayLike<number>, y: ArrayLike<number>): number => [...(x as number[])].reduce((s, v, i) => s + v * (y[i] as number), 0);
    const cosFloat = dot(a, b);
    const cosInt = dot(qa, qb) / (norm(qa) * norm(qb));
    expect(Math.abs(cosFloat - cosInt)).toBeLessThan(0.02);
  });
});

describe('loadOrt', () => {
  it('switches ONNX Runtime telemetry off before the add-on is loaded, whatever the environment said', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'dude-devtools-ort-env-'));
    const saved = process.env['ORT_DISABLE_TELEMETRY'];
    try {
      const dir = path.join(root, 'node_modules', 'onnxruntime-node');
      mkdirSync(dir, { recursive: true });
      // A stand-in add-on that records what it saw at load time.
      writeFileSync(path.join(dir, 'index.js'), 'exports.seen = process.env.ORT_DISABLE_TELEMETRY; exports.InferenceSession = { create() {} }; exports.Tensor = function () {};');
      process.env['ORT_DISABLE_TELEMETRY'] = '0';
      expect((loadOrt(root) as unknown as { seen: string }).seen).toBe('1');
    } finally {
      if (saved === undefined) delete process.env['ORT_DISABLE_TELEMETRY'];
      else process.env['ORT_DISABLE_TELEMETRY'] = saved;
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('clampThreads', () => {
  it('keeps 2 to 4 and defaults to 4', () => {
    expect([clampThreads(1), clampThreads(2), clampThreads(3.9), clampThreads(4), clampThreads(16), clampThreads(undefined), clampThreads(Number.NaN)]).toEqual([2, 2, 3, 4, 4, 4, 4]);
  });
});

describe('createEmbedSession (a fake ONNX Runtime)', () => {
  function fakeOrt(inputNames: string[]) {
    const seen: { path?: string; options?: Record<string, unknown>; feeds: Array<Record<string, { type: string; dims: readonly number[] }>> } = { feeds: [] };
    const ort: OrtModule = {
      InferenceSession: {
        async create(modelPath, options) {
          seen.path = modelPath; seen.options = options;
          return { inputNames, outputNames: ['last_hidden_state'], async run(feeds) {
            const first = feeds['input_ids'] as { dims: readonly number[] };
            seen.feeds.push(Object.fromEntries(Object.entries(feeds).map(([k, v]) => [k, { type: 'int64', dims: (v as { dims: readonly number[] }).dims }])));
            const length = first.dims[1] as number;
            return { last_hidden_state: { dims: [1, length, 4], data: Float32Array.from({ length: length * 4 }, (_, i) => (i < 4 ? [3, 0, 4, 0][i]! : 1)) } };
          } };
        },
      },
      Tensor: class { constructor(readonly type: string, readonly data: BigInt64Array, readonly dims: readonly number[]) {} },
    };
    return { ort, seen };
  }

  it('loads the model by FILE PATH with the CPU provider, sequential execution and the clamped threads, and runs batch size 1', async () => {
    const { ort, seen } = fakeOrt(['input_ids', 'attention_mask', 'token_type_ids']);
    const session = await createEmbedSession({ ort, modelPath: '/models/m.onnx', threads: 9, dimension: 4 });
    expect(seen.path).toBe('/models/m.onnx');
    expect(seen.options).toMatchObject({ executionProviders: ['cpu'], intraOpNumThreads: 4, interOpNumThreads: 1, executionMode: 'sequential', graphOptimizationLevel: 'all' });
    const v = await session.embedWindow([101, 7, 8, 102]);
    expect([...v].map((x) => +x.toFixed(6))).toEqual([0.6, 0, 0.8, 0]);
    expect(seen.feeds[0]).toEqual({ input_ids: { type: 'int64', dims: [1, 4] }, attention_mask: { type: 'int64', dims: [1, 4] }, token_type_ids: { type: 'int64', dims: [1, 4] } });
    await expect(session.embedWindow([1])).rejects.toThrow(RangeError);
    await expect(session.embedWindow(new Array(513).fill(5))).rejects.toThrow(RangeError);
  });

  it('omits token_type_ids when the model has no such input', async () => {
    const { ort, seen } = fakeOrt(['input_ids', 'attention_mask']);
    const session = await createEmbedSession({ ort, modelPath: 'm.onnx', dimension: 4 });
    await session.embedWindow([101, 102]);
    expect(Object.keys(seen.feeds[0]!)).toEqual(['input_ids', 'attention_mask']);
  });
});

describe('locateOrtRoot', () => {
  it('finds the side folder beside the executable in the SEA, the folder beside the bundle in Docker, and the repository root from a build', () => {
    const only = (...dirs: string[]) => (file: string): boolean => dirs.some((d) => file.replaceAll('\\', '/') === `${d}/node_modules/onnxruntime-node/package.json`);
    expect(locateOrtRoot({ sea: true, execPath: '/hub/dude-devtools-hub.exe', exists: only('/hub/ort-native') })?.replaceAll('\\', '/')).toBe('/hub/ort-native');
    expect(locateOrtRoot({ sea: true, execPath: '/hub/dude-devtools-hub.exe', exists: only('/repo') })).toBeUndefined();
    expect(locateOrtRoot({ sea: false, scriptPath: '/opt/hub/dude-devtools-hub.cjs', exists: only('/opt/hub/ort-native') })?.replaceAll('\\', '/')).toBe('/opt/hub/ort-native');
    expect(locateOrtRoot({ sea: false, scriptPath: '/repo/dist/hub/hub.cjs', exists: only(path.resolve('/repo').replaceAll('\\', '/')) })).toBe(path.resolve('/repo'));
    expect(locateOrtRoot({ sea: false, scriptPath: '/repo/dist/hub/hub.cjs', exists: () => false })).toBeUndefined();
  });
});
