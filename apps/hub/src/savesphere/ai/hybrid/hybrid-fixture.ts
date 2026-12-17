import { createHash } from 'node:crypto';
import type { PassageEmbedder } from '../embeddings/embed-core.js';
import { openStoreHarness, seededVectors, TEST_MODEL } from '../vectors/vectors-fixture.js';
import type { StoreHarness } from '../vectors/vectors-fixture.js';
import { createNotesServices } from '../../index.js';
import { openVaultFixture } from '../../vault/vault-fixture.js';
import type { HybridSearchDeps } from './hybrid-search.js';
import { createHybridSearch } from './hybrid-search.js';

/**
 * Test-only (never imported by production code): a real `savesphere.db` (with the vault), the notes-core services, a real vector store over the pinned sqlite-vec library and a hybrid search over them with a
 * crafted query embedder, so a spec can place a vector exactly where it wants it relative to the query.
 */
export const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

/** `base` plus `eps` of a seeded direction, renormalized: the smaller `eps`, the nearer to `base` (a unit vector). */
export function near(base: Float32Array, eps: number, seed: number): Float32Array {
  const noise = seededVectors(1, base.length, seed)[0] as Float32Array;
  const out = Float32Array.from(base, (x, i) => x + eps * (noise[i] as number));
  let norm = 0;
  for (const x of out) norm += x * x;
  norm = Math.sqrt(norm) || 1;
  return out.map((x) => x / norm);
}

/** An embedder that answers a query text with a chosen vector (any other text gets `fallback`). */
export function queryEmbedder(vectors: Record<string, Float32Array>, fallback: Float32Array = seededVectors(1, 384, 99)[0] as Float32Array): PassageEmbedder & { calls: string[] } {
  const calls: string[] = [];
  return { calls, embed: async (texts) => { calls.push(...texts); return texts.map((text) => [vectors[text] ?? fallback]); } };
}

export interface FixtureBlock { blockId: string; kind?: string; text: string; vector?: Float32Array }

export function openHybridFixture(options: { embedder?: PassageEmbedder; engine?: () => 'ready' | 'missing'; backfillRunning?: boolean; harness?: StoreHarness; /** False leaves the vector store without a model (a store whose library did not load). */ initStore?: boolean; deps?: Partial<HybridSearchDeps> } = {}) {
  const vault = openVaultFixture();
  const notes = createNotesServices({ db: vault.db, now: vault.now });
  const harness = options.harness ?? openStoreHarness();
  const { store } = harness;
  if (options.initStore !== false) store.ensureModel(TEST_MODEL);
  const db = vault.db;
  let passageCount = 0;

  /** A raw item with passages (and optionally their vectors) in one go. */
  function addItem(id: string, input: { title: string; type?: 'note' | 'file' | 'bookmark' | 'canvas'; trashed?: boolean; blocks?: readonly FixtureBlock[]; tags?: readonly string[]; collectionId?: string }): void {
    const stamp = new Date(vault.now()).toISOString();
    db.prepare('INSERT INTO items(id, type, title, created_at, updated_at, trashed_at) VALUES(?, ?, ?, ?, ?, ?)').run(id, input.type ?? 'note', input.title, stamp, stamp, input.trashed === true ? stamp : null);
    const blocks = input.blocks ?? [];
    blocks.forEach((block, ordinal) => {
      db.prepare('INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, ?, ?, ?, ?, ?)').run(id, ordinal, block.blockId, block.kind ?? 'paragraph', block.text, sha(block.text));
      passageCount += 1;
      if (block.vector !== undefined) store.upsert([{ itemId: id, blockId: block.blockId, seq: 0, chunk: 0, kind: block.kind ?? 'paragraph', contentHash: sha(block.text), vector: block.vector }]);
    });
    for (const tag of input.tags ?? []) {
      const tagId = `tag-${tag}`;
      db.prepare('INSERT OR IGNORE INTO tags(id, name, created_at) VALUES(?, ?, ?)').run(tagId, tag, stamp);
      db.prepare('INSERT INTO item_tags(item_id, tag_id, added_at) VALUES(?, ?, ?)').run(id, tagId, stamp);
    }
    if (input.collectionId !== undefined) db.prepare('INSERT INTO collection_members(item_id, collection_id, added_at) VALUES(?, ?, ?)').run(id, input.collectionId, stamp);
  }

  const link = (from: string, to: string): void => {
    db.prepare("INSERT INTO links(id, from_item_id, to_item_id, kind, source, created_at) VALUES(?, ?, ?, 'related', 'manual', ?)").run(`l-${from}-${to}`, from, to, new Date(vault.now()).toISOString());
  };

  const hybrid = createHybridSearch({
    db, search: notes.search, items: notes.items, store,
    embedder: options.embedder ?? queryEmbedder({}),
    engine: options.engine ?? (() => 'ready'),
    status: () => ({ vectors: store.available() && store.open() ? store.count() : 0, passages: passageCount, backfillRunning: options.backfillRunning === true }),
    queryPrefix: '',
    ...options.deps,
  });

  return {
    vault, notes, db, harness, store, hybrid, addItem, link,
    close: () => { harness.cleanup(); vault.close(); },
  };
}

export type HybridFixture = ReturnType<typeof openHybridFixture>;
