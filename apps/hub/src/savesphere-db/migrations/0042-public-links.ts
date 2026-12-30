import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v42 (32-SS6, Milestone 1061, PD-277, PD-279, PD-281, PD-282): public links. New tables only. Timestamps are ISO-8601 UTC TEXT.
 *
 * `public_links`: a target (the same four typed columns as `shares`, so purging a target removes its links), the SHA-256 of the 256-bit token (never the token), an optional Argon2id password (all three
 * columns or none), an optional expiry (NULL is never), an optional view limit with the count of views taken, the two download options and the revocation time. KEPT in backups.
 * `public_link_days`: visits and wrong passwords per link per day, the access record that keeps visitors out of the audit log; bounded by age and row count. KEPT.
 * `public_visits`: the live visit cookies (hashes), with the place each took in the view count and a hash of the address group it came from. SCRUBBED from backups and cleared on restore.
 * Never edit once shipped.
 */
export const saveSphereMigration0042: Migration = {
  version: 42,
  name: 'public-links',
  minReaderVersion: 42,
  sql: `
CREATE TABLE public_links (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  target_kind TEXT NOT NULL CHECK (target_kind IN ('item', 'notebook', 'saved-search', 'view', 'task-list')),
  item_id TEXT REFERENCES items(id) ON DELETE CASCADE,
  collection_id TEXT REFERENCES collections(id) ON DELETE CASCADE,
  saved_search_id TEXT REFERENCES saved_searches(id) ON DELETE CASCADE,
  view_id TEXT REFERENCES views(id) ON DELETE CASCADE,
  password_params TEXT,
  password_salt BLOB,
  password_hash BLOB,
  expires_at TEXT,
  view_limit INTEGER CHECK (view_limit IS NULL OR view_limit >= 1),
  view_count INTEGER NOT NULL DEFAULT 0 CHECK (view_count >= 0),
  last_viewed_at TEXT,
  strip_metadata INTEGER NOT NULL DEFAULT 1 CHECK (strip_metadata IN (0, 1)),
  hide_downloads INTEGER NOT NULL DEFAULT 0 CHECK (hide_downloads IN (0, 1)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revoked_at TEXT,
  CHECK ((password_hash IS NULL) = (password_salt IS NULL) AND (password_hash IS NULL) = (password_params IS NULL)),
  CHECK (CASE target_kind
    WHEN 'item' THEN item_id IS NOT NULL AND collection_id IS NULL AND saved_search_id IS NULL AND view_id IS NULL
    WHEN 'notebook' THEN collection_id IS NOT NULL AND item_id IS NULL AND saved_search_id IS NULL AND view_id IS NULL
    WHEN 'saved-search' THEN saved_search_id IS NOT NULL AND item_id IS NULL AND collection_id IS NULL AND view_id IS NULL
    WHEN 'view' THEN view_id IS NOT NULL AND item_id IS NULL AND collection_id IS NULL AND saved_search_id IS NULL
    ELSE item_id IS NULL AND saved_search_id IS NULL AND (collection_id IS NULL) <> (view_id IS NULL)
  END)
) STRICT;
CREATE INDEX idx_public_links_item ON public_links(item_id) WHERE item_id IS NOT NULL;
CREATE INDEX idx_public_links_collection ON public_links(collection_id) WHERE collection_id IS NOT NULL;
CREATE INDEX idx_public_links_saved_search ON public_links(saved_search_id) WHERE saved_search_id IS NOT NULL;
CREATE INDEX idx_public_links_view ON public_links(view_id) WHERE view_id IS NOT NULL;
CREATE TABLE public_link_days (
  link_id TEXT NOT NULL REFERENCES public_links(id) ON DELETE CASCADE,
  day TEXT NOT NULL CHECK (length(day) = 10),
  visits INTEGER NOT NULL DEFAULT 0 CHECK (visits >= 0),
  password_failures INTEGER NOT NULL DEFAULT 0 CHECK (password_failures >= 0),
  PRIMARY KEY (link_id, day)
) STRICT;
CREATE INDEX idx_public_link_days_day ON public_link_days(day);
CREATE TABLE public_visits (
  visit_hash TEXT PRIMARY KEY CHECK (length(visit_hash) = 64),
  link_id TEXT NOT NULL REFERENCES public_links(id) ON DELETE CASCADE,
  view_no INTEGER NOT NULL CHECK (view_no >= 1),
  address_hash TEXT NOT NULL CHECK (length(address_hash) = 64),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_public_visits_link ON public_visits(link_id, address_hash);
CREATE INDEX idx_public_visits_expires ON public_visits(expires_at);
`,
};
