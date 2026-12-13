// One timed configuration in a fresh process. args: --model --variant --threads --batch --n [--warm 8]. Prints one JSON line.
// Cold start = from process start (process.uptime) to the end of the first embedding; maxRSS from process.resourceUsage() (peak working set on Windows).
import { readFileSync } from 'node:fs';
import { createEmbedder } from './lib-embed.mjs';
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const model = arg('model', 'bge-small'), variant = arg('variant', 'fp32'), threads = Number(arg('threads', 0)), batch = Number(arg('batch', 1)), n = Number(arg('n', 96)), warm = Number(arg('warm', 8));
const blocks = JSON.parse(readFileSync('corpus.json', 'utf8')).blocks;
const step = Math.floor(blocks.length / (n + warm));
const sample = Array.from({ length: n + warm }, (_, i) => blocks[i * step].text);
const startAt = process.uptime() * 1000;
const t0 = performance.now();
const e = await createEmbedder({ model, variant, threads });
const loaded = performance.now();
await e.embedBatch([sample[0]]);
const firstDone = performance.now();
const coldStartMs = process.uptime() * 1000;
for (let i = 0; i < warm; i += batch) await e.embedBatch(sample.slice(0, warm).slice(i, i + batch));
const rssAfterWarm = process.memoryUsage().rss;
const timed = sample.slice(warm);
const lat = [];
const t1 = performance.now();
for (let i = 0; i < timed.length; i += batch) { const s = performance.now(); await e.embedBatch(timed.slice(i, i + batch)); lat.push(performance.now() - s); }
const total = performance.now() - t1;
const tokens = timed.reduce((a, t) => a + Math.min(e.tokenizer.encode(t).ids.length, e.cfg.maxLen), 0);
lat.sort((a, b) => a - b);
console.log(JSON.stringify({ model, variant, threads, batch, n, loadMs: Math.round(loaded - t0), firstEmbedMs: Math.round(firstDone - loaded), coldStartMsFromProcessStart: Math.round(coldStartMs), startupBeforeMainMs: Math.round(startAt), msPerBlock: +(total / timed.length).toFixed(2), blocksPerSec: +(timed.length / (total / 1000)).toFixed(2), tokensPerSec: Math.round(tokens / (total / 1000)), callP50: +lat[Math.floor(lat.length * 0.5)].toFixed(1), callP95: +lat[Math.floor(lat.length * 0.95)].toFixed(1), rssAfterWarmMB: Math.round(rssAfterWarm / 1048576), peakRssMB: Math.round(process.resourceUsage().maxRSS / 1024) }));
