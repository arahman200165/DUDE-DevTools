// Embeds the whole real corpus (and a seeded set of 300 excerpt queries) with one model/variant; writes embeddings/<model>-<variant>.{f32,queries.f32,json}.
// Timed (blocks/s is the backfill rate), so run it under the bench lock. args: --model --variant --threads (default 8)
import { readFileSync, writeFileSync } from 'node:fs';
import { createEmbedder } from './lib-embed.mjs';
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const model = arg('model', 'bge-small'), variant = arg('variant', 'fp32'), threads = Number(arg('threads', 8));
const { blocks } = JSON.parse(readFileSync('corpus.json', 'utf8'));
let seed = 99; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const queries = [];
for (let i = 0; i < 300; i++) { // an excerpt of 12-30 words from the second half of a random block (the part a 256-token model never sees for long blocks), source recorded
  const bi = Math.floor(rnd() * blocks.length); const words = blocks[bi].text.split(/\s+/).filter(Boolean); if (words.length < 60) { i--; continue; }
  const len = 12 + Math.floor(rnd() * 19); const start = Math.floor(words.length * (0.4 + rnd() * 0.5)) - len; const s = Math.max(0, Math.min(words.length - len, start));
  queries.push({ source: bi, text: words.slice(s, s + len).join(' '), startFrac: +(s / words.length).toFixed(2) });
}
const e = await createEmbedder({ model, variant, threads });
const D = 384;
const all = new Float32Array(blocks.length * D);
const t0 = performance.now();
for (let i = 0; i < blocks.length; i++) { const [v] = await e.embedBatch([blocks[i].text]); all.set(v, i * D); if (i % 500 === 0) console.log(model, variant, i, Math.round(performance.now() - t0), 'ms'); }
const totalMs = performance.now() - t0;
const prefix = e.cfg.queryPrefix;
const qv = new Float32Array(queries.length * D);
const tq = performance.now();
for (let i = 0; i < queries.length; i++) { const [v] = await e.embedBatch([prefix + queries[i].text]); qv.set(v, i * D); }
const queryMs = performance.now() - tq;
const tag = `embeddings/${model}-${variant}`;
writeFileSync(`${tag}.f32`, Buffer.from(all.buffer)); writeFileSync(`${tag}.queries.f32`, Buffer.from(qv.buffer));
const meta = { model, variant, threads, blocks: blocks.length, dim: D, totalMs: Math.round(totalMs), msPerBlock: +(totalMs / blocks.length).toFixed(2), blocksPerSec: +(blocks.length / (totalMs / 1000)).toFixed(2), queryMsEach: +(queryMs / queries.length).toFixed(2), peakRssMB: Math.round(process.resourceUsage().maxRSS / 1024), queries: queries.map(({ source, startFrac }) => ({ source, startFrac })) };
writeFileSync(`${tag}.json`, JSON.stringify(meta));
console.log(JSON.stringify({ ...meta, queries: undefined }));
