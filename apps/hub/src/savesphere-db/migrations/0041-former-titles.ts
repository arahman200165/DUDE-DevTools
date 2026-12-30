import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v41 (32-SS6, Milestone 1058, PD-273): the titles items USED to have. A wikilink typed as `[[Title]]` stores that title; after the target is renamed no current title matches it,
 * so without this a guest would be handed the old title of an item they may not see. `link-pinning.ts` reads it when it prepares content for a guest, and nothing else does: never put it in a guest answer.
 *
 * One row per item and former title (case-insensitive, as link resolution is). `renamed_at` is when the item last gave the title up, so the most recent rename wins. The rows go with their item. Renames made
 * before this migration are recovered from the metadata revisions (`item_revisions`), as far as thinning kept them.
 *
 * A later migration that rebuilds `items` must recreate the trigger named here. Never edit once shipped.
 */
export const saveSphereMigration0041: Migration = {
  version: 41,
  name: 'former-titles',
  minReaderVersion: 41,
  sql: `
CREATE TABLE item_former_titles (
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  title TEXT NOT NULL COLLATE NOCASE,
  renamed_at TEXT NOT NULL,
  PRIMARY KEY (item_id, title)
) STRICT;
CREATE INDEX idx_item_former_titles_title ON item_former_titles(title, renamed_at DESC);
INSERT INTO item_former_titles(item_id, title, renamed_at)
  SELECT r.item_id, r.title,
      MAX(COALESCE((SELECT MIN(n.created_at) FROM item_revisions n WHERE n.item_id = r.item_id AND n.revision > r.revision AND n.title <> r.title), r.created_at))
    FROM item_revisions r JOIN items i ON i.id = r.item_id
    WHERE r.title <> i.title AND trim(r.title) <> ''
    GROUP BY r.item_id, r.title COLLATE NOCASE;
CREATE TRIGGER item_former_titles_renamed AFTER UPDATE OF title ON items WHEN old.title <> new.title AND trim(old.title) <> '' BEGIN
  INSERT INTO item_former_titles(item_id, title, renamed_at) VALUES (old.id, old.title, new.updated_at)
    ON CONFLICT(item_id, title) DO UPDATE SET renamed_at = excluded.renamed_at;
END;
`,
};
