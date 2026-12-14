import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v30 (32-SS5, Milestone 1013, PD-246): the freeze of a smart collection into a normal one is "a bulk, undoable, two-step action", so the Hub-only undo log `structure_revisions`
 * (migration 0028) gains a third closed kind, `smart-collection-freeze`. A CHECK cannot be widened in place, so the table is rebuilt the documented way (create `structure_revisions_new` with the wider CHECK, copy
 * every row, drop, rename, recreate the index); nothing is deleted and no row changes meaning. The log stays Hub-only (never replicated), kept in a backup, and holds owner content. Never edit once shipped.
 */
export const saveSphereMigration0030: Migration = {
  version: 30,
  name: 'smart-collection-freeze',
  minReaderVersion: 30,
  sql: `
CREATE TABLE structure_revisions_new (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  kind TEXT NOT NULL CHECK (kind IN ('property-kind-change', 'type-move', 'smart-collection-freeze')),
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
