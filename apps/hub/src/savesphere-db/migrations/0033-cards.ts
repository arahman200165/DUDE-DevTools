import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * SaveSphere content store schema v33 (32-SS5, Milestone 1018, PD-250): flashcards. Three changes, none of which rewrites an existing row.
 *
 * `collections.is_deck`: a deck is an ordinary collection that carries the flag (PD-250: "a deck is an ordinary collection of kind `collection` with a deck flag"). It is added with the safe `ALTER TABLE ... ADD COLUMN` (a
 * constant default, so no rebuild and no row changes); the flag is set when "Make flashcards from this note" confirms into a collection. The collection's change feed row is the one that announces it.
 *
 * `card_state`: the DERIVED scheduling state of one card, a card being the pair (flashcard item, ordinal): a basic card is ordinal 0, a reversed one 0 and 1, a cloze one the cloze number minus 1 (at most 98). The columns
 * are the `CardState` of `@dude-devtools/savesphere-srs` plus `card_key` (the deterministic key of a card made from a note: a unique index makes "Make flashcards" idempotent) and the card `kind`. It is recomputed from the
 * review log by a deterministic replay, never merged on its own, and syncs as a cache (change feed kind `card-state`, `revision` bumped on every recompute). It references `items(id)` ON DELETE CASCADE: a purge removes it.
 *
 * `card_reviews`: the APPEND-ONLY review log and the source of truth (change feed kind `card-review`, `revision` always 1, a row never changes: a trigger refuses an UPDATE). A `review` row carries the rating 1 to 4, the time,
 * the duration and the state before; an `undo` row is a compensating entry that names the review it cancels in `target_id` (never a delete: a delete would be lost when another replica still holds the entry). The id is the
 * writer's UUIDv7 and is limited to letters, digits, hyphen and underscore (a replica entity reference id has no colon). Two offline replicas converge by the union of their logs and a deterministic replay.
 *
 * The Hub-only undo log `structure_revisions` (migration 0028) gains the closed kind `cards-reset` (an undoable "Reset scheduling"); a CHECK cannot be widened in place, so the table is rebuilt the way migrations 0030 to 0032
 * did (create `structure_revisions_new`, copy every row, drop, rename, recreate the index). Nothing is deleted and no row changes meaning. Never edit once shipped.
 */
export const saveSphereMigration0033: Migration = {
  version: 33,
  name: 'cards',
  minReaderVersion: 33,
  sql: `
ALTER TABLE collections ADD COLUMN is_deck INTEGER NOT NULL DEFAULT 0 CHECK (is_deck IN (0, 1));
CREATE TABLE card_state (
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL CHECK (ordinal BETWEEN 0 AND 98),
  card_key TEXT CHECK (card_key IS NULL OR length(card_key) BETWEEN 1 AND 64),
  kind TEXT NOT NULL CHECK (kind IN ('basic', 'reversed', 'cloze')),
  due TEXT NOT NULL CHECK (length(due) BETWEEN 10 AND 40),
  stability REAL NOT NULL DEFAULT 0 CHECK (stability >= 0),
  difficulty REAL NOT NULL DEFAULT 0 CHECK (difficulty >= 0),
  elapsed_days INTEGER NOT NULL DEFAULT 0 CHECK (elapsed_days >= 0),
  scheduled_days INTEGER NOT NULL DEFAULT 0 CHECK (scheduled_days >= 0),
  learning_step INTEGER NOT NULL DEFAULT 0 CHECK (learning_step >= 0),
  reps INTEGER NOT NULL DEFAULT 0 CHECK (reps >= 0),
  lapses INTEGER NOT NULL DEFAULT 0 CHECK (lapses >= 0),
  state TEXT NOT NULL DEFAULT 'new' CHECK (state IN ('new', 'learning', 'review', 'relearning')),
  last_review TEXT CHECK (last_review IS NULL OR length(last_review) BETWEEN 10 AND 40),
  updated_at TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (item_id, ordinal)
) STRICT, WITHOUT ROWID;
CREATE UNIQUE INDEX idx_card_state_key ON card_state(card_key) WHERE card_key IS NOT NULL;
CREATE INDEX idx_card_state_due ON card_state(state, due);
CREATE TABLE card_reviews (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64 AND id NOT GLOB '*[^A-Za-z0-9_-]*'),
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL CHECK (ordinal BETWEEN 0 AND 98),
  kind TEXT NOT NULL DEFAULT 'review' CHECK (kind IN ('review', 'undo')),
  rating INTEGER CHECK (rating IS NULL OR rating BETWEEN 1 AND 4),
  reviewed_at TEXT NOT NULL CHECK (length(reviewed_at) BETWEEN 10 AND 40),
  duration_ms INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms BETWEEN 0 AND 86400000),
  state_before TEXT CHECK (state_before IS NULL OR json_valid(state_before)),
  target_id TEXT CHECK (target_id IS NULL OR (length(target_id) BETWEEN 1 AND 64 AND target_id NOT GLOB '*[^A-Za-z0-9_-]*')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  CHECK ((kind = 'review' AND rating IS NOT NULL AND target_id IS NULL) OR (kind = 'undo' AND rating IS NULL AND target_id IS NOT NULL AND state_before IS NULL))
) STRICT;
CREATE INDEX idx_card_reviews_card ON card_reviews(item_id, ordinal, reviewed_at);
CREATE INDEX idx_card_reviews_time ON card_reviews(reviewed_at);
CREATE INDEX idx_card_reviews_target ON card_reviews(target_id) WHERE target_id IS NOT NULL;
CREATE TRIGGER card_reviews_append_only BEFORE UPDATE ON card_reviews BEGIN SELECT RAISE(ABORT, 'card_reviews is append-only'); END;
CREATE TABLE structure_revisions_new (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  kind TEXT NOT NULL CHECK (kind IN ('property-kind-change', 'type-move', 'smart-collection-freeze', 'task-complete', 'task-skip', 'cards-reset')),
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
