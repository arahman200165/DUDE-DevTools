import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v39 (32-SS6, Milestone 1054, PD-271 to PD-273, PD-280, PD-282): shares and presets. New tables only. All are owner content and KEPT in backups. Timestamps are ISO-8601 UTC TEXT.
 *
 * `shares`: a target, a capability set (a JSON array of the closed `SHARE_CAPABILITIES`; reading is implicit), an AI policy for guest writing and an optional expiry (NULL is never). Exactly one of the four
 * target columns is set, the one of `target_kind` (a `task-list` names a notebook or a saved view), so purging a target removes its shares and the vault, which has no `items` row, cannot be named.
 * A share is ended by `revoked_at` rather than deleted, so what it decided about guest writing can still be read.
 * `share_included_items`: the linked items the owner ticked in the share dialog (PD-273), explicit members beside the target.
 * `share_members`: the guests of a share. `guest_id` names a row of `dude-devtools.db`, so there is no foreign key (the databases are never attached).
 * `share_presets`: the owner's own presets; the built-in ones are constants in `@dude-devtools/savesphere` and use the reserved `builtin:` IDs. A share copies capabilities and keeps no link to a preset.
 * Never edit once shipped.
 */
export const saveSphereMigration0039: Migration = {
  version: 39,
  name: 'sharing',
  minReaderVersion: 39,
  sql: `
CREATE TABLE shares (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  target_kind TEXT NOT NULL CHECK (target_kind IN ('item', 'notebook', 'saved-search', 'view', 'task-list')),
  item_id TEXT REFERENCES items(id) ON DELETE CASCADE,
  collection_id TEXT REFERENCES collections(id) ON DELETE CASCADE,
  saved_search_id TEXT REFERENCES saved_searches(id) ON DELETE CASCADE,
  view_id TEXT REFERENCES views(id) ON DELETE CASCADE,
  capabilities TEXT NOT NULL CHECK (json_valid(capabilities) AND json_type(capabilities) = 'array' AND json_array_length(capabilities) <= 11),
  ai_policy TEXT NOT NULL DEFAULT 'read' CHECK (ai_policy IN ('full', 'read', 'excluded')),
  expires_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revoked_at TEXT,
  CHECK (CASE target_kind
    WHEN 'item' THEN item_id IS NOT NULL AND collection_id IS NULL AND saved_search_id IS NULL AND view_id IS NULL
    WHEN 'notebook' THEN collection_id IS NOT NULL AND item_id IS NULL AND saved_search_id IS NULL AND view_id IS NULL
    WHEN 'saved-search' THEN saved_search_id IS NOT NULL AND item_id IS NULL AND collection_id IS NULL AND view_id IS NULL
    WHEN 'view' THEN view_id IS NOT NULL AND item_id IS NULL AND collection_id IS NULL AND saved_search_id IS NULL
    ELSE item_id IS NULL AND saved_search_id IS NULL AND (collection_id IS NULL) <> (view_id IS NULL)
  END)
) STRICT;
CREATE INDEX idx_shares_item ON shares(item_id) WHERE item_id IS NOT NULL;
CREATE INDEX idx_shares_collection ON shares(collection_id) WHERE collection_id IS NOT NULL;
CREATE INDEX idx_shares_saved_search ON shares(saved_search_id) WHERE saved_search_id IS NOT NULL;
CREATE INDEX idx_shares_view ON shares(view_id) WHERE view_id IS NOT NULL;
CREATE TABLE share_included_items (
  share_id TEXT NOT NULL REFERENCES shares(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL,
  PRIMARY KEY (share_id, item_id)
) STRICT;
CREATE INDEX idx_share_included_items_item ON share_included_items(item_id);
CREATE TABLE share_members (
  share_id TEXT NOT NULL REFERENCES shares(id) ON DELETE CASCADE,
  guest_id TEXT NOT NULL CHECK (length(guest_id) BETWEEN 1 AND 64),
  added_at TEXT NOT NULL,
  PRIMARY KEY (share_id, guest_id)
) STRICT;
CREATE INDEX idx_share_members_guest ON share_members(guest_id);
CREATE TABLE share_presets (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64 AND id NOT LIKE 'builtin:%'),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80 AND length(trim(name)) >= 1),
  capabilities TEXT NOT NULL CHECK (json_valid(capabilities) AND json_type(capabilities) = 'array' AND json_array_length(capabilities) <= 11),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX idx_share_presets_name ON share_presets(name COLLATE NOCASE);
`,
};
