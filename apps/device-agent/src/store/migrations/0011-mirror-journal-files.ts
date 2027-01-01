import type { Migration } from './index.js';

/**
 * The Markdown mirror journal learns every file it wrote for an item (32-SS6, Milestone 1116): a nullable `files` column (JSON `[{path, hash}]`: attachment copies, ink SVGs, canvas sidecars, conflict
 * copies), so the copies of an item that was moved to the vault or purged can all be removed, and the closed reason `removed-kept` (a file that could not be removed and is reported). SQLite cannot change a
 * CHECK in place, so the table is rebuilt as in 0010; rows are copied unchanged. `local-only`, like the table it replaces. minReaderVersion stays 1. Never edit once shipped.
 */
export const migration0011: Migration = {
  version: 11,
  name: 'mirror-journal-files',
  minReaderVersion: 1,
  sql: `
ALTER TABLE mirror_journal RENAME TO mirror_journal_v2;
DROP INDEX mirror_journal_path;
CREATE TABLE mirror_journal (
  device_id TEXT NOT NULL CHECK (length(device_id) BETWEEN 1 AND 64),
  grant_id TEXT NOT NULL CHECK (length(grant_id) BETWEEN 1 AND 128),
  item_id TEXT NOT NULL CHECK (length(item_id) BETWEEN 1 AND 64),
  path TEXT NOT NULL CHECK (length(path) BETWEEN 1 AND 4096),
  text_hash TEXT NOT NULL CHECK (length(text_hash) = 64),
  front_matter TEXT CHECK (front_matter IS NULL OR length(front_matter) <= 65536),
  written_at INTEGER NOT NULL CHECK (written_at >= 0),
  state TEXT NOT NULL CHECK (state IN ('written', 'needs-attention', 'recycled', 'released', 'gone')),
  reason TEXT CHECK (reason IS NULL OR reason IN ('edited-outside', 'path-occupied', 'file-missing', 'attachment-unavailable', 'attachment-failed', 'recycle-unavailable', 'move-blocked', 'conflict', 'too-large', 'front-matter-refused', 'removed-kept')),
  conflict_path TEXT CHECK (conflict_path IS NULL OR length(conflict_path) BETWEEN 1 AND 4096),
  conflict_hash TEXT CHECK (conflict_hash IS NULL OR length(conflict_hash) = 64),
  base_body TEXT CHECK (base_body IS NULL OR length(base_body) <= 2097152),
  files TEXT CHECK (files IS NULL OR json_valid(files)),
  PRIMARY KEY (device_id, grant_id, item_id)
) STRICT, WITHOUT ROWID;
INSERT INTO mirror_journal(device_id, grant_id, item_id, path, text_hash, front_matter, written_at, state, reason, conflict_path, conflict_hash, base_body, files)
  SELECT device_id, grant_id, item_id, path, text_hash, front_matter, written_at, state, reason, conflict_path, conflict_hash, base_body, NULL FROM mirror_journal_v2;
DROP TABLE mirror_journal_v2;
CREATE INDEX mirror_journal_path ON mirror_journal(device_id, grant_id, path COLLATE NOCASE);
`,
};
