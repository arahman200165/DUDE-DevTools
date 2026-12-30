import type { PublicLinkItem, PublicLinkItemResponse, PublicLinkItemsResponse, PublicLinkShareResponse, SaveSphereGuestItem } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';
import * as Y from 'yjs';
import { recognitionMapName } from '@dude-devtools/savesphere-doc';
import { createGrantResolver } from './grant-resolver.js';
import { createGuestItemRelations } from './guest-item-relations.js';
import { describeGuestItem, guestBookmark, guestItemPage } from './guest-read-model.js';
import type { ReachEngine } from './target-reach.js';

/**
 * What a public link's visitor is answered about its content (32-SS6, Milestone 1062, PD-270, PD-273, PD-277). It is the guest read model with less: every answer is decided by the same grant resolver
 * (`linkAccess`) and described by the same function, then picked field by field. No capability, tag, property, history, comment, AI text, OCR or search. The caller has already checked the VISIT.
 */
export interface PublicReadModel {
  share(linkId: string): PublicLinkShareResponse | null;
  /** Throws `SaveSphereError('invalid')` for an unreadable cursor. */
  items(linkId: string, query: { notebookId?: string | undefined; cursor?: string | undefined; limit?: number | undefined }): PublicLinkItemsResponse | null;
  item(linkId: string, itemId: string): PublicLinkItemResponse['item'] | null;
}

const publicItem = (item: SaveSphereGuestItem): PublicLinkItem => ({ id: item.id, type: item.type, title: item.title, createdAt: item.createdAt, updatedAt: item.updatedAt });

export function createPublicReadModel(options: { db: Db; now?: () => number; engine?: () => ReachEngine | undefined }): PublicReadModel {
  const { db } = options;
  const resolver = createGrantResolver(options);
  const relations = createGuestItemRelations(options);

  return {
    share(linkId) {
      const share = resolver.linkAccess(linkId).share(linkId);
      if (share === undefined) return null;
      return { share: { kind: share.kind, title: share.title }, notebooks: share.notebooks.map((n) => ({ id: n.id, name: n.name, parentId: n.parentId })) };
    },

    items(linkId, query) {
      const page = guestItemPage(db, () => resolver.linkAccess(linkId), linkId, query);
      return page === null ? null : { items: page.items.map(publicItem), nextCursor: page.nextCursor };
    },

    item(linkId, itemId) {
      const access = resolver.linkAccess(linkId);
      const found = describeGuestItem(db, access, itemId);
      if (found === null) return null;
      return { ...publicItem(found.item), ...guestBookmark(db, found.item), notebooks: found.allowed.notebooks.map((n) => ({ id: n.id, name: n.name })), ...relations.links(access, itemId) };
    },
  };
}

/** Every handwriting recognition map is named with this. */
const RECOGNITION_PREFIX = recognitionMapName('');

/**
 * A guest's prepared state (`guest-document.ts`) without any handwriting recognition, which is recognized text a public link does not show (PD-277). Done on a throwaway copy: the removed records are not in
 * what is encoded, and the owner's document is not touched.
 */
export function withoutRecognition(state: Uint8Array): Uint8Array {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    doc.transact(() => {
      for (const name of [...doc.share.keys()]) if (name.startsWith(RECOGNITION_PREFIX)) doc.getMap(name).clear();
    });
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}
