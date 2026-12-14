import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v31 (32-SS5, Milestone 1015, PD-247): the append-only task completion log. A recurring task is ONE item (PD-247), so each completion appends one `task_completions` row (the
 * task, when it was completed, the due value it satisfied and the status it had before) and the log syncs as a UNION through the change feed (kind `task-completion`, `revision` always 1: a row never changes; an
 * undo of the completion is a `delete` with a tombstone). The Hub keeps the newest 1,000 rows per task. `task_id` references `items(id)`: a purge of the task removes its log.
 *
 * The undoable completion writes ONE `structure_revisions` row (migration 0028, the Hub-only undo log) of the new closed kind `task-complete`; a CHECK cannot be widened in place, so the table is rebuilt the way
 * migration 0030 did (create `structure_revisions_new` with the wider CHECK, copy every row, drop, rename, recreate the index); nothing is deleted and no row changes meaning. Never edit once shipped.
 */
export const saveSphereMigration0031: Migration = {
  version: 31,
  name: 'task-completions',
  minReaderVersion: 31,
  sql: `
CREATE TABLE task_completions (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  task_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  completed_at TEXT NOT NULL CHECK (length(completed_at) BETWEEN 10 AND 40),
  satisfied_due TEXT CHECK (satisfied_due IS NULL OR length(satisfied_due) BETWEEN 10 AND 40),
  prior_status TEXT CHECK (prior_status IS NULL OR prior_status IN ('todo', 'doing', 'done', 'cancelled')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_task_completions_task ON task_completions(task_id, completed_at);
CREATE TABLE structure_revisions_new (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  kind TEXT NOT NULL CHECK (kind IN ('property-kind-change', 'type-move', 'smart-collection-freeze', 'task-complete')),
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
