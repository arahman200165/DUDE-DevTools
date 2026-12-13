// A minimal embedding engine over onnxruntime-node + the HF tokenizer: tokenize (truncate to maxLen), pad a batch, run, pool (cls or mean), L2-normalize.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadHfTokenizer } from './lib-tokenizer.mjs';

export const MODELS = {
  'bge-small': { dir: 'models/bge-small', pooling: 'cls', maxLen: 512, queryPrefix: 'Represent this sentence for searching relevant passages: ' },
  minilm: { dir: 'models/minilm', pooling: 'mean', maxLen: 256, queryPrefix: '' },
};

export async function createEmbedder({ model = 'bge-small', variant = 'fp32', threads = 0, ort: ortArg, onnxPath, provider = 'cpu' } = {}) {
  const ort = ortArg ?? (await import('onnxruntime-node'));
  const cfg = MODELS[model];
  const file = onnxPath ?? path.join(cfg.dir, variant === 'fp32' ? 'onnx/model.onnx' : 'model_quantized.onnx');
  const bytes = provider === 'wasm' || process.env.SS5_LOAD === 'bytes' ? readFileSync(file) : file;
  const opts = { graphOptimizationLevel: 'all', executionProviders: [provider] };
  if (provider === 'wasm' && threads > 0) ort.env.wasm.numThreads = threads;
  if (process.env.SS5_NOARENA === '1') { opts.enableCpuMemArena = false; opts.enableMemPattern = false; }
  if (provider !== 'wasm' && threads > 0) { opts.intraOpNumThreads = threads; opts.interOpNumThreads = 1; opts.executionMode = 'sequential'; }
  const session = await ort.InferenceSession.create(bytes, opts);
  const tokenizer = loadHfTokenizer(cfg.dir);
  const hasTypeIds = session.inputNames.includes('token_type_ids');
  const Tensor = ort.Tensor;
  async function embedBatch(texts, { maxLen = cfg.maxLen } = {}) {
    const encs = texts.map((t) => tokenizer.encode(t).ids.slice(0, maxLen));
    // keep the SEP at the end when truncated
    encs.forEach((ids, i) => { const full = tokenizer.encode(texts[i]).ids; if (full.length > maxLen) ids[maxLen - 1] = full[full.length - 1]; });
    const L = Math.max(...encs.map((e) => e.length)), B = encs.length;
    const ids = new BigInt64Array(B * L), mask = new BigInt64Array(B * L), tt = new BigInt64Array(B * L);
    encs.forEach((e, i) => e.forEach((v, j) => { ids[i * L + j] = BigInt(v); mask[i * L + j] = 1n; }));
    const feeds = { input_ids: new Tensor('int64', ids, [B, L]), attention_mask: new Tensor('int64', mask, [B, L]) };
    if (hasTypeIds) feeds.token_type_ids = new Tensor('int64', tt, [B, L]);
    const out = await session.run(feeds);
    const h = out[session.outputNames[0]]; const D = h.dims[2]; const data = h.data;
    const res = [];
    for (let i = 0; i < B; i++) {
      const v = new Float32Array(D);
      if (cfg.pooling === 'cls') for (let d = 0; d < D; d++) v[d] = data[i * L * D + d];
      else { const n = encs[i].length; for (let j = 0; j < n; j++) for (let d = 0; d < D; d++) v[d] += data[(i * L + j) * D + d]; for (let d = 0; d < D; d++) v[d] /= n; }
      let norm = 0; for (let d = 0; d < D; d++) norm += v[d] * v[d]; norm = Math.sqrt(norm) || 1;
      for (let d = 0; d < D; d++) v[d] /= norm;
      res.push(v);
    }
    return res;
  }
  return { embedBatch, session, tokenizer, cfg, inputNames: session.inputNames, outputNames: session.outputNames, ort };
}
export const cosine = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
