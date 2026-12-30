import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v49 (32-SS6, Milestone 1080): what a replica marks. `replica_marks` is the marks last written to the change feed (derived from shares, guest records and proposals by `replica-marks.ts`,
 * which rewrites it; never edited elsewhere), and `task_completions.guest_id` says which guest completed a task. Never edit once shipped.
 */
export const saveSphereMigration0049: Migration = {
  version: 49,
  name: 'replica-marks',
  minReaderVersion: 49,
  sql: `
CREATE TABLE replica_marks (
  target_kind TEXT NOT NULL CHECK (target_kind IN ('item', 'collection', 'view', 'saved-search', 'attachment', 'task-completion')),
  target_id TEXT NOT NULL CHECK (length(target_id) BETWEEN 1 AND 64),
  body TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (target_kind, target_id)
) STRICT;
ALTER TABLE task_completions ADD COLUMN guest_id TEXT;
`,
};
