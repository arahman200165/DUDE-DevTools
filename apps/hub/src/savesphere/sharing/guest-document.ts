import { docKindOfId } from '@dude-devtools/savesphere/doc-kinds';
import type { DocKind } from '@dude-devtools/savesphere/doc-kinds';
import type { Db } from '@dude-devtools/sqlite-store';
import * as Y from 'yjs';
import { DocError } from '../docs/doc-store.js';
import type { DocStore } from '../docs/doc-store.js';
import { hasPending, ownDocOf, prepareGuestDoc } from './guest-copy.js';
import type { Prepared } from './guest-copy.js';

/**
 * The guest document reader (32-SS6, Milestone 1058, PD-273 and PD-274 as amended by spike 1049): the ONE way a document's state reaches a guest. It decides nothing about access; the caller has asked the grant
 * resolver for the item first.
 *
 * What leaves is an update computed from the LOADED document, never the stored state bytes, the writer's bytes or the update log, so deleted content is gone. It is refused while the document holds pending
 * structures (an update whose predecessor has not arrived: its bytes would be re-encoded as they were written, deleted text included). Before encoding, the owner's content is prepared with a Hub edit (`guest-copy.ts`: typed
 * `[[Title]]` links pinned to IDs, stale recognition records removed, canvas cards cut to the ID they point at, since an older card stored a title).
 */
export type GuestDocument =
  | { status: 'ok'; docId: string; kind: DocKind; state: Uint8Array; prepared: Prepared; unresolved: string[] }
  | { status: 'missing' }
  /** The document cannot be handed out right now: it waits for an update that has not arrived. */
  | { status: 'pending' };

export interface GuestDocumentReader {
  /**
   * The state of an item's document: its body, its canvas or, with `docId`, one PDF annotation layer. `collect: false` (the live relay) leaves orphaned ink to the materializer's own quiet period, so that
   * reading never removes strokes an editor is moving between blocks.
   */
  read(itemId: string, docId?: string, options?: { collect?: boolean }): GuestDocument;
  /** Which stored revision `read` would start from, without loading anything; null when the item has no such document or it was never written. */
  revision(itemId: string, docId?: string): { docId: string; stamp: string } | null;
}

export function createGuestDocumentReader(options: { db: Db; docs: DocStore }): GuestDocumentReader {
  const { db, docs } = options;

  /** The document a request names, or null when this item has none such. */
  function address(itemId: string, docId: string | undefined): { itemId: string; docId: string; kind: DocKind } | null {
    const row = db.prepare('SELECT type FROM items WHERE id = ?').get(itemId) as { type: string } | undefined;
    if (row === undefined) return null;
    const own = ownDocOf(row.type, itemId)?.docId;
    const wanted = docId ?? own;
    if (wanted === undefined) return null;
    const kind = docKindOfId(wanted);
    if (kind === null) return null;
    if (kind !== 'pdf-annotations') return wanted === own ? { itemId, docId: wanted, kind } : null;
    // A layer of an attachment in the trash is not part of the item.
    const layer = db.prepare(
      'SELECT 1 AS x FROM pdf_annotation_layers l JOIN attachments a ON a.id = l.attachment_id WHERE l.doc_id = ? AND l.item_id = ? AND a.item_id = l.item_id AND a.trashed_at IS NULL',
    ).get(wanted, itemId);
    return layer === undefined ? null : { itemId, docId: wanted, kind };
  }

  return {
    revision(itemId, docId) {
      const found = address(itemId, docId);
      if (found === null) return null;
      const row = db.prepare('SELECT last_seq, updated_at FROM doc_state WHERE doc_id = ? AND item_id = ?').get(found.docId, itemId) as { last_seq: number; updated_at: string } | undefined;
      return row === undefined ? null : { docId: found.docId, stamp: `${row.last_seq}:${row.updated_at}` };
    },

    read(itemId, docId, { collect = true } = {}) {
      const found = address(itemId, docId);
      if (found === null) return { status: 'missing' };
      const ref = { itemId, docId: found.docId };
      let prepared: Prepared = { pinned: 0, scrubbed: 0, cards: 0 };
      const unresolved: string[] = [];
      try {
        if (docs.hubEdit(ref, hasPending).result) return { status: 'pending' };
        // Brings the body up to date first: the strokes of deleted blocks are collected, so their records are stale by now.
        if (found.kind === 'note-body' && collect) docs.materializer.run(itemId);
        docs.hubEdit(ref, (doc) => doc.transact(() => void (prepared = prepareGuestDoc(doc, found.kind, db, itemId, unresolved))));
        // The links and passages follow the pinned text.
        if (found.kind === 'note-body' && collect && prepared.pinned > 0) docs.materializer.run(itemId);
        const state = docs.hubEdit(ref, (doc) => (hasPending(doc) ? null : Y.encodeStateAsUpdate(doc))).result;
        return state === null ? { status: 'pending' } : { status: 'ok', docId: found.docId, kind: found.kind, state, prepared, unresolved };
      } catch (error) {
        if (error instanceof DocError && (error.code === 'not-found' || error.code === 'unsupported-type')) return { status: 'missing' };
        throw error;
      }
    },
  };
}
