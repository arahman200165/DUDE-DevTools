import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v37 (32-SS5, Milestone 1037, PD-258, PD-254): stored summaries. Nothing here rewrites an existing row's meaning.
 *
 * `summaries`: at most ONE row per target (the latest summary of an item, a notebook or a collection; a new one replaces it in the same transaction). PD-258 calls a summary a `summary` derived artifact, but a
 * `derived_artifacts` row belongs to ONE item and a notebook or collection has no item, so (as for the Copilot threads, migration 0036) a summary has its own small table beside the artifact kinds. Its text is NEVER a
 * `doc_blocks` row: it is not searchable as the owner's words, not in an export and not in the change feed. The row holds the model's text, its points with the verified citations as item and block IDS (never a passage),
 * the provenance (processor, version, provider, model, time), the hash of what it covered (`source_hash`, recomputed on read for the `stale` marker) and the counts.
 *
 * A summary of an item is removed with the item (`ON DELETE CASCADE`: a vault item has no `items` row, so a summary of an item that became a vault item is gone too); one of a notebook or collection with the collection.
 * Hub-only and never synced; it is classified SCRUBBED (`SAVESPHERE_SCRUBBED_TABLES`), so a backup, a `VACUUM INTO` copy and a restore carry none. Never edit once shipped.
 */
export const saveSphereMigration0037: Migration = {
  version: 37,
  name: 'summaries',
  minReaderVersion: 37,
  sql: `
CREATE TABLE summaries (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  target_kind TEXT NOT NULL CHECK (target_kind IN ('item', 'notebook', 'collection')),
  item_id TEXT REFERENCES items(id) ON DELETE CASCADE,
  collection_id TEXT REFERENCES collections(id) ON DELETE CASCADE,
  summary TEXT NOT NULL CHECK (length(summary) BETWEEN 1 AND 3000),
  points TEXT NOT NULL CHECK (json_valid(points) AND length(points) <= 262144),
  source TEXT NOT NULL CHECK (source IN ('notes', 'general-knowledge')),
  has_unsupported INTEGER NOT NULL CHECK (has_unsupported IN (0, 1)),
  processor TEXT NOT NULL CHECK (length(processor) BETWEEN 1 AND 64),
  processor_version TEXT NOT NULL CHECK (length(processor_version) BETWEEN 1 AND 32),
  provider_id TEXT NOT NULL CHECK (length(provider_id) <= 64),
  model TEXT NOT NULL CHECK (length(model) <= 128),
  source_hash TEXT NOT NULL CHECK (length(source_hash) = 64 AND source_hash NOT GLOB '*[^0-9a-f]*'),
  covered_items INTEGER NOT NULL CHECK (covered_items >= 0),
  covered_passages INTEGER NOT NULL CHECK (covered_passages >= 0),
  candidate_items INTEGER NOT NULL CHECK (candidate_items >= 0),
  dropped_passages INTEGER NOT NULL CHECK (dropped_passages >= 0),
  created_at TEXT NOT NULL,
  CHECK (
    (target_kind = 'item' AND item_id IS NOT NULL AND collection_id IS NULL)
    OR (target_kind IN ('notebook', 'collection') AND collection_id IS NOT NULL AND item_id IS NULL)
  )
) STRICT;
CREATE UNIQUE INDEX idx_summaries_item ON summaries(item_id) WHERE item_id IS NOT NULL;
CREATE UNIQUE INDEX idx_summaries_collection ON summaries(collection_id) WHERE collection_id IS NOT NULL;
`,
};
