import type { DocKind } from '@dude-devtools/savesphere/doc-kinds';
import type { Db } from '@dude-devtools/sqlite-store';
import type { DocStore } from '../docs/doc-store.js';
import type { Prepared } from './guest-copy.js';
import { createGuestDocumentReader } from './guest-document.js';
import { titleTarget } from './link-pinning.js';
import { withoutRecognition } from './public-read-model.js';

/**
 * A public link's document state, prepared once per stored revision (32-SS6, Milestone 1066): preparing and encoding one is synchronous work a visitor could otherwise repeat at will. It decides nothing about
 * access: the caller asks the grant resolver on every request first, and the reader's own address check (item type, live PDF layer) runs on every read too. A document whose typed titles have since started to
 * name an item is prepared again, so it gets pinned as before. Nothing here depends on which link asks.
 */
const MAX_ENTRIES = 32;
const MAX_CHARS = 16 * 1024 * 1024;

export type PublicDocument =
  | { status: 'ok'; docId: string; kind: DocKind; stateBase64: string; prepared: Prepared }
  | { status: 'missing' }
  | { status: 'pending' };

interface Entry {
  db: Db;
  stamp: string;
  kind: DocKind;
  stateBase64: string;
  unresolved: readonly string[];
}

export function createPublicDocumentCache() {
  /** By `doc_id`, least recently read first. */
  const entries = new Map<string, Entry>();
  let chars = 0;

  const drop = (docId: string): void => {
    chars -= entries.get(docId)?.stateBase64.length ?? 0;
    entries.delete(docId);
  };
  const keep = (docId: string, entry: Entry): void => {
    drop(docId);
    entries.set(docId, entry);
    chars += entry.stateBase64.length;
    for (const oldest of entries.keys()) {
      if (entries.size <= MAX_ENTRIES && chars <= MAX_CHARS) break;
      drop(oldest);
    }
  };

  return {
    read(source: { db: Db; docs: DocStore }, itemId: string, docId?: string): PublicDocument {
      const { db } = source;
      const reader = createGuestDocumentReader(source);
      const now = reader.revision(itemId, docId);
      const held = now === null ? undefined : entries.get(now.docId);
      if (now !== null && held !== undefined && held.db === db && held.stamp === now.stamp && held.unresolved.every((title) => titleTarget(db, itemId, title) === undefined)) {
        keep(now.docId, held);
        return { status: 'ok', docId: now.docId, kind: held.kind, stateBase64: held.stateBase64, prepared: { pinned: 0, scrubbed: 0, cards: 0 } };
      }
      const read = reader.read(itemId, docId);
      if (read.status !== 'ok') return read;
      const stateBase64 = Buffer.from(withoutRecognition(read.state)).toString('base64');
      // Preparing may have written a revision of its own: the entry belongs to the one that was encoded.
      const after = reader.revision(itemId, docId);
      if (after !== null) keep(after.docId, { db, stamp: after.stamp, kind: read.kind, stateBase64, unresolved: read.unresolved });
      return { status: 'ok', docId: read.docId, kind: read.kind, stateBase64, prepared: read.prepared };
    },
  };
}
