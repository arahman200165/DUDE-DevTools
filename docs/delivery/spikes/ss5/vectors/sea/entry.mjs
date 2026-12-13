// Stand-in for the Hub `--internal-worker embed` child: loads onnxruntime-node from a side folder (a native addon cannot go inside the SEA; same shape as the
// @napi-rs/canvas loader in apps/hub/src/savesphere/recognition/pdf-page-render.ts), embeds N corpus blocks, checks them against vectors from plain Node.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createEmbedder } from '../lib-embed.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
(async () => {
  const t0 = performance.now();
  let isSea = false; try { isSea = (await import('node:sea')).isSea(); } catch { /* not SEA */ }
  const ortRoot = arg('ort-root', path.join(path.dirname(process.execPath), 'ort-native'));
  const ort = createRequire(path.join(ortRoot, 'noop.cjs'))(arg('ort-pkg', 'onnxruntime-node'));
  const modelDir = arg('model-dir'), model = arg('model', 'bge-small'), variant = arg('variant', 'fp32'), threads = Number(arg('threads', 4)), n = Number(arg('n', 20));
  const { MODELS } = await import('../lib-embed.mjs');
  MODELS[model].dir = modelDir;
  const e = await createEmbedder({ model, variant, threads, ort, provider: arg('provider', 'cpu') });
  const loaded = performance.now();
  const blocks = JSON.parse(readFileSync(arg('blocks', 'corpus.json'), 'utf8')).blocks;
  const expectFile = arg('expect'); const D = 384;
  const expected = expectFile ? new Float32Array(new Uint8Array(readFileSync(expectFile)).buffer) : null;
  let maxDiffCos = 1; const t1 = performance.now();
  for (let i = 0; i < n; i++) {
    const [v] = await e.embedBatch([blocks[i].text]);
    if (expected) { let s = 0; for (let d = 0; d < D; d++) s += v[d] * expected[i * D + d]; maxDiffCos = Math.min(maxDiffCos, s); }
  }
  const total = performance.now() - t1;
  console.log(JSON.stringify({ isSea, execPath: path.basename(process.execPath), ortVersion: ort.env?.versions?.node ?? null, model, variant, threads, n, loadMs: Math.round(loaded - t0), msPerBlock: +(total / n).toFixed(1), minCosineVsPlainNode: expected ? +maxDiffCos.toFixed(6) : null, peakRssMB: Math.round(process.resourceUsage().maxRSS / 1024), coldStartMs: Math.round(process.uptime() * 1000 - (total)) }));
})().catch((err) => { console.error('FAIL', err); process.exit(1); });
