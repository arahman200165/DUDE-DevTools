import { suggestNearDuplicates, NEAR_DUPLICATE_THRESHOLD_DEFAULT } from '@dude-devtools/savesphere';
import type { NearDuplicateSuggestion } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import { isVaultItem } from '../../recognition/vault-guard.js';
import { VECTOR_KNN_K_MAX, similarityOfDistance } from '../vectors/vector-constants.js';
import type { VectorStore } from '../vectors/vector-store.js';
import { sourceUrlOf } from './organize-reader.js';

/**
 * Near-duplicate candidates (32-SS5, Milestone 1032, PD-257), from the vector index and NOTHING else: no model call, no provider, no text leaves the Hub. The item's own passage vectors are compared with their nearest
 * neighbours (the exact scan of `vectors.db`, excluding the item itself), the per-item best similarity is kept, and the join to items happens HERE in application code (an item that is gone, in the trash or the vault
 * is dropped; a vault item has no `items` row, and no embedding of one exists either). The portable `suggestNearDuplicates` ranks, bounds and explains. The AI never merges: this only reads.
 *
 * The scans run off the Hub thread (`knnBatch`, Milestone 1091).
 */
export type NearDuplicateReason = 'vectors-unavailable' | 'not-embedded' | 'no-model';

export interface NearDuplicateResult {
  duplicates: NearDuplicateSuggestion[];
  reason?: NearDuplicateReason;
}

/** The passage vectors of the subject used as queries (spread across the item), and the neighbours fetched for each. */
export const NEAR_DUPLICATE_QUERY_VECTORS = 6;
export const NEAR_DUPLICATE_NEIGHBOURS = 12;

export type NearDuplicateStore = Pick<VectorStore, 'available' | 'open' | 'modelMeta' | 'entriesOfItem' | 'vectorOf' | 'knnBatch'>;

export interface NearDuplicateFinder {
  find(itemId: string, options?: { threshold?: number }): Promise<NearDuplicateResult>;
}

interface ItemRow { id: string; title: string; trashed_at: string | null }

/** The best similarity to `itemId` of each other item, from the item's own passage vectors against their nearest neighbours (no model call). Shared by the near-duplicate finder and the related-items read (Milestone 1037). `reason` says why there is nothing to compare. */
export async function neighbourSimilarities(store: NearDuplicateStore, itemId: string, options: { queryVectors?: number; neighbours?: number } = {}): Promise<{ best: Map<string, number>; reason?: NearDuplicateReason }> {
  const queryVectors = options.queryVectors ?? NEAR_DUPLICATE_QUERY_VECTORS;
  const neighbours = options.neighbours ?? NEAR_DUPLICATE_NEIGHBOURS;
  const none = new Map<string, number>();
  if (!store.available()) return { best: none, reason: 'vectors-unavailable' };
  let model;
  try {
    store.open();
    model = store.modelMeta();
  } catch {
    return { best: none, reason: 'vectors-unavailable' };
  }
  if (model === null) return { best: none, reason: 'no-model' };
  let rows;
  try { rows = store.entriesOfItem(itemId); } catch { return { best: none, reason: 'vectors-unavailable' }; }
  if (rows.length === 0) return { best: none, reason: 'not-embedded' };
  const queries: Float32Array[] = [];
  const count = Math.min(queryVectors, rows.length);
  for (let i = 0; i < count; i += 1) {
    let query: Float32Array | undefined;
    try { query = store.vectorOf((rows[Math.floor((i * rows.length) / count)] as (typeof rows)[number]).rowid); } catch { query = undefined; }
    if (query !== undefined) queries.push(query);
  }
  const best = new Map<string, number>();
  if (queries.length === 0) return { best };
  // The item's own vectors are asked for on top and dropped here: excluding them inside the scan means naming every other row of the store, which costs more than the scan itself.
  let scans;
  try { scans = await store.knnBatch(queries, Math.min(VECTOR_KNN_K_MAX, neighbours + rows.length)); } catch { return { best: none, reason: 'vectors-unavailable' }; }
  for (const hits of scans) {
    for (const hit of hits.filter((h) => h.itemId !== itemId).slice(0, neighbours)) {
      const similarity = similarityOfDistance(hit.distance, model.scale);
      if (similarity > (best.get(hit.itemId) ?? -1)) best.set(hit.itemId, similarity);
    }
  }
  return { best };
}

export function createNearDuplicateFinder(deps: { db: Db; store: NearDuplicateStore; tagsOf: (itemId: string) => readonly string[] }): NearDuplicateFinder {
  const { db, store } = deps;
  return {
    async find(itemId, options = {}) {
      const near = await neighbourSimilarities(store, itemId);
      if (near.reason !== undefined) return { duplicates: [], reason: near.reason };
      const best = near.best;
      if (best.size === 0) return { duplicates: [] };
      const subject = db.prepare('SELECT id, title, trashed_at FROM items WHERE id = ?').get(itemId) as ItemRow | undefined;
      if (subject === undefined) return { duplicates: [] };
      const ids = [...best.keys()].slice(0, 200);
      const known = db.prepare(`SELECT id, title, trashed_at FROM items WHERE id IN (${ids.map(() => '?').join(', ')})`).all(...ids) as unknown as ItemRow[];
      const candidates = known.filter((row) => row.trashed_at === null && !isVaultItem(db, row.id)).map((row) => ({
        itemId: row.id, similarity: best.get(row.id) ?? 0, title: row.title, tags: deps.tagsOf(row.id), sourceUrl: sourceUrlOf(db, row.id),
      }));
      const duplicates = suggestNearDuplicates({ itemId, title: subject.title, tags: deps.tagsOf(itemId), sourceUrl: sourceUrlOf(db, itemId) }, candidates, { threshold: options.threshold ?? NEAR_DUPLICATE_THRESHOLD_DEFAULT });
      return { duplicates };
    },
  };
}
