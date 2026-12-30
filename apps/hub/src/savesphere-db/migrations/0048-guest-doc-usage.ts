import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v48 (32-SS6, Milestone 1077): how much each guest has written to documents, per UTC day, for the per-day and total quotas. `bytes` is the stored update bytes and
 * `chars` the text characters they added (what `guest_prints` grows with). Written in the update's own transaction and tied to no item, so deleting content never gives quota back. Kept content. Never edit once shipped.
 */
export const saveSphereMigration0048: Migration = {
  version: 48,
  name: 'guest-doc-usage',
  minReaderVersion: 48,
  sql: `
CREATE TABLE guest_doc_usage (
  guest_id TEXT NOT NULL,
  day TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  chars INTEGER NOT NULL CHECK (chars >= 0),
  PRIMARY KEY (guest_id, day)
) STRICT;
`,
};
