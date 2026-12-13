import type * as Y from 'yjs';
import { transaction } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { canvasCardItemIds } from '@dude-devtools/savesphere-canvas';
import { canvasDocId } from '@dude-devtools/savesphere';
import { MATERIALIZE_MAX_WAIT_MS, MATERIALIZE_QUIET_MS, MATERIALIZE_RETRY_MS, realScheduler } from './materializer.js';
import type { DocHost, Scheduler } from './materializer.js';

/**
 * The links of live item cards (32-SS4, Milestone 993, PD-234): a canvas is a backlink of every item one of its cards points at. The links are DERIVED from the canvas document, never shipped by a writer (the materializer's
 * trust rule, PD-158): after a burst of updates the Hub reads its OWN merged `canvas` document, lists the distinct item IDs its cards reference (`canvasCardItemIds`) and replaces the canvas item's derived links with exactly
 * that set through the same `replaceDerivedLinks` path a note's wikilinks use, so a link appears with the first card for an item and goes with the last (a second card, a card inside a frame that is deleted, an undo and
 * a paste into another canvas all come out of "the set the document names now"), and the change feed carries the link rows to the replicas as it does for notes.
 *
 * Rows: `source = 'wikilink'`, `kind = 'wikilink'` (there is no new link kind: the closed set is unchanged), `from_block_id = 'canvas-card'`, `to_item_id` the item. A canvas holds no other derived links (a canvas has no
 * note body), so replacing all of its derived links is replacing exactly the card links.
 *
 * Vault items (PD-138): a vault item has no `items` row, and `replaceDerivedLinks` skips a target that is not an item, but this indexer also checks `vault_items` itself and never hands one on, so a card to a vault
 * item can never create a link row, a feed row or a backlink, with or without the card's vault marker. The same goes for an ID that is the canvas itself.
 *
 * Same shape as the note materializer and the annotation indexer: debounced per item (a burst of drags is one pass), idempotent, one transaction per pass, `doc_state.materialized_seq` records the update a pass reflected,
 * and `catchUp` finishes what a crash or a failed pass left behind.
 */
export const CANVAS_CARD_LINK_BLOCK = 'canvas-card';

export interface CanvasCardIndexerOptions {
  db: Db;
  now: () => number;
  host: Pick<DocHost, 'replaceDerivedLinks'>;
  /** The current merged canvas document and its sequence number (the store's cache). */
  load(itemId: string, docId: string): { doc: Y.Doc; seq: number };
  scheduler?: Scheduler;
  quietMs?: number;
  maxWaitMs?: number;
  retryMs?: number;
  /** Called with the item id when a pass failed (it is retried); never with content. */
  onError?: (itemId: string, error: unknown) => void;
}

export interface CanvasCardIndexer {
  /** Debounced: (re)starts the quiet window of the canvas. */
  schedule(itemId: string): void;
  /** Runs a pass now (cancelling a pending one). Returns how many items the canvas links to afterwards, or null when it has no canvas document. */
  run(itemId: string): number | null;
  flush(): void;
  /** Indexes every canvas whose links are behind its updates (start-up and the periodic sweep). Returns how many ran. */
  catchUp(limit?: number): number;
  pending(): number;
  dispose(): void;
}

interface Pending {
  cancel: () => void;
  firstAt: number;
}

export function createCanvasCardIndexer(options: CanvasCardIndexerOptions): CanvasCardIndexer {
  const { db, now } = options;
  const scheduler = options.scheduler ?? realScheduler;
  const quietMs = options.quietMs ?? MATERIALIZE_QUIET_MS;
  const maxWaitMs = options.maxWaitMs ?? MATERIALIZE_MAX_WAIT_MS;
  const retryMs = options.retryMs ?? MATERIALIZE_RETRY_MS;
  const pending = new Map<string, Pending>();

  const isVault = (itemId: string): boolean => db.prepare('SELECT 1 AS x FROM vault_items WHERE id = ?').get(itemId) !== undefined;

  function run(itemId: string): number | null {
    pending.get(itemId)?.cancel();
    pending.delete(itemId);
    return transaction(db, () => {
      const docId = canvasDocId(itemId);
      if (db.prepare('SELECT 1 AS x FROM doc_state WHERE doc_id = ?').get(docId) === undefined) return null;
      const { doc, seq } = options.load(itemId, docId);
      const targets = canvasCardItemIds(doc).filter((id) => id !== itemId && !isVault(id));
      options.host.replaceDerivedLinks(itemId, targets.map((targetItemId) => ({ blockId: CANVAS_CARD_LINK_BLOCK, targetItemId })), now());
      db.prepare('UPDATE doc_state SET materialized_seq = ? WHERE doc_id = ?').run(seq, docId);
      return targets.length;
    });
  }

  function arm(itemId: string, delay: number, firstAt: number): void {
    const cancel = scheduler.after(delay, () => {
      pending.delete(itemId);
      try {
        run(itemId);
      } catch (error) {
        options.onError?.(itemId, error);
        arm(itemId, retryMs, now());
      }
    });
    pending.set(itemId, { cancel, firstAt });
  }

  return {
    schedule(itemId) {
      const current = pending.get(itemId);
      const at = now();
      const firstAt = current?.firstAt ?? at;
      current?.cancel();
      arm(itemId, Math.max(0, Math.min(quietMs, maxWaitMs - (at - firstAt))), firstAt);
    },
    run,
    flush() {
      for (const itemId of [...pending.keys()]) run(itemId);
    },
    catchUp(limit = 50) {
      const rows = db.prepare("SELECT item_id FROM doc_state WHERE kind = 'canvas' AND materialized_seq < last_seq ORDER BY item_id LIMIT ?").all(limit) as Array<{ item_id: string }>;
      let ran = 0;
      for (const row of rows) {
        try {
          if (run(row.item_id) !== null) ran += 1;
        } catch (error) {
          options.onError?.(row.item_id, error);
        }
      }
      return ran;
    },
    pending: () => pending.size,
    dispose() {
      for (const entry of pending.values()) entry.cancel();
      pending.clear();
    },
  };
}
