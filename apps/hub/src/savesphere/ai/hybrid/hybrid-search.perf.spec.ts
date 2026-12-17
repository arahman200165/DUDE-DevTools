import { existsSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { fakeEmbedding } from '@dude-devtools/savesphere-ai';
import { transaction } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../../../config/data-dir.js';
import { openSaveSphereDb } from '../../../savesphere-db/open.js';
import { createNotesServices } from '../../index.js';
import type { PassageEmbedder } from '../embeddings/embed-core.js';
import { createInProcessEmbedder } from '../embeddings/embed-runner.js';
import { loadOrt } from '../embeddings/ort-session.js';
import { createVectorStore } from '../vectors/vector-store.js';
import { VECTOR_DEFAULT_INT8_SCALE } from '../vectors/vector-constants.js';
import { TEST_MODEL, VENDORED_VEC, realLibraryLoads, realLoader, seededVectors } from '../vectors/vectors-fixture.js';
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

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SYLLABLES = ['ka', 'lo', 'mi', 'ra', 'ten', 'vo', 'sul', 'dor', 'an', 'pe', 'qui', 'zen', 'bar', 'fil', 'gus', 'hep', 'jin', 'nor', 'wex', 'yar'];
const COMMON = ['the', 'and', 'for', 'with', 'note', 'meeting', 'project', 'review', 'plan', 'idea', 'todo', 'draft', 'notes', 'summary', 'weekly', 'budget', 'design', 'api', 'code', 'test'];

function buildVocabulary(rand: () => number): string[] {
  const words = new Set<string>(COMMON);
  while (words.size < 12_000) {
    const n = 2 + Math.floor(rand() * 3);
    let word = '';
    for (let i = 0; i < n; i += 1) word += SYLLABLES[Math.floor(rand() * SYLLABLES.length)];
    words.add(word);
  }
  return [...words];
}

const zipf = (rand: () => number, size: number): number => Math.min(size - 1, Math.floor(Math.pow(size, rand())) - 1);
const pct = (sorted: number[], p: number): number => sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] as number;

/** The fake provider's hash embedding, memoized per word: the passage vector is the normalized sum of its words' vectors. */
function memoizedHashEmbedder(): { embed(text: string): Float32Array } {
  const cache = new Map<string, Float32Array>();
  const word = (w: string): Float32Array => {
    let v = cache.get(w);
    if (v === undefined) { v = Float32Array.from(fakeEmbedding(w)); cache.set(w, v); }
    return v;
  };
  return {
    embed(text) {
      const out = new Float32Array(384);
      for (const w of text.toLowerCase().split(/\s+/).filter(Boolean)) { const v = word(w); for (let i = 0; i < 384; i += 1) out[i] = (out[i] as number) + (v[i] as number); }
      let norm = 0;
      for (const x of out) norm += x * x;
      norm = Math.sqrt(norm) || 1;
      for (let i = 0; i < 384; i += 1) out[i] = (out[i] as number) / norm;
      return out;
    },
  };
}

describe.skipIf(!realLibraryLoads)(`hybrid search benchmark: ${ITEMS.toLocaleString('en-US')} items (PD-255)${realLibraryLoads ? '' : ' (skipped: the pinned sqlite-vec library does not load here)'}`, () => {
  it(`keeps the keyword path under ${FTS_BUDGET_MS} ms and the hybrid path under ${HYBRID_BUDGET_MS} ms at p95 over ${QUERIES} queries, at the corpus size and padded to ${PAD_TO_ROWS.toLocaleString('en-US')} vector rows`, { timeout: 1_800_000 }, async () => {
    const rand = mulberry32(1029);
    const vocabulary = buildVocabulary(rand);
    const root = mkdtempSync(path.join(os.tmpdir(), 'ss-1029-'));
    const opened = openSaveSphereDb(hubPaths(root));
    if (opened.status !== 'ready') throw new Error('expected ready');
    const { db } = opened.store;
    const notes = createNotesServices({ db, now: () => Date.parse('2026-12-17T00:00:00.000Z') });
    const words = (count: number): string => Array.from({ length: count }, () => vocabulary[zipf(rand, vocabulary.length)]!).join(' ');
    const start = Date.parse('2024-01-01T00:00:00.000Z');
    const TAGS = Array.from({ length: 40 }, (_, i) => `tag${i}`);
    const hasher = memoizedHashEmbedder();
    const store = createVectorStore({ file: path.join(root, 'vectors.db'), loadLibrary: realLoader });
    store.ensureModel(TEST_MODEL);

    // ---- seed: items, passages, tags in SQL; vectors in batches -----------------------------------------------------------------------------------------------------------
    let passageCount = 0;
    const seedStart = performance.now();
    const pending: Array<{ itemId: string; blockId: string; seq: number; chunk: number; kind: string; contentHash: string; vector: Float32Array }> = [];
    let vectorMs = 0;
    const flush = (): void => { const t = performance.now(); store.upsert(pending); pending.length = 0; vectorMs += performance.now() - t; };
    transaction(db, () => {
      const insertItem = db.prepare('INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, ?, ?, ?, ?)');
      const insertPassage = db.prepare('INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, ?, ?, ?, ?, ?)');
      const insertTag = db.prepare('INSERT INTO tags(id, name, created_at) VALUES(?, ?, ?)');
      const insertItemTag = db.prepare('INSERT INTO item_tags(item_id, tag_id, added_at) VALUES(?, ?, ?)');
      TAGS.forEach((name, i) => insertTag.run(`tag-${i}`, name, '2024-01-01T00:00:00.000Z'));
      for (let i = 0; i < ITEMS; i += 1) {
        const id = `item-${String(i).padStart(6, '0')}`;
        const at = new Date(start + Math.floor(rand() * 700) * 86_400_000 + i).toISOString();
        const isFile = rand() < 0.15;
        insertItem.run(id, isFile ? 'file' : 'note', words(3 + Math.floor(rand() * 6)), at, at);
        if (!isFile) {
          const blocks = 2 + Math.floor(rand() * 5);
          for (let b = 0; b < blocks; b += 1) {
            const text = words(10 + Math.floor(rand() * 31));
            const kind = b === 0 && rand() < 0.3 ? 'heading' : 'paragraph';
            const hash = `h${i}-${b}`;
            insertPassage.run(id, b, `b${b}`, kind, text, hash);
            pending.push({ itemId: id, blockId: `b${b}`, seq: 0, chunk: 0, kind, contentHash: hash, vector: hasher.embed(text) });
            passageCount += 1;
          }
        }
        if (pending.length >= 2_000) flush();
        if (rand() < 0.7) insertItemTag.run(id, `tag-${zipf(rand, TAGS.length)}`, at);
      }
    });
    flush();
    // Links among items (the link boost reads them): 3 per hundred items.
    transaction(db, () => {
      const link = db.prepare("INSERT INTO links(id, from_item_id, to_item_id, kind, source, created_at) VALUES(?, ?, ?, 'related', 'manual', ?)");
      for (let i = 0; i < 1_500; i += 1) {
        const a = `item-${String(Math.floor(rand() * ITEMS)).padStart(6, '0')}`;
        const b = `item-${String(Math.floor(rand() * ITEMS)).padStart(6, '0')}`;
        if (a !== b) link.run(`l${i}`, a, b, '2026-12-01T00:00:00.000Z');
      }
    });
    const seedMs = performance.now() - seedStart;
    const vectorRows = store.count();

    // ---- queries: 1 to 3 terms from the Zipf vocabulary (the commonest words over-represented), half with a prefix last term, a third filtered ---------------------------------------
    const queries: Array<{ q: string; limit: number; type?: 'file'; tag?: string; from?: string; to?: string }> = [];
    for (let q = 0; q < QUERIES; q += 1) {
      const termCount = 1 + Math.floor(rand() * 3);
      const terms = Array.from({ length: termCount }, () => vocabulary[q % 5 === 0 ? Math.floor(rand() * COMMON.length) : zipf(rand, vocabulary.length)]!);
      if (rand() < 0.5) terms[terms.length - 1] = terms[terms.length - 1]!.slice(0, 2 + Math.floor(rand() * 3));
      const query: (typeof queries)[number] = { q: terms.join(' '), limit: 20 };
      const filter = rand();
      if (filter < 0.1) query.type = 'file';
      else if (filter < 0.2) query.tag = TAGS[zipf(rand, TAGS.length)]!;
      else if (filter < 0.3) { query.from = '2024-06-01T00:00:00.000Z'; query.to = '2025-06-01T00:00:00.000Z'; }
      queries.push(query);
    }

    const embedder: PassageEmbedder = { embed: async (texts) => texts.map((text) => [hasher.embed(text)]) };
    const hybrid: HybridSearchService = createHybridSearch({
      db, search: notes.search, items: notes.items, store, embedder, engine: () => 'ready', queryPrefix: '',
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
    const padStart = performance.now();
    const filler = seededVectors(1_000, 384, 4242);
    let added = 0;
    while (store.count() < PAD_TO_ROWS) {
      const batch = Math.min(2_000, PAD_TO_ROWS - store.count());
      store.upsert(Array.from({ length: batch }, (_unused, n) => ({ itemId: `filler-${String(added + n).padStart(7, '0')}`, blockId: 'f', seq: 0, chunk: 0, kind: 'paragraph', contentHash: 'f', vector: filler[(added + n) % filler.length] as Float32Array })));
      added += batch;
    }
    process.stdout.write(`[1029] padded to ${store.count()} vector rows in ${((performance.now() - padStart) / 1000).toFixed(1)} s; vectors.db ${(store.status().fileBytes / 1048576).toFixed(0)} MB; scale ${VECTOR_DEFAULT_INT8_SCALE}\n`);
    const atPad = await measure(`${store.count()} rows`);

    store.close();
    opened.store.close();
    rmSync(root, { recursive: true, force: true });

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
