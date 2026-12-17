import type { Db } from '@dude-devtools/sqlite-store';
import { embeddableItemIdsAfter, embeddablePassagesOf } from './passages.js';
import { vectorProcessorIdentity } from './vector-store.js';
import type { VectorModelMeta, VectorStore } from './vector-store.js';

/**
 * The drift check (32-SS5, Milestone 1028; PD-255 as amended by spike 1002): compares `vectors.db` with the passage table by an APPLICATION query (the two databases are never joined), item by item in id order so
 * memory stays bounded, and reports four things:
 *
 * - **missing**: an embeddable passage with no vector;
 * - **stale**: a passage whose vector was made from different text (the content hash differs);
 * - **orphaned**: a vector row with no embeddable passage (the passage went, or its item is in the trash, a vault id or gone);
 * - **model mismatch**: the store's model is not the expected one (every vector is then stale in effect).
 *
 * Vault items and trashed items are excluded by construction: `embeddablePassagesOf` returns nothing for them, so a vector of theirs is an orphan and a passage of theirs is never "missing". The report carries counts only, never a
 * passage, a title or a vector. With `repair`, missing and stale items are handed to `enqueueItem` (the pipeline's `ai.embed` enqueue, which is idempotent and does nothing while the task is off or the engine is a stub) and
 * orphans are deleted; nothing else changes.
 */
export interface DriftReport {
  /** ISO-8601 time of the check. */
  checkedAt: string;
  /** False when the store is unavailable or has no model: nothing to compare. */
  comparable: boolean;
  items: number;
  passages: number;
  vectors: number;
  missing: number;
  stale: number;
  orphaned: number;
  /** Items with at least one missing or stale passage. */
  itemsToEmbed: number;
  modelMismatch: boolean;
  /** Present after a `repair`. */
  repair?: { enqueuedItems: number; skippedItems: number; orphansDeleted: number };
}

export const DRIFT_PAGE_ITEMS = 200;

export interface DriftOptions {
  db: Db;
  store: VectorStore;
  now: () => number;
  /** The model the Hub expects the store to hold; absent means "whatever it holds". */
  expectedModel?: VectorModelMeta;
  /** Enqueues `ai.embed` for an item; returns whether a job was queued (or already was). */
  enqueueItem?: (itemId: string) => boolean;
  repair?: boolean;
}

export function runDriftCheck(options: DriftOptions): DriftReport {
  const { db, store } = options;
  const checkedAt = new Date(options.now()).toISOString();
  const empty: DriftReport = { checkedAt, comparable: false, items: 0, passages: 0, vectors: 0, missing: 0, stale: 0, orphaned: 0, itemsToEmbed: 0, modelMismatch: false };
  if (!store.available() || !store.open()) return empty;
  const stored = store.modelMeta();
  if (stored === null) return empty;
  const expected = options.expectedModel;
  const modelMismatch = expected !== undefined && (expected.dimension !== stored.dimension || vectorProcessorIdentity(expected) !== vectorProcessorIdentity(stored));

  const report: DriftReport = { ...empty, comparable: true, vectors: store.count(), modelMismatch };
  const toEmbed = new Set<string>();
  const orphanItems = new Map<string, Array<{ blockId: string; seq: number }>>();
  const visited = new Set<string>();

  // Pass 1: every item that has embeddable passages, against the vectors it holds.
  let after: string | null = null;
  for (;;) {
    const ids = embeddableItemIdsAfter(db, after, DRIFT_PAGE_ITEMS);
    if (ids.length === 0) break;
    for (const itemId of ids) {
      visited.add(itemId);
      report.items += 1;
      const passages = embeddablePassagesOf(db, itemId);
      const byPassage = new Map<string, { chunks: string[] }>();
      for (const row of store.entriesOfItem(itemId)) {
        const key = `${row.blockId}\u0000${row.seq}`;
        const entry = byPassage.get(key) ?? { chunks: [] };
        entry.chunks.push(row.contentHash);
        byPassage.set(key, entry);
      }
      const live = new Set<string>();
      for (const passage of passages) {
        report.passages += 1;
        const key = `${passage.blockId}\u0000${passage.seq}`;
        live.add(key);
        const held = byPassage.get(key);
        if (held === undefined) { report.missing += 1; toEmbed.add(itemId); continue; }
        if (held.chunks.some((hash) => hash !== passage.hash)) { report.stale += 1; toEmbed.add(itemId); }
      }
      for (const [key, held] of byPassage) {
        if (live.has(key)) continue;
        report.orphaned += held.chunks.length;
        const [blockId, seq] = key.split('\u0000') as [string, string];
        const list = orphanItems.get(itemId) ?? [];
        list.push({ blockId, seq: Number(seq) });
        orphanItems.set(itemId, list);
      }
    }
    after = ids[ids.length - 1] as string;
    if (ids.length < DRIFT_PAGE_ITEMS) break;
  }

  // Pass 2: items that hold vectors but have no embeddable passage at all (gone, trashed, vault, emptied): every vector is an orphan.
  let vectorAfter: string | null = null;
  const wholeItemOrphans: string[] = [];
  for (;;) {
    const ids = store.itemIdsAfter(vectorAfter, DRIFT_PAGE_ITEMS);
    if (ids.length === 0) break;
    for (const itemId of ids) {
      if (visited.has(itemId)) continue;
      report.orphaned += store.entriesOfItem(itemId).length;
      wholeItemOrphans.push(itemId);
    }
    vectorAfter = ids[ids.length - 1] as string;
    if (ids.length < DRIFT_PAGE_ITEMS) break;
  }

  report.itemsToEmbed = toEmbed.size;
  if (options.repair === true) {
    let enqueuedItems = 0;
    let skippedItems = 0;
    for (const itemId of toEmbed) {
      if (options.enqueueItem?.(itemId) === true) enqueuedItems += 1; else skippedItems += 1;
    }
    let orphansDeleted = 0;
    for (const [itemId, passages] of orphanItems) orphansDeleted += store.deletePassages(itemId, passages);
    for (const itemId of wholeItemOrphans) orphansDeleted += store.deleteByItem(itemId);
    report.repair = { enqueuedItems, skippedItems, orphansDeleted };
  }
  return report;
}
