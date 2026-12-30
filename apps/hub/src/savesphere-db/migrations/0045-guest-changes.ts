import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v45 (32-SS6, Milestone 1069, PD-274): what the guest create, upload, trash, move, tag and property routes leave behind.
 *
 * `item_revisions.guest_id` names the guest whose change made a metadata revision (null for everyone else).
 * `guest_attachments` is which files a guest uploaded: their sizes are the guest's stored bytes (2 GB), and an upload of a guest never starts AI work by itself.
 * `guest_activity` is what guests did, for the activity feed: ids and a closed action name, bounded by the writer. It cascades with its item or notebook.
 * All are kept content. Never edit once shipped.
 */
export const saveSphereMigration0045: Migration = {
  version: 45,
  name: 'guest-changes',
  minReaderVersion: 45,
  sql: `
ALTER TABLE item_revisions ADD COLUMN guest_id TEXT;
CREATE TABLE guest_attachments (
  attachment_id TEXT PRIMARY KEY REFERENCES attachments(id) ON DELETE CASCADE,
  guest_id TEXT NOT NULL,
  added_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_guest_attachments_guest ON guest_attachments(guest_id);
CREATE TABLE guest_activity (
  seq INTEGER PRIMARY KEY,
  guest_id TEXT NOT NULL,
  item_id TEXT REFERENCES items(id) ON DELETE CASCADE,
  collection_id TEXT REFERENCES collections(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_guest_activity_item ON guest_activity(item_id);
CREATE INDEX idx_guest_activity_collection ON guest_activity(collection_id);
`,
};
