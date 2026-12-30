import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v44 (32-SS6, Milestone 1068, PD-274 as amended by spikes 1049 and 1050): who wrote what, as far as letting a guest write needs it.
 *
 * `doc_updates.guest_id` and `doc_snapshots.device_id`/`guest_id` record the actor of an update and of the newest update a saved version covers (both null for the owner's web session and for the Hub's own edits).
 * `guest_doc_clients` is the Yjs client IDs each guest introduced to a document: a guest may write only under one of theirs or a new one.
 * `guest_typed_links` is the titles guests typed as `[[Title]]` in an item's documents: none of them ever resolves there, in the materializer or in link pinning, so a guest cannot learn whether a title exists.
 * All are kept content: without them a restored Hub would resolve a guest's typed links. They cascade with their item. Never edit once shipped.
 */
export const saveSphereMigration0044: Migration = {
  version: 44,
  name: 'guest-writes',
  minReaderVersion: 44,
  sql: `
ALTER TABLE doc_updates ADD COLUMN guest_id TEXT;
ALTER TABLE doc_snapshots ADD COLUMN device_id TEXT;
ALTER TABLE doc_snapshots ADD COLUMN guest_id TEXT;
CREATE TABLE guest_doc_clients (
  doc_id TEXT NOT NULL,
  client INTEGER NOT NULL,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  guest_id TEXT NOT NULL,
  added_at TEXT NOT NULL,
  PRIMARY KEY (doc_id, client)
) STRICT;
CREATE INDEX idx_guest_doc_clients_item ON guest_doc_clients(item_id);
CREATE TABLE guest_typed_links (
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  title TEXT NOT NULL COLLATE NOCASE,
  guest_id TEXT NOT NULL,
  added_at TEXT NOT NULL,
  PRIMARY KEY (item_id, title)
) STRICT;
`,
};
