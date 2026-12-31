import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import type { PassageEmbedder } from '../embeddings/embed-core.js';
import { createInProcessEmbedder } from '../embeddings/embed-runner.js';
import { loadOrt } from '../embeddings/ort-session.js';
import { VECTOR_DEFAULT_INT8_SCALE } from '../vectors/vector-constants.js';
import { VENDORED_VEC, realLibraryLoads } from '../vectors/vectors-fixture.js';
import { buildCorpusQueries, padVectorStore, pct, seedHybridCorpus } from './hybrid-corpus-fixture.js';
import { createHybridSearch } from './hybrid-search.js';
import type { HybridSearchService } from './hybrid-search.js';

/**
 * The Milestone 1029 benchmark (PD-255, PD-265): 50,000 items in one real `savesphere.db` and their passages in a real `vectors.db` (384-d int8, the pinned sqlite-vec library), then `hybrid.search` over many queries.
 * It is a PERFORMANCE spec: it runs only through `npx vitest run --config vitest.perf.config.mts apps/hub/src/savesphere/ai/hybrid/hybrid-search.perf.spec.ts` (`vitest.hub.config.mts` excludes `*.perf.spec.ts`),
 * because it takes minutes and asserts wall-clock budgets that a loaded machine can miss.
 *
 * What is measured: the keyword path alone (`mode: 'fts'`, the page of 20 the 32-SS2 harness measured; budget p95 under 200 ms) and the hybrid path (keyword leg of 50, query embedding, kNN k=50, authorization and filters,
 * fusion, link boost, hydration; budget p95 under 1 s), 100 queries each, two passes, the faster pass is the verdict (both are printed, tagged `[1029]`). The corpus is the 32-SS2 harness's (a Zipf vocabulary, 2 to 6 passages
 * of 10 to 40 words per note, about 170,000 passages, 70 percent of items tagged, 15 percent files). EVERY passage has a vector: the vectors are hash embeddings (the `savesphere-ai` fake provider's `fakeEmbedding`,
 * memoized per word; words two passages share make them closer, which gives the kNN real neighbours) written straight into `vectors.db`, so no model is involved. A second phase pads the store with 230,000 filler rows (random
 * unit vectors with no passage, which the authorization step drops if the scan ever returns them) up to 400,000 rows, the PD-255 corpus size, and measures again: the exact scan's cost depends on the row count only.
 *
 * What is NOT measured here: the real model's embedding of the query (the embedder is the hash embedder, which takes microseconds). That cost, and the child-process start around it, is added to every uncached hybrid query
 * on a real Hub; the optional last test times the real model in this process (when the model files and onnxruntime are on this machine) so the as-built entry can state it. This machine is shared and is not the PD-255
 * reference Hub host (OWED-REF-HOST-RETIME stays open).
 */
const ITEMS = 50_000;
const QUERIES = 100;
const FTS_BUDGET_MS = 200;
const HYBRID_BUDGET_MS = 1_000;
const PAD_TO_ROWS = 400_000;

describe.skipIf(!realLibraryLoads)(`hybrid search benchmark: ${ITEMS.toLocaleString('en-US')} items (PD-255)${realLibraryLoads ? '' : ' (skipped: the pinned sqlite-vec library does not load here)'}`, () => {
  it(`keeps the keyword path under ${FTS_BUDGET_MS} ms and the hybrid path under ${HYBRID_BUDGET_MS} ms at p95 over ${QUERIES} queries, at the corpus size and padded to ${PAD_TO_ROWS.toLocaleString('en-US')} vector rows`, { timeout: 1_800_000 }, async () => {
    const corpus = seedHybridCorpus({ items: ITEMS, seed: 1029, prefix: 'ss-1029-', now: Date.parse('2026-12-17T00:00:00.000Z') });
    const { db, notes, store, hasher, passageCount, vectorRows, seedMs, vectorMs } = corpus;
    const queries = buildCorpusQueries(corpus, QUERIES);

    const embedder: PassageEmbedder = { embed: async (texts) => texts.map((text) => [hasher.embed(text)]) };
    const hybrid: HybridSearchService = createHybridSearch({
      db, search: notes.search, items: notes.items, store, embedder, engine: () => 'ready', queryPrefix: '', tuning: { minSimilarity: 0 },
      status: () => ({ vectors: vectorRows, passages: passageCount, backfillRunning: false }),
    });

    async function measure(label: string): Promise<{ fts: number; hybrid: number }> {
      for (const query of queries.slice(0, 10)) { await hybrid.search({ ...query, mode: 'fts' }); await hybrid.search({ ...query, mode: 'hybrid' }); }
      const run = async (mode: 'fts' | 'hybrid'): Promise<{ p50: number; p95: number; p99: number; max: number; legs: { fts: number; embed: number; vector: number } }> => {
        const timings: number[] = [];
        const legs = { fts: [] as number[], embed: [] as number[], vector: [] as number[] };
        for (const query of queries) {
          const t0 = performance.now();
          const page = await hybrid.search({ ...query, mode });
          timings.push(performance.now() - t0);
          if (mode === 'hybrid') {
            if (page.header.mode !== 'hybrid') throw new Error(`expected a hybrid answer, got ${page.header.mode} (${page.header.degraded})`);
            legs.fts.push(page.header.timingMs.fts); legs.embed.push(page.header.timingMs.embed); legs.vector.push(page.header.timingMs.vector);
          }
        }
        timings.sort((a, b) => a - b);
        const med = (a: number[]): number => (a.length === 0 ? 0 : [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] as number);
        return { p50: pct(timings, 0.5), p95: pct(timings, 0.95), p99: pct(timings, 0.99), max: timings[timings.length - 1]!, legs: { fts: med(legs.fts), embed: med(legs.embed), vector: med(legs.vector) } };
      };
      const ftsPasses = [await run('fts'), await run('fts')];
      const hybridPasses = [await run('hybrid'), await run('hybrid')];
      const f = (n: number): string => n.toFixed(1);
      ftsPasses.forEach((p, n) => process.stdout.write(`[1029] ${label} keyword pass ${n + 1}: p50 ${f(p.p50)} p95 ${f(p.p95)} p99 ${f(p.p99)} max ${f(p.max)} ms\n`));
      hybridPasses.forEach((p, n) => process.stdout.write(`[1029] ${label} hybrid pass ${n + 1}: p50 ${f(p.p50)} p95 ${f(p.p95)} p99 ${f(p.p99)} max ${f(p.max)} ms (median legs: fts ${f(p.legs.fts)}, embed ${f(p.legs.embed)}, vector ${f(p.legs.vector)})\n`));
      return { fts: Math.min(...ftsPasses.map((p) => p.p95)), hybrid: Math.min(...hybridPasses.map((p) => p.p95)) };
    }

    process.stdout.write(`[1029] corpus: ${ITEMS} items, ${passageCount} passages, ${vectorRows} vector rows; seed ${(seedMs / 1000).toFixed(1)} s (vectors ${(vectorMs / 1000).toFixed(1)} s)\n`);
    const atCorpus = await measure(`${vectorRows} rows`);

    // ---- pad to the PD-255 row count with filler vectors ----------------------------------------------------------------------------------------------------------------------
    const padded = padVectorStore(store, PAD_TO_ROWS);
    process.stdout.write(`[1029] padded to ${store.count()} vector rows in ${(padded.ms / 1000).toFixed(1)} s; vectors.db ${(store.status().fileBytes / 1048576).toFixed(0)} MB; scale ${VECTOR_DEFAULT_INT8_SCALE}\n`);
    const atPad = await measure(`${store.count()} rows`);

    store.close();
    corpus.opened.store.close();
    rmSync(corpus.root, { recursive: true, force: true });

    for (const [label, result] of [['corpus', atCorpus], ['padded', atPad]] as const) {
      expect(result.fts, `keyword p95 (${label})`).toBeLessThan(FTS_BUDGET_MS);
      expect(result.hybrid, `hybrid p95 (${label})`).toBeLessThan(HYBRID_BUDGET_MS);
    }
  });

  const repo = path.resolve(import.meta.dirname, '..', '..', '..', '..', '..', '..');
  const modelDir = path.join(repo, 'docs', 'delivery', 'spikes', 'ss5', 'vectors', 'models', 'bge-small');
  const modelThere = existsSync(path.join(modelDir, 'model_quantized.onnx')) && existsSync(path.join(modelDir, 'tokenizer.json')) && loadOrt(repo) !== undefined;
  it.skipIf(!modelThere)('times the real model embedding one query in this process (a session start plus one window; a real Hub adds a child process start)', { timeout: 120_000 }, async () => {
    const embedder = createInProcessEmbedder({ modelPaths: () => ({ modelPath: path.join(modelDir, 'model_quantized.onnx'), tokenizerPath: path.join(modelDir, 'tokenizer.json') }), ortRoot: repo, threads: 4 });
    const text = 'Represent this sentence for searching relevant passages: how do I bake sourdough bread at home';
    await embedder.embed([text]);
    const samples: number[] = [];
    for (let i = 0; i < 10; i += 1) { const t = performance.now(); await embedder.embed([`${text} ${i}`]); samples.push(performance.now() - t); }
    samples.sort((a, b) => a - b);
    process.stdout.write(`[1029] real model, one query in process: p50 ${pct(samples, 0.5).toFixed(0)} ms, max ${samples[samples.length - 1]!.toFixed(0)} ms (includes the session start; no child process)\n`);
    expect(pct(samples, 0.5)).toBeLessThan(5_000);
  });
});

void VENDORED_VEC;
