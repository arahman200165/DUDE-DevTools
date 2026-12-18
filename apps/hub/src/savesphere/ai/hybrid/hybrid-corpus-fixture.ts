import { performance } from 'node:perf_hooks';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fakeEmbedding } from '@dude-devtools/savesphere-ai';
import { transaction } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../../../config/data-dir.js';
import { openSaveSphereDb } from '../../../savesphere-db/open.js';
import type { SaveSphereDb } from '../../../savesphere-db/open.js';
import { createNotesServices } from '../../index.js';
import { TEST_MODEL, realLoader, seededVectors } from '../vectors/vectors-fixture.js';
import { createVectorStore } from '../vectors/vector-store.js';
import type { VectorStore } from '../vectors/vector-store.js';

/**
 * Test-only (never imported by production code): the 50,000-item benchmark corpus of Milestone 1029, shared by `hybrid-search.perf.spec.ts` and the Milestone 1046 exit budgets (`exit/search-budgets.perf.spec.ts`)
 * so there is ONE corpus builder. It is the 32-SS2 harness's corpus (a Zipf vocabulary, 2 to 6 passages of 10 to 40 words per note, about 170,000 passages, 70 percent of items tagged, 15 percent files, 1,500 links) in one real
 * `savesphere.db`, with a hash-embedded 384-d int8 vector for EVERY passage in a real `vectors.db` (the pinned sqlite-vec library), plus the query mix (Zipf terms, prefixes, a third filtered).
 */
export function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SYLLABLES = ['ka', 'lo', 'mi', 'ra', 'ten', 'vo', 'sul', 'dor', 'an', 'pe', 'qui', 'zen', 'bar', 'fil', 'gus', 'hep', 'jin', 'nor', 'wex', 'yar'];
export const COMMON = ['the', 'and', 'for', 'with', 'note', 'meeting', 'project', 'review', 'plan', 'idea', 'todo', 'draft', 'notes', 'summary', 'weekly', 'budget', 'design', 'api', 'code', 'test'];

export function buildVocabulary(rand: () => number): string[] {
  const words = new Set<string>(COMMON);
  while (words.size < 12_000) {
    const n = 2 + Math.floor(rand() * 3);
    let word = '';
    for (let i = 0; i < n; i += 1) word += SYLLABLES[Math.floor(rand() * SYLLABLES.length)];
    words.add(word);
  }
  return [...words];
}

export const zipf = (rand: () => number, size: number): number => Math.min(size - 1, Math.floor(Math.pow(size, rand())) - 1);
export const pct = (sorted: number[], p: number): number => sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] as number;

/** The fake provider's hash embedding, memoized per word: the passage vector is the normalized sum of its words' vectors. */
export function memoizedHashEmbedder(): { embed(text: string): Float32Array } {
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

export interface HybridCorpus {
  root: string;
  opened: { store: SaveSphereDb };
  db: Db;
  notes: ReturnType<typeof createNotesServices>;
  store: VectorStore;
  rand: () => number;
  vocabulary: string[];
  tags: string[];
  hasher: ReturnType<typeof memoizedHashEmbedder>;
  items: number;
  passageCount: number;
  vectorRows: number;
  seedMs: number;
  vectorMs: number;
  /** The item ids in order (`item-000000`...). */
  itemId(index: number): string;
}

/** Builds the corpus under a fresh temporary directory. `seed` fixes the vocabulary and the data; `now` is the notes services' clock. */
export function seedHybridCorpus(options: { items: number; seed: number; prefix: string; now: number }): HybridCorpus {
  const { items: ITEMS } = options;
  const rand = mulberry32(options.seed);
  const vocabulary = buildVocabulary(rand);
  const root = mkdtempSync(path.join(os.tmpdir(), options.prefix));
  const opened = openSaveSphereDb(hubPaths(root));
  if (opened.status !== 'ready') throw new Error('expected ready');
  const { db } = opened.store;
  const notes = createNotesServices({ db, now: () => options.now });
  const words = (count: number): string => Array.from({ length: count }, () => vocabulary[zipf(rand, vocabulary.length)]!).join(' ');
  const start = Date.parse('2024-01-01T00:00:00.000Z');
  const tags = Array.from({ length: 40 }, (_, i) => `tag${i}`);
  const hasher = memoizedHashEmbedder();
  const store = createVectorStore({ file: path.join(root, 'vectors.db'), loadLibrary: realLoader });
  store.ensureModel(TEST_MODEL);

  let passageCount = 0;
  const seedStart = performance.now();
  const pending: Array<{ itemId: string; blockId: string; seq: number; chunk: number; kind: string; contentHash: string; vector: Float32Array }> = [];
  let vectorMs = 0;
  const flush = (): void => { const t = performance.now(); store.upsert(pending); pending.length = 0; vectorMs += performance.now() - t; };
  const itemId = (index: number): string => `item-${String(index).padStart(6, '0')}`;
  transaction(db, () => {
    const insertItem = db.prepare('INSERT INTO items(id, type, title, created_at, updated_at) VALUES(?, ?, ?, ?, ?)');
    const insertPassage = db.prepare('INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, ?, ?, ?, ?, ?)');
    const insertTag = db.prepare('INSERT INTO tags(id, name, created_at) VALUES(?, ?, ?)');
    const insertItemTag = db.prepare('INSERT INTO item_tags(item_id, tag_id, added_at) VALUES(?, ?, ?)');
    tags.forEach((name, i) => insertTag.run(`tag-${i}`, name, '2024-01-01T00:00:00.000Z'));
    for (let i = 0; i < ITEMS; i += 1) {
      const id = itemId(i);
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
      if (rand() < 0.7) insertItemTag.run(id, `tag-${zipf(rand, tags.length)}`, at);
    }
  });
  flush();
  // Links among items (the link boost reads them): 3 per hundred items.
  transaction(db, () => {
    const link = db.prepare("INSERT INTO links(id, from_item_id, to_item_id, kind, source, created_at) VALUES(?, ?, ?, 'related', 'manual', ?)");
    for (let i = 0; i < Math.floor(ITEMS * 0.03); i += 1) {
      const a = itemId(Math.floor(rand() * ITEMS));
      const b = itemId(Math.floor(rand() * ITEMS));
      if (a !== b) link.run(`l${i}`, a, b, '2026-12-01T00:00:00.000Z');
    }
  });
  return { root, opened, db, notes, store, rand, vocabulary, tags, hasher, items: ITEMS, passageCount, vectorRows: store.count(), seedMs: performance.now() - seedStart, vectorMs, itemId };
}

export interface CorpusQuery { q: string; limit: number; type?: 'file'; tag?: string; from?: string; to?: string }

/** The query mix: 1 to 3 terms from the Zipf vocabulary (the commonest words over-represented), half with a prefix last term, a third filtered. */
export function buildCorpusQueries(corpus: Pick<HybridCorpus, 'rand' | 'vocabulary' | 'tags'>, count: number): CorpusQuery[] {
  const { rand, vocabulary, tags } = corpus;
  const queries: CorpusQuery[] = [];
  for (let q = 0; q < count; q += 1) {
    const termCount = 1 + Math.floor(rand() * 3);
    const terms = Array.from({ length: termCount }, () => vocabulary[q % 5 === 0 ? Math.floor(rand() * COMMON.length) : zipf(rand, vocabulary.length)]!);
    if (rand() < 0.5) terms[terms.length - 1] = terms[terms.length - 1]!.slice(0, 2 + Math.floor(rand() * 3));
    const query: CorpusQuery = { q: terms.join(' '), limit: 20 };
    const filter = rand();
    if (filter < 0.1) query.type = 'file';
    else if (filter < 0.2) query.tag = tags[zipf(rand, tags.length)]!;
    else if (filter < 0.3) { query.from = '2024-06-01T00:00:00.000Z'; query.to = '2025-06-01T00:00:00.000Z'; }
    queries.push(query);
  }
  return queries;
}

/** Pads the vector store with filler rows (random unit vectors with no passage) up to `rows`: the exact scan's cost depends on the row count only. */
export function padVectorStore(store: VectorStore, rows: number): { added: number; ms: number } {
  const t0 = performance.now();
  const filler = seededVectors(1_000, 384, 4242);
  let added = 0;
  while (store.count() < rows) {
    const batch = Math.min(2_000, rows - store.count());
    store.upsert(Array.from({ length: batch }, (_unused, n) => ({ itemId: `filler-${String(added + n).padStart(7, '0')}`, blockId: 'f', seq: 0, chunk: 0, kind: 'paragraph', contentHash: 'f', vector: filler[(added + n) % filler.length] as Float32Array })));
    added += batch;
  }
  return { added, ms: performance.now() - t0 };
}
