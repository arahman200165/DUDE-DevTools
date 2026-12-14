import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v32 (32-SS5, Milestone 1016, PD-248): the `reminders` table and the task-skip undo kind.
 *
 * A reminder is a row per (item, kind, instant): `due` and `before` rows are DERIVED from a task's `due` and the owner's default offsets (id `rem:<itemId>:<kind>:<offsetMinutes>`, so two offline replicas derive the
 * same row and merge instead of duplicating), `custom` rows are the owner's "remind me about this note on Friday". `at` is ALWAYS an absolute UTC instant; `state` and `snoozed_until` change by last-writer-wins on
 * `updated_at` (the change feed kind `reminder`, `revision` bumped on every write). `item_id` references `items(id)`: a purge removes the reminders, and a vault id, which has no `items` row, can never have one
 * (PD-264). The reminder text is the item's own title, read on the device; nothing here carries content.
 *
 * Skipping an occurrence of a recurring task writes ONE `structure_revisions` row of the new closed kind `task-skip` (an undo restores the previous `due`); a CHECK cannot be widened in place, so the table is
 * rebuilt the way migrations 0030 and 0031 did (create `structure_revisions_new`, copy every row, drop, rename, recreate the index). Nothing is deleted and no row changes meaning. Never edit once shipped.
 */
export const saveSphereMigration0032: Migration = {
  version: 32,
  name: 'reminders',
  minReaderVersion: 32,
  sql: `
CREATE TABLE reminders (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('due', 'before', 'custom')),
  at TEXT NOT NULL CHECK (length(at) BETWEEN 10 AND 40),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'fired', 'snoozed', 'dismissed')),
  snoozed_until TEXT CHECK (snoozed_until IS NULL OR length(snoozed_until) BETWEEN 10 AND 40),
  updated_at TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_reminders_item ON reminders(item_id);
CREATE INDEX idx_reminders_state_at ON reminders(state, at);
CREATE TABLE structure_revisions_new (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  kind TEXT NOT NULL CHECK (kind IN ('property-kind-change', 'type-move', 'smart-collection-freeze', 'task-complete', 'task-skip')),
  entity_id TEXT NOT NULL CHECK (length(entity_id) BETWEEN 1 AND 64),
  affected INTEGER NOT NULL DEFAULT 0 CHECK (affected >= 0),
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  created_at TEXT NOT NULL,
  undone_at TEXT
) STRICT;
INSERT INTO structure_revisions_new(id, kind, entity_id, affected, payload, created_at, undone_at)
  SELECT id, kind, entity_id, affected, payload, created_at, undone_at FROM structure_revisions;
DROP TABLE structure_revisions;
ALTER TABLE structure_revisions_new RENAME TO structure_revisions;
CREATE INDEX idx_structure_revisions_entity ON structure_revisions(kind, entity_id, created_at DESC);
`,
};
