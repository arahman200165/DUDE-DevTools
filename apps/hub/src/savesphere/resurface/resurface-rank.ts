import type { NearDuplicateStore } from '../ai/organize/near-duplicates.js';

/**
 * The similarity behind the optional re-rank (32-SS5, Milestone 1038, PD-259, PD-255): the cosine of an item's stored vectors to the CENTROID of the owner's recent-activity vectors (the notes changed most recently). It reads
 * ONLY vectors that are already in the vector index (read through the vector store, never by path): no query is embedded, no model and no provider is called, so there is nothing to bill and nothing to send, and the local embedder is not involved (hybrid search is the
 * same). A candidate with no stored vector has no similarity, and the re-rank puts it after the ones that have one.
 */
const PER_ITEM_VECTORS = 4;

function unit(vector: Float32Array): Float32Array | undefined {
  let sum = 0;
  for (const value of vector) sum += value * value;
  const norm = Math.sqrt(sum);
  if (!(norm > 0)) return undefined;
  return vector.map((value) => value / norm);
}

function itemVector(store: NearDuplicateStore, itemId: string): Float32Array | undefined {
  let rows;
  try { rows = store.entriesOfItem(itemId).slice(0, PER_ITEM_VECTORS); } catch { return undefined; }
  let total: Float32Array | undefined;
  for (const row of rows) {
    let vector: Float32Array | undefined;
    try { vector = store.vectorOf(row.rowid); } catch { vector = undefined; }
    if (vector === undefined) continue;
    const normalized = unit(vector);
    if (normalized === undefined) continue;
    if (total === undefined) total = new Float32Array(normalized.length);
    if (normalized.length !== total.length) continue;
    for (let i = 0; i < total.length; i += 1) total[i] = total[i]! + normalized[i]!;
  }
  return total === undefined ? undefined : unit(total);
}

export interface SimilarityReader {
  /** Null when the vector index is not ready or none of the recent items has a vector. */
  similarity: ((itemId: string) => number | null) | null;
}

/** `recentIds`: the owner's recent-activity items, newest first (the caller bounds them). */
export function createSimilarityReader(store: NearDuplicateStore | undefined, recentIds: readonly string[]): SimilarityReader {
  if (store === undefined) return { similarity: null };
  try {
    if (!store.available()) return { similarity: null };
    store.open();
    if (store.modelMeta() === null) return { similarity: null };
  } catch {
    return { similarity: null };
  }
  let centroid: Float32Array | undefined;
  let used = 0;
  for (const id of recentIds) {
    const vector = itemVector(store, id);
    if (vector === undefined) continue;
    if (centroid === undefined) centroid = new Float32Array(vector.length);
    if (vector.length !== centroid.length) continue;
    for (let i = 0; i < centroid.length; i += 1) centroid[i] = centroid[i]! + vector[i]!;
    used += 1;
  }
  const target = centroid === undefined || used === 0 ? undefined : unit(centroid);
  if (target === undefined) return { similarity: null };
  return {
    similarity: (itemId) => {
      const vector = itemVector(store, itemId);
      if (vector === undefined || vector.length !== target.length) return null;
      let dot = 0;
      for (let i = 0; i < target.length; i += 1) dot += target[i]! * vector[i]!;
      return dot;
    },
  };
}
