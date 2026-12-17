import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v35 (32-SS5, Milestone 1032, PD-257): confidence-gated organization. Nothing here rewrites an existing row's meaning.
 *
 * `items.pins`: the owner's pinned fields as a JSON object of `true` flags (`title`, `type`, `tags`, `destination`; `{}` by default). The owner's manual setting or rejection of a suggestion pins a field so the AI never overwrites
 * it. It is item metadata and SYNCS: it rides on the item entity of the change feed as an optional attribute (omitted when empty) and merges as a set union (`pinsMerge`). `items.owner_edited`: 1 once the OWNER (not an import, not
 * the AI) changed the item's metadata through a client or typed into its document; an automatic apply never touches an edited item. Both are safe `ADD COLUMN` with a constant default.
 *
 * `item_revisions.actor`: `ai` on the metadata revisions an applied AI proposal made, so the history shows them attributed to AI (the history list reads it; NULL is the owner or a device, the default).
 *
 * `ai_proposals`: one row per stored `proposal` derived artifact (migration 0034's `derived_artifacts`, the row cascades with it when a newer proposal supersedes it): the decision state (`open`, `applied`, `rejected`), the
 * number of suggested fields (for the inbox badge: no text), the content hash the proposal was made from (a proposal for changed content is stale), and for an applied one the undo revision. It holds NO suggestion
 * content: the proposal body lives in the artifact file. Hub-only, never in the change feed, a replica or an export; backed up with `derived_artifacts` (kept, because the artifact it names is kept).
 *
 * `ai_organize_prior`: the owner's accept and reject history as counters per tag name and per destination (PD-257: "a counter per tag and destination"), plus the owner's "never suggest this". Hub-local and NEVER an input to
 * a provider. Kept in a backup with the other owner settings.
 *
 * The Hub-only undo log `structure_revisions` (migration 0028) gains the closed kind `ai-organize` (an undoable applied proposal); a CHECK cannot be widened in place, so the table is rebuilt the way migration 0033 did.
 * Never edit once shipped.
 */
export const saveSphereMigration0035: Migration = {
  version: 35,
  name: 'organize',
  minReaderVersion: 35,
  sql: `
ALTER TABLE items ADD COLUMN pins TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(pins) AND length(pins) <= 200);
ALTER TABLE items ADD COLUMN owner_edited INTEGER NOT NULL DEFAULT 0 CHECK (owner_edited IN (0, 1));
ALTER TABLE item_revisions ADD COLUMN actor TEXT CHECK (actor IS NULL OR actor IN ('ai'));
CREATE TABLE ai_proposals (
  artifact_id TEXT PRIMARY KEY REFERENCES derived_artifacts(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'applied', 'rejected')),
  suggestion_count INTEGER NOT NULL DEFAULT 0 CHECK (suggestion_count BETWEEN 0 AND 100),
  content_hash TEXT NOT NULL CHECK (length(content_hash) BETWEEN 1 AND 64),
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decided_fields TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(decided_fields)),
  mode TEXT CHECK (mode IS NULL OR mode IN ('suggest', 'auto')),
  revision_id TEXT CHECK (revision_id IS NULL OR length(revision_id) BETWEEN 1 AND 64)
) STRICT;
CREATE INDEX idx_ai_proposals_item ON ai_proposals(item_id, status, created_at DESC);
CREATE INDEX idx_ai_proposals_status ON ai_proposals(status, created_at DESC);
CREATE TABLE ai_organize_prior (
  kind TEXT NOT NULL CHECK (kind IN ('tag', 'destination')),
  key TEXT NOT NULL CHECK (length(key) BETWEEN 1 AND 128),
  accepted INTEGER NOT NULL DEFAULT 0 CHECK (accepted >= 0),
  rejected INTEGER NOT NULL DEFAULT 0 CHECK (rejected >= 0),
  never INTEGER NOT NULL DEFAULT 0 CHECK (never IN (0, 1)),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (kind, key)
) STRICT, WITHOUT ROWID;
CREATE TABLE structure_revisions_new (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  kind TEXT NOT NULL CHECK (kind IN ('property-kind-change', 'type-move', 'smart-collection-freeze', 'task-complete', 'task-skip', 'cards-reset', 'ai-organize')),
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
