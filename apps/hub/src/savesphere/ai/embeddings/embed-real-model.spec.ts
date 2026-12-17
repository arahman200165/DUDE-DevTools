import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EMBEDDING_DIMENSION } from './embed-constants.js';
import { createInProcessEmbedder } from './embed-runner.js';
import { loadOrt } from './ort-session.js';
import { loadPassageTokenizer } from './tokenize.js';
import { createModelAssets } from './model-assets.js';

/**
 * Milestone 1028, OPT-IN: the real bge-small-en-v1.5 int8 model through the real `onnxruntime-node` and the real tokenizer, in this process. It runs only when the spike's model files are on this machine
 * (`docs/delivery/spikes/ss5/vectors/models/bge-small`, which are git-ignored downloads) and `onnxruntime-node` loads from the repository `node_modules`; otherwise it is skipped. It checks the files against the
 * pinned hashes, a known semantic neighbour ordering, and the vectors against the ones the spike computed (cosine at least 0.999 on single-window blocks).
 */
const repo = path.resolve(import.meta.dirname, '..', '..', '..', '..', '..', '..');
const spike = path.join(repo, 'docs', 'delivery', 'spikes', 'ss5', 'vectors');
const modelDir = path.join(spike, 'models', 'bge-small');
const filesPresent = existsSync(path.join(modelDir, 'model_quantized.onnx')) && existsSync(path.join(modelDir, 'tokenizer.json'));
const runtimeLoads = filesPresent && loadOrt(repo) !== undefined;
const SKIP_NOTE = 'skipped: the spike model files or onnxruntime-node are not available on this machine';

const dot = (a: Float32Array, b: ArrayLike<number>): number => { let s = 0; for (let i = 0; i < a.length; i += 1) s += (a[i] as number) * (b[i] as number); return s; };

describe.skipIf(!runtimeLoads)(`the real embedding model (opt-in)${runtimeLoads ? '' : ` (${SKIP_NOTE})`}`, () => {
  const paths = { modelPath: path.join(modelDir, 'model_quantized.onnx'), tokenizerPath: path.join(modelDir, 'tokenizer.json') };
  const embedder = createInProcessEmbedder({ modelPaths: () => paths, ortRoot: repo, threads: 4 });

  it('the files are exactly the pinned ones', async () => {
    const assets = createModelAssets({ dir: modelDir });
    expect(await assets.status()).toMatchObject({ state: 'ready' });
  });

  it('puts a semantic neighbour first and returns unit vectors of 384 dimensions', async () => {
    const [query, ...passages] = await embedder.embed([
      'How do I bake sourdough bread at home?',
      'Mix flour, water and starter, let the dough rise overnight, then bake it in a hot oven until the crust is golden.',
      'The court ruled that the tax assessment was invalid because the notice was served late.',
      'The striker scored twice in the second half and the team won the league match.',
      'Configure the nginx reverse proxy to forward requests to the upstream application server.',
    ]);
    expect(query).toHaveLength(1);
    const q = query![0]!;
    expect(q).toHaveLength(EMBEDDING_DIMENSION);
    expect(dot(q, q)).toBeCloseTo(1, 4);
    const scores = passages.map((p) => dot(q, p[0]!));
    expect(scores.indexOf(Math.max(...scores))).toBe(0);
    expect(scores[0]!).toBeGreaterThan(scores[1]! + 0.1);
  });

  it('splits a long passage into windows and keeps every window a unit vector', async () => {
    const sentence = 'The reverse proxy forwards each request to the upstream application server. ';
    const [windows] = await embedder.embed([sentence.repeat(120)]);
    expect(windows!.length).toBeGreaterThanOrEqual(2);
    for (const w of windows!) expect(dot(w, w)).toBeCloseTo(1, 4);
  });

  it.skipIf(!existsSync(path.join(spike, 'embeddings', 'bge-small-int8.f32')))('matches the vectors the spike computed (cosine at least 0.999) and measures the per-block time', async () => {
    const corpus = JSON.parse(readFileSync(path.join(spike, 'corpus.json'), 'utf8')) as { blocks: Array<{ text: string }> };
    const bytes = readFileSync(path.join(spike, 'embeddings', 'bge-small-int8.f32'));
    const flat = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
    const tokenizer = await loadPassageTokenizer(paths.tokenizerPath);
    const picked: number[] = [];
    for (let i = 0; i < corpus.blocks.length && picked.length < 12; i += 1) if (tokenizer.tokenize(corpus.blocks[i]!.text).windows.length === 1 && corpus.blocks[i]!.text.length <= 8000) picked.push(i);
    const started = performance.now();
    const out = await embedder.embed(picked.map((i) => corpus.blocks[i]!.text));
    const perBlockMs = (performance.now() - started) / picked.length;
    picked.forEach((blockIndex, n) => { expect(dot(out[n]![0]!, flat.subarray(blockIndex * 384, blockIndex * 384 + 384)), `block ${blockIndex}`).toBeGreaterThan(0.999); });
    process.stdout.write(`embed-real-model: ${picked.length} blocks, ${perBlockMs.toFixed(1)} ms per block (in-process, 4 threads, including the session start)\n`);
    expect(perBlockMs).toBeLessThan(2000);
  }, 120_000);
});
