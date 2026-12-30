import { ELEMENTS_MAP, ENTRY_KEYS, canvasPassages, cardData, cardIsVault, cardItemId } from '@dude-devtools/savesphere-canvas';
import type { CanvasElement } from '@dude-devtools/savesphere-canvas';
import { collectOrphanedInk, createNoteDoc, extractPassages } from '@dude-devtools/savesphere-doc';
import { annotationPassageBlockId, annotationPassages } from '@dude-devtools/savesphere-pdf/annotations';
import { isNoteLikeItemType } from '@dude-devtools/savesphere';
import { canvasDocId, noteBodyDocId } from '@dude-devtools/savesphere/doc-kinds';
import type { DocKind } from '@dude-devtools/savesphere/doc-kinds';
import type { Db } from '@dude-devtools/sqlite-store';
import * as Y from 'yjs';
import { pinTitleLinks } from './link-pinning.js';
import { scrubRecognition } from './recognition-scrub.js';

/**
 * The ONE preparation of a document before anything made from it reaches a guest (32-SS6, Milestone 1058, PD-273, PD-274 as amended by spike 1049): typed `[[Title]]` links are pinned to IDs, stale recognition
 * records are removed and canvas cards lose anything but the ID they point at. The live document is prepared by a Hub edit (`guest-document.ts`); search, export and history prepare a THROWAWAY copy of a state
 * here and never write anything.
 */
export interface Prepared {
  pinned: number;
  scrubbed: number;
  cards: number;
}

export const hasPending = (doc: Y.Doc): boolean => doc.store.pendingStructs !== null || doc.store.pendingDs !== null;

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

/** Prepares a document in place. Call inside a transaction of `doc`. `unresolved` receives the typed titles that named no item and so stay as typed. */
export function prepareGuestDoc(doc: Y.Doc, kind: DocKind, db: Db, itemId: string, unresolved?: string[]): Prepared {
  const links = kind === 'note-body' ? pinTitleLinks(doc, db, itemId) : undefined;
  unresolved?.push(...(links?.unresolved ?? []));
  return {
    pinned: links?.changed ?? 0,
    scrubbed: scrubRecognition(doc, kind),
    cards: kind === 'canvas' ? stripCards(doc) : 0,
  };
}

/** A prepared copy of a stored state (live or a saved version), or null while it waits for an update that has not arrived. The caller destroys it. */
export function guestCopy(state: Uint8Array, kind: DocKind, db: Db, itemId: string): Y.Doc | null {
  const doc = kind === 'note-body' ? createNoteDoc() : new Y.Doc();
  Y.applyUpdate(doc, state);
  if (hasPending(doc)) {
    doc.destroy();
    return null;
  }
  if (kind === 'note-body') collectOrphanedInk(doc);
  doc.transact(() => void prepareGuestDoc(doc, kind, db, itemId));
  return doc;
}

/** The item's own document: its canvas, or its note body. A file has none. */
export function ownDocOf(type: string, itemId: string): { docId: string; kind: 'canvas' | 'note-body' } | undefined {
  if (type === 'canvas') return { docId: canvasDocId(itemId), kind: 'canvas' };
  return isNoteLikeItemType(type) || type === 'bookmark' ? { docId: noteBodyDocId(itemId), kind: 'note-body' } : undefined;
}

/** A prepared copy of a stored document of an item: undefined when there is none, null while it is pending. Reading creates nothing. */
export function storedGuestCopy(db: Db, itemId: string, docId: string, kind: DocKind): Y.Doc | null | undefined {
  const row = db.prepare('SELECT state FROM doc_state WHERE doc_id = ? AND item_id = ?').get(docId, itemId) as { state: Uint8Array } | undefined;
  return row === undefined ? undefined : guestCopy(row.state, kind, db, itemId);
}

/** The annotation layers that belong to the item's live files. */
export const liveLayers = (db: Db, itemId: string): Array<{ docId: string; attachmentId: string }> =>
  (db.prepare('SELECT l.doc_id AS d, l.attachment_id AS a FROM pdf_annotation_layers l JOIN attachments a ON a.id = l.attachment_id WHERE l.item_id = ? AND a.item_id = l.item_id AND a.trashed_at IS NULL AND l.source_sha256 = a.blob_sha256 ORDER BY l.doc_id')
    .all(itemId) as unknown as Array<{ d: string; a: string }>).map((row) => ({ docId: row.d, attachmentId: row.a }));

export interface GuestPassage {
  blockId: string;
  kind: string;
  text: string;
  attachmentId?: string;
}

/** The words of an item as a guest's own copy of its documents holds them: the body or canvas, then the annotations of its live PDFs. Never the stored search index. */
export function guestDocPassages(db: Db, itemId: string, type: string): GuestPassage[] {
  const out: GuestPassage[] = [];
  const own = ownDocOf(type, itemId);
  const body = own === undefined ? undefined : storedGuestCopy(db, itemId, own.docId, own.kind);
  if (own !== undefined && body !== undefined && body !== null) {
    if (own.kind === 'canvas') out.push(...canvasPassages(body).map((p) => ({ blockId: p.blockId, kind: p.kind, text: p.text })));
    else out.push(...extractPassages(body).map((p) => ({ blockId: p.blockId, kind: p.fieldKind, text: p.text })));
    body.destroy();
  }
  for (const layer of liveLayers(db, itemId)) {
    const copy = storedGuestCopy(db, itemId, layer.docId, 'pdf-annotations');
    if (copy === undefined || copy === null) continue;
    out.push(...annotationPassages(copy).map((p) => ({ blockId: annotationPassageBlockId(p), kind: p.kind, text: p.text, attachmentId: layer.attachmentId })));
    copy.destroy();
  }
  return out;
}
