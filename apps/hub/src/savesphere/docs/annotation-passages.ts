import { createHash } from 'node:crypto';
import type * as Y from 'yjs';
import { transaction } from '@dude-devtools/sqlite-store';
import type { Db } from '@dude-devtools/sqlite-store';
import { ANNOTATION_PASSAGE_KIND, annotationPassageBlockId, annotationPassages } from '@dude-devtools/savesphere-pdf/annotations';
import { ANNOTATION_ORDINAL_BASE, PROPERTY_ORDINAL_BASE } from '../processing/derived-passages.js';
import { noteDerivedPassagesChanged } from '../replica-passages.js';
import { classifyAnnotationPassages } from '../sharing/provenance.js';
import { MATERIALIZE_MAX_WAIT_MS, MATERIALIZE_QUIET_MS, MATERIALIZE_RETRY_MS, realScheduler } from './materializer.js';
import type { Scheduler } from './materializer.js';

/**
 * The search passages of an item's PDF annotation layers (32-SS4, Milestone 976, PD-226, PD-232). The comments, the text boxes and the recognized annotation ink of every `pdf-annotations`
 * document of an item become `annotation` passages in `doc_blocks` (the table whose rows migration 0010's triggers keep in `doc_blocks_fts`), so a search hit on a comment ranks, filters and
 * highlights like any other passage and says "in an annotation". The `block_id` is `p<pageIndex>.<annotationId>` (`p<pageIndex>.ink` for a page's handwriting): it carries the page anchor the
 * result jumps to.
 *
 * Same trust rule as the note materializer (PD-158): the Hub recomputes the passages from its OWN merged state with `annotationPassages` and trusts nothing a writer ships. Same shape too: a pass is
 * debounced per item (a burst of keystrokes in a comment is one pass), idempotent, and one transaction; `doc_state.materialized_seq` records the update a pass reflected so `catchUp` finishes
 * what a crash left behind. The rows live in their own ordinal range from `ANNOTATION_ORDINAL_BASE`, so neither the note materializer (below the derived range) nor a processor's derived passages
 * (between the two bases) ever touches them. One pass rewrites ALL the item's annotation rows: an item has a few layers (one per PDF attachment and per set of bytes).
 *
 * Vault items are never indexed (PD-138): a vault item has no `items` row and so no attachment and no layer, and the pass still checks `vault_items` and indexes nothing for one.
 */
export interface AnnotationIndexerOptions {
  db: Db;
  now: () => number;
  /** The current merged document and its sequence number (the store's cache). */
  load(itemId: string, docId: string): { doc: Y.Doc; seq: number };
  scheduler?: Scheduler;
  quietMs?: number;
  maxWaitMs?: number;
  retryMs?: number;
  /** Called with the item id when a pass failed (it is retried); never with content. */
  onError?: (itemId: string, error: unknown) => void;
}

export interface AnnotationIndexer {
  /** Debounced: (re)starts the quiet window of the item. */
  schedule(itemId: string): void;
  /** Runs a pass now (cancelling a pending one). Returns how many passages the item has afterwards. */
  run(itemId: string): number;
  /** Runs every pending pass now (shutdown, specs). */
  flush(): void;
  /** Indexes every item with a layer whose passages are behind its updates (start-up and the periodic sweep). Returns how many items ran. */
  catchUp(limit?: number): number;
  pending(): number;
  /** True when the id is a vault item (PD-138): it never has an annotation layer. Lives here so the document store never names a vault table. */
  isVaultItem(itemId: string): boolean;
  /** Cancels timers; does not flush. */
  dispose(): void;
}

interface Pending {
  cancel: () => void;
  firstAt: number;
}

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

export function createAnnotationIndexer(options: AnnotationIndexerOptions): AnnotationIndexer {
  const { db, now } = options;
  const scheduler = options.scheduler ?? realScheduler;
  const quietMs = options.quietMs ?? MATERIALIZE_QUIET_MS;
  const maxWaitMs = options.maxWaitMs ?? MATERIALIZE_MAX_WAIT_MS;
  const retryMs = options.retryMs ?? MATERIALIZE_RETRY_MS;
  const pending = new Map<string, Pending>();

  const isVault = (itemId: string): boolean => db.prepare('SELECT 1 AS x FROM vault_items WHERE id = ?').get(itemId) !== undefined;

  function run(itemId: string): number {
    pending.get(itemId)?.cancel();
    pending.delete(itemId);
    return transaction(db, () => {
      const rows: Array<{ blockId: string; text: string; hash: string }> = [];
      const reflected: Array<{ docId: string; seq: number }> = [];
      const loaded: Array<{ docId: string; doc: Y.Doc }> = [];
      if (!isVault(itemId)) {
        const layers = db.prepare('SELECT doc_id FROM pdf_annotation_layers WHERE item_id = ? ORDER BY doc_id').all(itemId) as Array<{ doc_id: string }>;
        for (const layer of layers) {
          if (db.prepare('SELECT 1 AS x FROM doc_state WHERE doc_id = ?').get(layer.doc_id) === undefined) continue;
          const { doc, seq } = options.load(itemId, layer.doc_id);
          for (const passage of annotationPassages(doc)) rows.push({ blockId: annotationPassageBlockId(passage), text: passage.text, hash: sha256(passage.text) });
          reflected.push({ docId: layer.doc_id, seq });
          loaded.push({ docId: layer.doc_id, doc });
        }
      }
      const before = (db.prepare('SELECT block_id, kind, hash FROM doc_blocks WHERE item_id = ? AND ordinal >= ? AND ordinal < ? ORDER BY ordinal').all(itemId, ANNOTATION_ORDINAL_BASE, PROPERTY_ORDINAL_BASE) as Array<{ block_id: string; kind: string; hash: string }>)
        .map((r) => `${r.block_id}\u0001${r.kind}\u0001${r.hash}`);
      const next = rows.map((r) => `${r.blockId}\u0001${ANNOTATION_PASSAGE_KIND}\u0001${r.hash}`);
      if (before.length !== next.length || before.some((value, i) => value !== next[i])) {
        db.prepare('DELETE FROM doc_blocks WHERE item_id = ? AND ordinal >= ? AND ordinal < ?').run(itemId, ANNOTATION_ORDINAL_BASE, PROPERTY_ORDINAL_BASE);
        const insert = db.prepare('INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, ?, ?, ?, ?, ?)');
        rows.forEach((r, i) => insert.run(itemId, ANNOTATION_ORDINAL_BASE + i, r.blockId, ANNOTATION_PASSAGE_KIND, r.text, r.hash));
        // The replicas are fed the annotation text too (Milestone 988, PD-232): one `passages` feed row per changed pass (none for a vault item, which has no `items` row).
        noteDerivedPassagesChanged(db, itemId, now());
      }
      classifyAnnotationPassages(db, itemId, loaded);
      for (const { docId, seq } of reflected) db.prepare('UPDATE doc_state SET materialized_seq = ? WHERE doc_id = ?').run(seq, docId);
      return rows.length;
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
    isVaultItem: isVault,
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
      const rows = db.prepare("SELECT DISTINCT item_id FROM doc_state WHERE kind = 'pdf-annotations' AND materialized_seq < last_seq ORDER BY item_id LIMIT ?").all(limit) as Array<{ item_id: string }>;
      let ran = 0;
      for (const row of rows) {
        try {
          run(row.item_id);
          ran += 1;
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
