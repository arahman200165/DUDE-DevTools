import { ELEMENTS_MAP, ENTRY_KEYS, cardData, cardIsVault, cardItemId } from '@dude-devtools/savesphere-canvas';
import type { CanvasElement } from '@dude-devtools/savesphere-canvas';
import { canvasDocId, docKindOfId, noteBodyDocId } from '@dude-devtools/savesphere/doc-kinds';
import type { DocKind } from '@dude-devtools/savesphere/doc-kinds';
import { isNoteLikeItemType } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import * as Y from 'yjs';
import { DocError } from '../docs/doc-store.js';
import type { DocStore } from '../docs/doc-store.js';
import { pinTitleLinks } from './link-pinning.js';
import { scrubRecognition } from './recognition-scrub.js';

/**
 * The guest document reader (32-SS6, Milestone 1058, PD-273 and PD-274 as amended by spike 1049): the ONE way a document's state reaches a guest. It decides nothing about access; the caller has asked the grant
 * resolver for the item first.
 *
 * What leaves is an update computed from the LOADED document, never the stored state bytes, the writer's bytes or the update log, so deleted content is gone. It is refused while the document holds pending
 * structures (an update whose predecessor has not arrived: its bytes would be re-encoded as they were written, deleted text included). Before encoding, the owner's content is prepared with a Hub edit: typed
 * `[[Title]]` links are pinned to IDs (`link-pinning.ts`), stale recognition records are removed (`recognition-scrub.ts`) and canvas cards lose anything but the ID they point at (an older card stored a title).
 */
export type GuestDocument =
  | { status: 'ok'; docId: string; kind: DocKind; state: Uint8Array; prepared: { pinned: number; scrubbed: number; cards: number } }
  | { status: 'missing' }
  /** The document cannot be handed out right now: it waits for an update that has not arrived. */
  | { status: 'pending' };

export interface GuestDocumentReader {
  /** The state of an item's document: its body, its canvas or, with `docId`, one PDF annotation layer. */
  read(itemId: string, docId?: string): GuestDocument;
}

const hasPending = (doc: Y.Doc): boolean => doc.store.pendingStructs !== null || doc.store.pendingDs !== null;

/** Rewrites every card to the ID it points at (and the vault marker) and nothing else. Returns how many changed. */
function stripCards(doc: Y.Doc): number {
  if (!doc.share.has(ELEMENTS_MAP)) return 0;
  let stripped = 0;
  for (const entry of doc.getMap<unknown>(ELEMENTS_MAP).values()) {
    if (!(entry instanceof Y.Map) || entry.get(ENTRY_KEYS.kind) !== 'card') continue;
    const data: unknown = entry.get(ENTRY_KEYS.data);
    const card = { kind: 'card', data } as Pick<CanvasElement, 'kind' | 'data'>;
    const itemId = cardItemId(card);
    const clean = itemId === undefined ? {} : cardData(itemId, cardIsVault(card));
    if (typeof data === 'object' && data !== null && Object.keys(data).every((key) => key in clean)) continue;
    entry.set(ENTRY_KEYS.data, clean);
    stripped += 1;
  }
  return stripped;
}

export function createGuestDocumentReader(options: { db: Db; docs: DocStore }): GuestDocumentReader {
  const { db, docs } = options;

  /** The document a request names, or null when this item has none such. */
  function address(itemId: string, docId: string | undefined): { itemId: string; docId: string; kind: DocKind } | null {
    const row = db.prepare('SELECT type FROM items WHERE id = ?').get(itemId) as { type: string } | undefined;
    if (row === undefined) return null;
    const own = row.type === 'canvas' ? canvasDocId(itemId) : isNoteLikeItemType(row.type) || row.type === 'bookmark' ? noteBodyDocId(itemId) : undefined;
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
    read(itemId, docId) {
      const found = address(itemId, docId);
      if (found === null) return { status: 'missing' };
      const ref = { itemId, docId: found.docId };
      const prepared = { pinned: 0, scrubbed: 0, cards: 0 };
      try {
        if (docs.hubEdit(ref, hasPending).result) return { status: 'pending' };
        // Brings the body up to date first: the strokes of deleted blocks are collected, so their records are stale by now.
        if (found.kind === 'note-body') docs.materializer.run(itemId);
        docs.hubEdit(ref, (doc) => doc.transact(() => {
          if (found.kind === 'note-body') prepared.pinned = pinTitleLinks(doc, db).changed;
          prepared.scrubbed = scrubRecognition(doc, found.kind);
          if (found.kind === 'canvas') prepared.cards = stripCards(doc);
        }));
        // The links and passages follow the pinned text.
        if (found.kind === 'note-body' && prepared.pinned > 0) docs.materializer.run(itemId);
        const state = docs.hubEdit(ref, (doc) => (hasPending(doc) ? null : Y.encodeStateAsUpdate(doc))).result;
        return state === null ? { status: 'pending' } : { status: 'ok', docId: found.docId, kind: found.kind, state, prepared };
      } catch (error) {
        if (error instanceof DocError && (error.code === 'not-found' || error.code === 'unsupported-type')) return { status: 'missing' };
        throw error;
      }
    },
  };
}
