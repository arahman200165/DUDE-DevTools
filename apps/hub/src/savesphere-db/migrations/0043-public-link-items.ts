import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v43 (32-SS6, Milestone 1062, PD-273, PD-277): the linked items the owner ticked for a public link, like `share_included_items` for a share. New table only; rows go with their
 * link or their item. KEPT in backups. Never edit once shipped.
 */
export const saveSphereMigration0043: Migration = {
  version: 43,
  name: 'public-link-items',
  minReaderVersion: 43,
  sql: `
CREATE TABLE public_link_included_items (
  link_id TEXT NOT NULL REFERENCES public_links(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL,
  PRIMARY KEY (link_id, item_id)
) STRICT;
CREATE INDEX idx_public_link_included_items_item ON public_link_included_items(item_id);
`,
};
