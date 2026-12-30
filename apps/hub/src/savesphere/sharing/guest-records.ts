import type { Db } from '@dude-devtools/sqlite-store';

/**
 * What the Hub remembers about guest writes (32-SS6, Milestone 1068; migration 0044): the Yjs client IDs a guest introduced to a document, and the titles guests typed as `[[Title]]` in an item's
 * documents. The doc store writes both in the transaction of the update itself.
 */
export interface GuestWrite {
  guestId: string;
  /** Client IDs this update introduced to the document. */
  clients: readonly number[];
  /** Titles this update typed as links. */
  typedTitles: readonly string[];
  /** The shares that reach the written item (32-SS6, Milestone 1076); absent means every share of the guest. */
  shares?: readonly string[];
}

export function recordGuestWrite(db: Db, itemId: string, docId: string, write: GuestWrite, at: string): void {
  const client = db.prepare('INSERT OR IGNORE INTO guest_doc_clients(doc_id, client, item_id, guest_id, added_at) VALUES(?, ?, ?, ?, ?)');
  for (const id of write.clients) client.run(docId, id, itemId, write.guestId, at);
  const title = db.prepare('INSERT OR IGNORE INTO guest_typed_links(item_id, title, guest_id, added_at) VALUES(?, ?, ?, ?)');
  for (const typed of write.typedTitles) title.run(itemId, typed, write.guestId, at);
}

/** Who introduced a client ID to a document through a guest write, if a guest did. */
export const guestOfClient = (db: Db, docId: string, client: number): string | undefined =>
  (db.prepare('SELECT guest_id FROM guest_doc_clients WHERE doc_id = ? AND client = ?').get(docId, client) as { guest_id: string } | undefined)?.guest_id;

/** Whether a guest typed this title in the item's documents (ASCII case-insensitive, as title matching is): such a link never resolves there. */
export const isGuestTypedTitle = (db: Db, itemId: string, title: string): boolean =>
  db.prepare('SELECT 1 FROM guest_typed_links WHERE item_id = ? AND title = ?').get(itemId, title) !== undefined;

/** A copy of a document (a conflict copy) holds the same client IDs and typed links as its source. */
export function copyGuestRecords(db: Db, from: { itemId: string; docId: string }, to: { itemId: string; docId: string }): void {
  db.prepare('INSERT OR IGNORE INTO guest_doc_clients(doc_id, client, item_id, guest_id, added_at) SELECT ?, client, ?, guest_id, added_at FROM guest_doc_clients WHERE doc_id = ?').run(to.docId, to.itemId, from.docId);
  db.prepare('INSERT OR IGNORE INTO guest_typed_links(item_id, title, guest_id, added_at) SELECT ?, title, guest_id, added_at FROM guest_typed_links WHERE item_id = ?').run(to.itemId, from.itemId);
  // Who wrote what (Milestone 1076): the copy's characters have the same IDs, and its title and values may be a guest's.
  db.prepare('INSERT INTO guest_ranges(doc_id, item_id, client, clock_from, clock_to, guest_id, guest_shares, source) SELECT ?, ?, client, clock_from, clock_to, guest_id, guest_shares, source FROM guest_ranges WHERE doc_id = ?')
    .run(to.docId, to.itemId, from.docId);
  db.prepare('INSERT OR IGNORE INTO guest_prints(kind, hash, doc_id, item_id, guest_id, guest_shares) SELECT kind, hash, ?, ?, guest_id, guest_shares FROM guest_prints WHERE doc_id = ?').run(to.docId, to.itemId, from.docId);
  db.prepare('UPDATE items SET (title_guest_id, title_guest_shares) = (SELECT title_guest_id, title_guest_shares FROM items s WHERE s.id = ? AND s.title = items.title) WHERE id = ? AND EXISTS (SELECT 1 FROM items s WHERE s.id = ? AND s.title = items.title)')
    .run(from.itemId, to.itemId, from.itemId);
}
