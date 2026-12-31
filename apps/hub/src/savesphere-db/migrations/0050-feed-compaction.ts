import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v50 (32-SS6, Milestone 1089, PD-286).
 *
 * `feed_compaction.floor` is the highest `change_feed.seq` of a `delete` row compaction removed: a replica whose cursor is below it may have missed a deletion. `replicas.feed_floor` is the floor that held when the device's last
 * feed page was served, so a replica reading from the start again is not refused halfway. `items.field_times` holds when `title`, `pinned` and `archived` were last set, as JSON; the triggers stamp a change with the row's
 * `updated_at`, and a device's own edit time replaces the stamp (`items-service`). Never edit once shipped.
 */
export const saveSphereMigration0050: Migration = {
  version: 50,
  name: 'feed-compaction',
  minReaderVersion: 50,
  sql: `
CREATE TABLE feed_compaction (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  floor INTEGER NOT NULL CHECK (floor >= 0)
) STRICT;
INSERT INTO feed_compaction(id, floor) VALUES(1, 0);
ALTER TABLE replicas ADD COLUMN feed_floor INTEGER NOT NULL DEFAULT 0;
ALTER TABLE items ADD COLUMN field_times TEXT;
CREATE TRIGGER items_field_time_title AFTER UPDATE OF title ON items WHEN NEW.title IS NOT OLD.title BEGIN
  UPDATE items SET field_times = json_set(COALESCE(field_times, '{}'), '$.title', NEW.updated_at) WHERE id = NEW.id;
END;
CREATE TRIGGER items_field_time_pinned AFTER UPDATE OF pinned ON items WHEN NEW.pinned IS NOT OLD.pinned BEGIN
  UPDATE items SET field_times = json_set(COALESCE(field_times, '{}'), '$.pinned', NEW.updated_at) WHERE id = NEW.id;
END;
CREATE TRIGGER items_field_time_archived AFTER UPDATE OF archived ON items WHEN NEW.archived IS NOT OLD.archived BEGIN
  UPDATE items SET field_times = json_set(COALESCE(field_times, '{}'), '$.archived', NEW.updated_at) WHERE id = NEW.id;
END;
`,
};
