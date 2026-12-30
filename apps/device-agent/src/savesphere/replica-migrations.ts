import type { Migration } from '@dude-devtools/sqlite-store';

/**
 * `savesphere-replica.db` (32-SS2, Milestone 877, PD-169): the Agent-owned desktop replica, its own file and its own numbered migration sequence,
 * separate from `dude-devtools-device.db` so the device store's `VACUUM INTO` copy before an upgrade never multiplies a large replica. The Agent never
 * decodes a Yjs update: `doc_updates` and `doc_pending` hold opaque bytes. Shipped migrations are never edited (checksums are verified); a schema
 * change is a new numbered entry here.
 *
 * Migration 1 replaces the scratch schema of Milestone 863 (nothing shipped it). What it holds:
 * - `replica_state`: one row (enabled, confirmed, budget, the Hub feed cursor, the last sync result and its failure count).
 * - `items`, `collections`, `item_collections`, `tags`, `item_tags`, `links`, `attachments`: the metadata mirror. `items.type` is a CHECK over `note`
 *   and `file` only, so a vault type (PD-176) cannot be stored even by a bug. `items.sync_state` is `synced`, `pending` (a local edit or create the Hub
 *   has not confirmed) or `failed` (the Hub refused it); `items.base_json` is the Hub-confirmed metadata an optimistic edit was based on.
 * - `passages` + `passages_fts` (external content, `unicode61 remove_diacritics 2`, `prefix = '2 3'`) and `items_fts` over titles, kept by triggers.
 * - `docs`, `doc_updates` (Hub-numbered, opaque, WITHOUT ROWID) and `doc_pending` (local updates the Hub has not numbered yet: the document half of the outbox).
 * - `outbox_ops`: metadata operations as `SaveSphereMetadataOpEnvelope` JSON with their lifecycle (`pending`, `inflight`, `acked`, `conflict`, `rejected`).
 * - `blobs`: the attachment blob cache (size, state, last access for the LRU planner); the bytes live in files next to the database.
 *
 * Migration 2 (32-SS3, Milestone 898, PD-182, PD-183): rebuilds `items` with `bookmark` in the type CHECK and the inbox columns (`inbox_at`, `inbox_reason`, `snoozed_until`,
 * the same names and rules as the Hub's), backfills the Hub's own `needs-review` inbox entries, and adds bookmarks. The capture queue and the watch journal are NOT here:
 * they belong to the device state store (`dude-devtools-device.db`, migration 0007), because queued captures must survive the replica being switched off or wiped.
 *
 * Migration 3 (32-SS4, Milestone 967, PD-218): document kinds and `doc_id`, and the `canvas` item type, the mirror of the Hub's `savesphere.db` 0026. Rebuilds `items` with `canvas` in the type CHECK and
 * rebuilds `docs`, `doc_updates` and `doc_pending` keyed by `doc_id` with a closed `kind` (`note-body`, `canvas`, `pdf-annotations`). Every existing row becomes a `note-body` whose `doc_id` is
 * `'note-body:' || item_id` (`noteBodyDocId` in `@dude-devtools/savesphere` is the one TypeScript statement of the rule; the migration spec pins them together). `item_id` stays on all three
 * tables (the owning item, for item purge and the save-state tally); on `docs` it is NULL only for a `pdf-annotations` document whose attachment this replica has not received yet.
 *
 * Migration 4 (32-SS4, Milestone 988, PD-232): derived passages. `passages` gains `origin` (`doc`: derived on this device from a note body, replaced by every local derive; `feed`: fed by the Hub, kinds `ocr` and
 * `annotation` only, replaced wholesale per item by the `passages` feed kind), `page` (1-based, 0 for a single image or a note passage) and `attachment_id` (the PDF or image the text was found in, or NULL). The FTS table and its
 * triggers are untouched: the new columns are not indexed, so a feed passage is found by the same `passages_fts` as note text. Existing rows are `doc` rows.
 *
 * Migration 5 (32-SS5, Milestone 1006, PD-243 to PD-246): structure, the mirror of the Hub's `savesphere.db` 0028. Rebuilds `items` to admit `task`, `journal`, `flashcard`, `person` and `event` and a nullable `type_id`, and creates
 * `item_types` (seeded with the nine `builtin:*` rows), `property_defs`, `item_properties`, `views` and `saved_searches`. No foreign keys and no UNIQUE name indexes (see the comment in the SQL); `updated_by_device` is not carried.
 *
 * Migration 6 (32-SS5, Milestone 1021): the task completion, reminder, card and pending-property tables. Migration 7 (32-SS6, Milestone 1080): comment threads, comments and marks; `items.pins`/`resurface`; optimistic state for
 * collections and links; the linked-title index (`link_text`); and a feed cursor reset so the replica reads the feed again (the Hub refuses the older feed version).
 */

/** The linked-title rows of the blocks `blocks` selects (`from_item_id`, `from_block_id`): one per block with at least one titled wikilink target. Used by version 7 only (a shipped migration: never edit). */
function linkTextSelect(blocks: string): string {
  const targets = "SELECT l.to_item_id FROM links l WHERE l.from_item_id = b.from_item_id AND l.from_block_id = b.from_block_id AND l.source = 'wikilink' AND l.to_item_id IS NOT NULL";
  return `SELECT b.from_item_id, b.from_block_id,
    COALESCE((SELECT group_concat(p.text, ' ') FROM passages p WHERE p.item_id = b.from_item_id AND p.block_id = b.from_block_id AND p.origin = 'doc'), ''),
    (SELECT group_concat(t.title, ' ') FROM items t WHERE t.title <> '' AND t.item_id IN (${targets}))
  FROM (${blocks}) AS b WHERE EXISTS (SELECT 1 FROM items t WHERE t.title <> '' AND t.item_id IN (${targets}))`;
}

function rebuildBlock(itemId: string, blockId: string): string {
  return `DELETE FROM link_text WHERE item_id = ${itemId} AND block_id = ${blockId};
  INSERT INTO link_text(item_id, block_id, text, titles) ${linkTextSelect(`SELECT ${itemId} AS from_item_id, ${blockId} AS from_block_id`)};`;
}

function rebuildBlocksLinkingTo(targetId: string): string {
  const blocks = `SELECT DISTINCT from_item_id, from_block_id FROM links WHERE to_item_id = ${targetId} AND source = 'wikilink' AND from_block_id IS NOT NULL`;
  return `DELETE FROM link_text WHERE (item_id, block_id) IN (${blocks});
  INSERT INTO link_text(item_id, block_id, text, titles) ${linkTextSelect(blocks)};`;
}

export const REPLICA_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'replica-core',
    minReaderVersion: 1,
    sql: `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL) STRICT;

CREATE TABLE replica_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0,
  confirmed INTEGER NOT NULL DEFAULT 0,
  confirmed_at TEXT,
  budget_bytes INTEGER NOT NULL,
  feed_seq INTEGER NOT NULL DEFAULT 0,
  head_seq INTEGER NOT NULL DEFAULT 0,
  last_synced_at TEXT,
  last_error TEXT,
  failure_count INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT INTO replica_state(id, budget_bytes) VALUES (1, 10737418240);

CREATE TABLE items (
  rid INTEGER PRIMARY KEY,
  item_id TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK (type IN ('note', 'file')),
  title TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  needs_review INTEGER NOT NULL DEFAULT 0,
  trashed_at TEXT,
  purge_eligible INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_edit INTEGER NOT NULL DEFAULT 0,
  conflict_of TEXT,
  created_by_device TEXT,
  sync_state TEXT NOT NULL DEFAULT 'synced' CHECK (sync_state IN ('synced', 'pending', 'failed')),
  base_json TEXT
) STRICT;
CREATE INDEX items_updated ON items (updated_at);
CREATE INDEX items_trashed ON items (trashed_at);
CREATE INDEX items_review ON items (needs_review) WHERE needs_review = 1;

CREATE TABLE collections (
  collection_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  parent_id TEXT,
  sort INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  trashed_at TEXT
) STRICT;
CREATE TABLE item_collections (
  item_id TEXT NOT NULL, collection_id TEXT NOT NULL,
  PRIMARY KEY (item_id, collection_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX item_collections_collection ON item_collections (collection_id);

CREATE TABLE tags (tag_id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL) STRICT;
CREATE TABLE item_tags (
  item_id TEXT NOT NULL, name TEXT NOT NULL,
  PRIMARY KEY (item_id, name)
) STRICT, WITHOUT ROWID;
CREATE INDEX item_tags_name ON item_tags (name);

CREATE TABLE links (
  link_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  source TEXT NOT NULL,
  from_item_id TEXT NOT NULL,
  from_block_id TEXT,
  to_item_id TEXT,
  to_block_id TEXT,
  target_text TEXT,
  label TEXT,
  created_at TEXT NOT NULL,
  local_derived INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX links_from ON links (from_item_id);
CREATE INDEX links_to ON links (to_item_id);

CREATE TABLE attachments (
  attachment_id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  name TEXT NOT NULL,
  media_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  role TEXT NOT NULL,
  trashed_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX attachments_item ON attachments (item_id);
CREATE INDEX attachments_sha ON attachments (sha256);

CREATE TABLE blobs (
  sha256 TEXT PRIMARY KEY,
  size INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'absent' CHECK (state IN ('absent', 'partial', 'present')),
  last_access_at INTEGER NOT NULL DEFAULT 0,
  fetched_at TEXT,
  last_error TEXT
) STRICT;

CREATE TABLE docs (
  item_id TEXT PRIMARY KEY,
  base_seq INTEGER NOT NULL DEFAULT 0,
  snapshot BLOB,
  last_seq INTEGER NOT NULL DEFAULT 0,
  remote_seq INTEGER NOT NULL DEFAULT 0,
  derived_stale INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE doc_updates (
  item_id TEXT NOT NULL, seq INTEGER NOT NULL, bytes BLOB NOT NULL,
  PRIMARY KEY (item_id, seq)
) STRICT, WITHOUT ROWID;
CREATE TABLE doc_pending (
  item_id TEXT NOT NULL,
  local_id INTEGER NOT NULL,
  op_id TEXT NOT NULL UNIQUE,
  bytes BLOB NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'inflight', 'failed')),
  reason TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (item_id, local_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE outbox_ops (
  op_id TEXT PRIMARY KEY,
  ord INTEGER NOT NULL UNIQUE,
  op_type TEXT NOT NULL,
  item_id TEXT,
  envelope TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'inflight', 'acked', 'conflict', 'rejected')),
  status TEXT,
  conflict_copy_id TEXT,
  deleted_edit INTEGER NOT NULL DEFAULT 0,
  applied_seq INTEGER,
  reason TEXT,
  message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX outbox_ops_state ON outbox_ops (state, ord);
CREATE INDEX outbox_ops_item ON outbox_ops (item_id);

CREATE TABLE passages (
  id INTEGER PRIMARY KEY, item_id TEXT NOT NULL, block_id TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL
) STRICT;
CREATE INDEX passages_item ON passages (item_id);
CREATE VIRTUAL TABLE passages_fts USING fts5(
  text, content='passages', content_rowid='id', tokenize='unicode61 remove_diacritics 2', prefix='2 3'
);
CREATE TRIGGER passages_ai AFTER INSERT ON passages BEGIN
  INSERT INTO passages_fts(rowid, text) VALUES (new.id, new.text);
END;
CREATE TRIGGER passages_ad AFTER DELETE ON passages BEGIN
  INSERT INTO passages_fts(passages_fts, rowid, text) VALUES ('delete', old.id, old.text);
END;
CREATE TRIGGER passages_au AFTER UPDATE ON passages BEGIN
  INSERT INTO passages_fts(passages_fts, rowid, text) VALUES ('delete', old.id, old.text);
  INSERT INTO passages_fts(rowid, text) VALUES (new.id, new.text);
END;

CREATE VIRTUAL TABLE items_fts USING fts5(
  title, content='items', content_rowid='rid', tokenize='unicode61 remove_diacritics 2', prefix='2 3'
);
CREATE TRIGGER items_fts_ai AFTER INSERT ON items BEGIN
  INSERT INTO items_fts(rowid, title) VALUES (new.rid, new.title);
END;
CREATE TRIGGER items_fts_ad AFTER DELETE ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, title) VALUES ('delete', old.rid, old.title);
END;
CREATE TRIGGER items_fts_au AFTER UPDATE OF title ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, title) VALUES ('delete', old.rid, old.title);
  INSERT INTO items_fts(rowid, title) VALUES (new.rid, new.title);
END;
`,
  },
  {
    version: 2,
    name: 'replica-inbox-bookmarks',
    // A build that only knows version 1 would reject the `bookmark` type (CHECK) and ignore the inbox: it must not open this database.
    minReaderVersion: 2,
    sql: `
-- items is REBUILT (SQLite cannot widen a CHECK in place): the type CHECK gains 'bookmark' and the inbox columns arrive (PD-182, PD-183, Milestone 898).
-- The replica declares no foreign keys, so no table references items and Migration.foreignKeysOff is not needed. Rows keep their rid, which is what the
-- external-content items_fts is keyed by; the three title triggers die with the old table and are recreated, and the index is rebuilt at the end anyway.
CREATE TABLE items_v2 (
  rid INTEGER PRIMARY KEY,
  item_id TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK (type IN ('note', 'file', 'bookmark')),
  title TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  needs_review INTEGER NOT NULL DEFAULT 0,
  trashed_at TEXT,
  purge_eligible INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_edit INTEGER NOT NULL DEFAULT 0,
  conflict_of TEXT,
  created_by_device TEXT,
  sync_state TEXT NOT NULL DEFAULT 'synced' CHECK (sync_state IN ('synced', 'pending', 'failed')),
  base_json TEXT,
  inbox_at TEXT,
  inbox_reason TEXT CHECK (inbox_reason IS NULL OR inbox_reason IN ('capture', 'duplicate', 'needs-review', 'import-report')),
  snoozed_until TEXT,
  CHECK (inbox_reason IS NULL OR inbox_at IS NOT NULL)
) STRICT;
-- The Hub put every live needs_review item into the inbox when it migrated (reason needs-review, entered at its updated_at, no feed row); a replica that
-- waited for its next item update would show a different inbox, so it makes the same entry from the data it already holds.
INSERT INTO items_v2(rid, item_id, type, title, pinned, archived, needs_review, trashed_at, purge_eligible, revision, created_at, updated_at, deleted_edit, conflict_of,
    created_by_device, sync_state, base_json, inbox_at, inbox_reason)
  SELECT rid, item_id, type, title, pinned, archived, needs_review, trashed_at, purge_eligible, revision, created_at, updated_at, deleted_edit, conflict_of,
    created_by_device, sync_state, base_json,
    CASE WHEN needs_review = 1 AND trashed_at IS NULL THEN updated_at END,
    CASE WHEN needs_review = 1 AND trashed_at IS NULL THEN 'needs-review' END
  FROM items ORDER BY rid;
DROP TABLE items;
ALTER TABLE items_v2 RENAME TO items;
CREATE INDEX items_updated ON items (updated_at);
CREATE INDEX items_trashed ON items (trashed_at);
CREATE INDEX items_review ON items (needs_review) WHERE needs_review = 1;
CREATE INDEX items_inbox ON items (inbox_at DESC, item_id) WHERE inbox_at IS NOT NULL;
CREATE TRIGGER items_fts_ai AFTER INSERT ON items BEGIN
  INSERT INTO items_fts(rowid, title) VALUES (new.rid, new.title);
END;
CREATE TRIGGER items_fts_ad AFTER DELETE ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, title) VALUES ('delete', old.rid, old.title);
END;
CREATE TRIGGER items_fts_au AFTER UPDATE OF title ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, title) VALUES ('delete', old.rid, old.title);
  INSERT INTO items_fts(rowid, title) VALUES (new.rid, new.title);
END;
INSERT INTO items_fts(items_fts) VALUES ('rebuild');

-- The URL fields of a bookmark item (PD-182), one row per item, mirrored from the Hub's bookmarks table through the bookmark feed kind. Pure Hub state: the
-- replica never edits it. The states are the Hub's closed sets (the writer validates them, so a new state needs no rebuild); the codes are never messages or URLs.
-- icon_sha256 and image_sha256 name blobs the fetch milestone caches like any other blob.
CREATE TABLE bookmarks (
  item_id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  normalized_url TEXT NOT NULL,
  final_url TEXT,
  site_name TEXT,
  description TEXT,
  icon_sha256 TEXT,
  image_sha256 TEXT,
  fetch_state TEXT NOT NULL,
  fetch_error TEXT,
  fetched_at TEXT,
  archive_state TEXT NOT NULL,
  archive_error TEXT
) STRICT, WITHOUT ROWID;
CREATE INDEX bookmarks_normalized_url ON bookmarks (normalized_url);
`,
  },
  {
    version: 3,
    name: 'replica-document-kinds',
    // A build that only knows version 2 would reject a `canvas` item (CHECK) and address documents by item: it must not open this database.
    minReaderVersion: 3,
    sql: `
-- items is REBUILT (SQLite cannot widen a CHECK in place): the type CHECK gains 'canvas' (PD-218). Same method as version 2: rows keep their rid (items_fts is keyed by it), the three
-- title triggers die with the old table and are recreated, and the full-text index is rebuilt at the end. The replica declares no foreign keys.
CREATE TABLE items_v3 (
  rid INTEGER PRIMARY KEY,
  item_id TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK (type IN ('note', 'file', 'bookmark', 'canvas')),
  title TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  needs_review INTEGER NOT NULL DEFAULT 0,
  trashed_at TEXT,
  purge_eligible INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_edit INTEGER NOT NULL DEFAULT 0,
  conflict_of TEXT,
  created_by_device TEXT,
  sync_state TEXT NOT NULL DEFAULT 'synced' CHECK (sync_state IN ('synced', 'pending', 'failed')),
  base_json TEXT,
  inbox_at TEXT,
  inbox_reason TEXT CHECK (inbox_reason IS NULL OR inbox_reason IN ('capture', 'duplicate', 'needs-review', 'import-report')),
  snoozed_until TEXT,
  CHECK (inbox_reason IS NULL OR inbox_at IS NOT NULL)
) STRICT;
INSERT INTO items_v3(rid, item_id, type, title, pinned, archived, needs_review, trashed_at, purge_eligible, revision, created_at, updated_at, deleted_edit, conflict_of,
    created_by_device, sync_state, base_json, inbox_at, inbox_reason, snoozed_until)
  SELECT rid, item_id, type, title, pinned, archived, needs_review, trashed_at, purge_eligible, revision, created_at, updated_at, deleted_edit, conflict_of,
    created_by_device, sync_state, base_json, inbox_at, inbox_reason, snoozed_until
  FROM items ORDER BY rid;
DROP TABLE items;
ALTER TABLE items_v3 RENAME TO items;
CREATE INDEX items_updated ON items (updated_at);
CREATE INDEX items_trashed ON items (trashed_at);
CREATE INDEX items_review ON items (needs_review) WHERE needs_review = 1;
CREATE INDEX items_inbox ON items (inbox_at DESC, item_id) WHERE inbox_at IS NOT NULL;
CREATE TRIGGER items_fts_ai AFTER INSERT ON items BEGIN
  INSERT INTO items_fts(rowid, title) VALUES (new.rid, new.title);
END;
CREATE TRIGGER items_fts_ad AFTER DELETE ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, title) VALUES ('delete', old.rid, old.title);
END;
CREATE TRIGGER items_fts_au AFTER UPDATE OF title ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, title) VALUES ('delete', old.rid, old.title);
  INSERT INTO items_fts(rowid, title) VALUES (new.rid, new.title);
END;
INSERT INTO items_fts(items_fts) VALUES ('rebuild');

-- Documents get their own identity (PD-218). An existing row is a note body whose doc_id is derived from its item, exactly as the Hub's migration 0026 does, so no ID is rewritten.
-- item_id is NULL only for a pdf-annotations document whose attachment (the owner is found through it) has not reached this replica yet.
CREATE TABLE docs_v3 (
  doc_id TEXT PRIMARY KEY,
  item_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('note-body', 'canvas', 'pdf-annotations')),
  base_seq INTEGER NOT NULL DEFAULT 0,
  snapshot BLOB,
  last_seq INTEGER NOT NULL DEFAULT 0,
  remote_seq INTEGER NOT NULL DEFAULT 0,
  derived_stale INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  updated_at TEXT NOT NULL,
  CHECK (item_id IS NOT NULL OR kind = 'pdf-annotations')
) STRICT;
INSERT INTO docs_v3(doc_id, item_id, kind, base_seq, snapshot, last_seq, remote_seq, derived_stale, last_error, updated_at)
  SELECT 'note-body:' || item_id, item_id, 'note-body', base_seq, snapshot, last_seq, remote_seq, derived_stale, last_error, updated_at FROM docs;
DROP TABLE docs;
ALTER TABLE docs_v3 RENAME TO docs;
CREATE INDEX docs_item ON docs (item_id);

CREATE TABLE doc_updates_v3 (
  doc_id TEXT NOT NULL, item_id TEXT NOT NULL, seq INTEGER NOT NULL, bytes BLOB NOT NULL,
  PRIMARY KEY (doc_id, seq)
) STRICT, WITHOUT ROWID;
INSERT INTO doc_updates_v3(doc_id, item_id, seq, bytes) SELECT 'note-body:' || item_id, item_id, seq, bytes FROM doc_updates;
DROP TABLE doc_updates;
ALTER TABLE doc_updates_v3 RENAME TO doc_updates;
CREATE INDEX doc_updates_item ON doc_updates (item_id);

CREATE TABLE doc_pending_v3 (
  doc_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  local_id INTEGER NOT NULL,
  op_id TEXT NOT NULL UNIQUE,
  bytes BLOB NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'inflight', 'failed')),
  reason TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (doc_id, local_id)
) STRICT, WITHOUT ROWID;
INSERT INTO doc_pending_v3(doc_id, item_id, local_id, op_id, bytes, state, reason, created_at)
  SELECT 'note-body:' || item_id, item_id, local_id, op_id, bytes, state, reason, created_at FROM doc_pending;
DROP TABLE doc_pending;
ALTER TABLE doc_pending_v3 RENAME TO doc_pending;
CREATE INDEX doc_pending_item ON doc_pending (item_id);
`,
  },
  {
    version: 4,
    name: 'replica-derived-passages',
    // A build that only knows version 3 would let a local note derive delete the fed passages (it replaces every row of the item) and could not label a hit: it must not open this database.
    minReaderVersion: 4,
    sql: `
ALTER TABLE passages ADD COLUMN origin TEXT NOT NULL DEFAULT 'doc' CHECK (origin IN ('doc', 'feed'));
ALTER TABLE passages ADD COLUMN page INTEGER NOT NULL DEFAULT 0;
ALTER TABLE passages ADD COLUMN attachment_id TEXT;
CREATE INDEX passages_item_origin ON passages (item_id, origin);
`,
  },
  {
    version: 5,
    name: 'replica-structure',
    // A build that only knows version 4 would reject a task, journal, flashcard, person or event item (CHECK) and ignore the structure the Hub now feeds: it must not open this database.
    minReaderVersion: 5,
    sql: `
-- items is REBUILT (SQLite cannot widen a CHECK in place): the type CHECK gains task, journal, flashcard, person and event and a nullable type_id (the owner-defined type row; NULL is the built-in type of the
-- base kind, PD-243) is inserted after type, with the Hub's CHECK (type_id IS NULL OR type = 'note'). Same method as versions 2 and 3: rows keep their rid (items_fts is keyed by it), the title triggers are
-- recreated and the full-text index is rebuilt at the end. The replica declares no foreign keys, so type_id is not one.
CREATE TABLE items_v5 (
  rid INTEGER PRIMARY KEY,
  item_id TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK (type IN ('note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event')),
  type_id TEXT,
  title TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  needs_review INTEGER NOT NULL DEFAULT 0,
  trashed_at TEXT,
  purge_eligible INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_edit INTEGER NOT NULL DEFAULT 0,
  conflict_of TEXT,
  created_by_device TEXT,
  sync_state TEXT NOT NULL DEFAULT 'synced' CHECK (sync_state IN ('synced', 'pending', 'failed')),
  base_json TEXT,
  inbox_at TEXT,
  inbox_reason TEXT CHECK (inbox_reason IS NULL OR inbox_reason IN ('capture', 'duplicate', 'needs-review', 'import-report')),
  snoozed_until TEXT,
  CHECK (inbox_reason IS NULL OR inbox_at IS NOT NULL),
  CHECK (type_id IS NULL OR type = 'note')
) STRICT;
INSERT INTO items_v5(rid, item_id, type, title, pinned, archived, needs_review, trashed_at, purge_eligible, revision, created_at, updated_at, deleted_edit, conflict_of,
    created_by_device, sync_state, base_json, inbox_at, inbox_reason, snoozed_until)
  SELECT rid, item_id, type, title, pinned, archived, needs_review, trashed_at, purge_eligible, revision, created_at, updated_at, deleted_edit, conflict_of,
    created_by_device, sync_state, base_json, inbox_at, inbox_reason, snoozed_until
  FROM items ORDER BY rid;
DROP TABLE items;
ALTER TABLE items_v5 RENAME TO items;
CREATE INDEX items_updated ON items (updated_at);
CREATE INDEX items_trashed ON items (trashed_at);
CREATE INDEX items_review ON items (needs_review) WHERE needs_review = 1;
CREATE INDEX items_inbox ON items (inbox_at DESC, item_id) WHERE inbox_at IS NOT NULL;
CREATE INDEX items_type_id ON items (type_id, updated_at DESC, item_id) WHERE type_id IS NOT NULL;
CREATE TRIGGER items_fts_ai AFTER INSERT ON items BEGIN
  INSERT INTO items_fts(rowid, title) VALUES (new.rid, new.title);
END;
CREATE TRIGGER items_fts_ad AFTER DELETE ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, title) VALUES ('delete', old.rid, old.title);
END;
CREATE TRIGGER items_fts_au AFTER UPDATE OF title ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, title) VALUES ('delete', old.rid, old.title);
  INSERT INTO items_fts(rowid, title) VALUES (new.rid, new.title);
END;
INSERT INTO items_fts(items_fts) VALUES ('rebuild');

-- The structure entities (32-SS5, Milestone 1006, PD-243 to PD-246): the replica of the Hub's savesphere.db migration 0028, same names, same CHECKs, no foreign keys (the replica declares none) and no
-- UNIQUE name or smart-collection index: a feed page applies each entity as the Hub holds it NOW and in no particular order, so a rename that frees a name another entity took could collide halfway through
-- a page and wedge the cursor. Uniqueness is the Hub's rule; a replica reads what it was sent. The replica's rows for a vault item or type do not exist (the feed never carries them and the apply refuses them).
CREATE TABLE item_types (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80 AND length(trim(name)) >= 1),
  icon TEXT NOT NULL DEFAULT '' CHECK (length(icon) <= 64),
  base_kind TEXT NOT NULL CHECK (base_kind IN ('note', 'file', 'bookmark', 'canvas', 'task', 'journal', 'flashcard', 'person', 'event')),
  body_template TEXT CHECK (body_template IS NULL OR length(body_template) <= 20000),
  default_notebook_id TEXT,
  builtin INTEGER NOT NULL DEFAULT 0 CHECK (builtin IN (0, 1)),
  position INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  needs_review INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0, 1)),
  conflict_of TEXT,
  CHECK (conflict_of IS NULL OR conflict_of <> id),
  CHECK (builtin = 0 OR (id LIKE 'builtin:%' AND deleted_at IS NULL AND conflict_of IS NULL)),
  CHECK (builtin = 1 OR (id NOT LIKE 'builtin:%' AND base_kind = 'note'))
) STRICT;
CREATE INDEX item_types_position ON item_types (position, id) WHERE deleted_at IS NULL;
-- The nine built-in rows, identical on every store (the seed of migration 0028; the fixed timestamps make it so). A replica never sends one to the Hub unless the owner edits it.
INSERT INTO item_types(id, name, icon, base_kind, builtin, position, revision, created_at, updated_at) VALUES
  ('builtin:note', 'Note', 'note', 'note', 1, 0, 1, '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z'),
  ('builtin:file', 'File', 'file', 'file', 1, 1, 1, '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z'),
  ('builtin:bookmark', 'Bookmark', 'bookmark', 'bookmark', 1, 2, 1, '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z'),
  ('builtin:canvas', 'Canvas', 'canvas', 'canvas', 1, 3, 1, '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z'),
  ('builtin:task', 'Task', 'task', 'task', 1, 4, 1, '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z'),
  ('builtin:journal', 'Journal', 'journal', 'journal', 1, 5, 1, '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z'),
  ('builtin:flashcard', 'Flashcard', 'flashcard', 'flashcard', 1, 6, 1, '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z'),
  ('builtin:person', 'Person', 'person', 'person', 1, 7, 1, '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z'),
  ('builtin:event', 'Event', 'event', 'event', 1, 8, 1, '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z');

CREATE TABLE property_defs (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  type_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80 AND length(trim(name)) >= 1),
  kind TEXT NOT NULL CHECK (kind IN ('text', 'number', 'checkbox', 'date', 'select', 'multi-select', 'url', 'relation', 'formula', 'rollup')),
  config TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(config) AND json_type(config) = 'object' AND length(config) <= 65536),
  builtin INTEGER NOT NULL DEFAULT 0 CHECK (builtin IN (0, 1)),
  position INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  needs_review INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0, 1)),
  conflict_of TEXT,
  CHECK (conflict_of IS NULL OR conflict_of <> id),
  CHECK (builtin = 0 OR (deleted_at IS NULL AND conflict_of IS NULL))
) STRICT;
CREATE INDEX property_defs_type ON property_defs (type_id, position, id) WHERE deleted_at IS NULL;

CREATE TABLE views (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120 AND length(trim(name)) >= 1),
  kind TEXT NOT NULL CHECK (kind IN ('list', 'table', 'board', 'calendar', 'gallery')),
  source TEXT NOT NULL CHECK (json_valid(source) AND json_type(source) = 'object' AND length(source) <= 4096),
  query TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(query) AND json_type(query) = 'object' AND length(query) <= 65536),
  visible_properties TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(visible_properties) AND json_type(visible_properties) = 'array' AND json_array_length(visible_properties) <= 64),
  page_size INTEGER NOT NULL DEFAULT 50 CHECK (page_size BETWEEN 1 AND 200),
  position INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  needs_review INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0, 1)),
  conflict_of TEXT,
  CHECK (conflict_of IS NULL OR conflict_of <> id)
) STRICT;
CREATE INDEX views_position ON views (position, id) WHERE deleted_at IS NULL;

CREATE TABLE saved_searches (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120 AND length(trim(name)) >= 1),
  query TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(query) AND json_type(query) = 'object' AND length(query) <= 65536),
  smart_collection_of TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  needs_review INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0, 1)),
  conflict_of TEXT,
  CHECK (conflict_of IS NULL OR conflict_of <> id)
) STRICT;
CREATE INDEX saved_searches_position ON saved_searches (position, id) WHERE deleted_at IS NULL;
CREATE INDEX saved_searches_smart ON saved_searches (smart_collection_of) WHERE smart_collection_of IS NOT NULL;

-- One stored value per (item, property), exactly one typed column set; clearing a value deletes the row. base is the canonical JSON of the Hub-confirmed value (the merge3 base of a later local edit).
-- updated_by_device is a Hub-side audit column and is not carried here.
CREATE TABLE item_properties (
  item_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  value_text TEXT CHECK (value_text IS NULL OR length(value_text) <= 10000),
  value_number REAL CHECK (value_number IS NULL OR value_number NOT IN (9e999, -9e999)),
  value_bool INTEGER CHECK (value_bool IS NULL OR value_bool IN (0, 1)),
  value_date TEXT CHECK (value_date IS NULL OR length(value_date) BETWEEN 10 AND 24),
  value_json TEXT CHECK (value_json IS NULL OR (json_valid(value_json) AND length(value_json) <= 16384)),
  base TEXT CHECK (base IS NULL OR (json_valid(base) AND length(base) <= 65536)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (item_id, property_id),
  CHECK ((value_text IS NOT NULL) + (value_number IS NOT NULL) + (value_bool IS NOT NULL) + (value_date IS NOT NULL) + (value_json IS NOT NULL) = 1)
) STRICT, WITHOUT ROWID;
CREATE INDEX item_properties_property ON item_properties (property_id, item_id);
CREATE TRIGGER item_properties_stored_kind_bi BEFORE INSERT ON item_properties
WHEN (SELECT kind FROM property_defs WHERE id = new.property_id) IN ('formula', 'rollup') BEGIN
  SELECT RAISE(ABORT, 'A formula or rollup value is computed, never stored.');
END;
`,
  },
  {
    version: 6,
    name: 'replica-structure-logs',
    // A build that only knows version 5 would ignore the task, reminder and card rows the Hub now feeds and could not hold a local completion, reminder edit or card review: it must not open this database.
    minReaderVersion: 6,
    sql: `
-- Tasks, reminders and flashcards on the replica (32-SS5, Milestone 1021, PD-247 to PD-250): the replica of the Hub's savesphere.db migrations 0031 to 0033 (same names and CHECKs where a replica can hold the column, no
-- foreign keys: the replica declares none, and the feed applies each entity as the Hub holds it NOW), plus the LOCAL columns an optimistic edit needs until the Hub answers. Nothing is stored that the log does not derive:
-- card_state is recomputed here by deterministic replay of card_reviews (replayCardState), never merged.
ALTER TABLE replica_state ADD COLUMN owner_key TEXT CHECK (owner_key IS NULL OR length(owner_key) BETWEEN 1 AND 256);
-- The Hub's flashcard deck flag (migration 0033), fed with the collection: a deck is a live collection with the flag, never a guess from the cards it holds.
ALTER TABLE collections ADD COLUMN is_deck INTEGER NOT NULL DEFAULT 0 CHECK (is_deck IN (0, 1));

-- The append-only completion log, a UNION by id. local = 1: made on this device and not yet acknowledged; withdrawn = 1: an undo is pending (the row is hidden and removed when the Hub acknowledges it); prior_json is the
-- task's status, due and completed_at before a LOCAL completion (what its undo restores).
CREATE TABLE task_completions (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  task_id TEXT NOT NULL,
  completed_at TEXT NOT NULL CHECK (length(completed_at) BETWEEN 10 AND 40),
  satisfied_due TEXT CHECK (satisfied_due IS NULL OR length(satisfied_due) BETWEEN 10 AND 40),
  local INTEGER NOT NULL DEFAULT 0 CHECK (local IN (0, 1)),
  withdrawn INTEGER NOT NULL DEFAULT 0 CHECK (withdrawn IN (0, 1)),
  prior_json TEXT CHECK (prior_json IS NULL OR json_valid(prior_json))
) STRICT;
CREATE INDEX task_completions_task ON task_completions (task_id, completed_at);

-- Reminders, merged last-writer-wins (mergeReminder). local = 1: an unacknowledged local create or edit; withdrawn = 1: a local delete is pending; prior_json is the row before the first unacknowledged edit.
CREATE TABLE reminders (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  item_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('due', 'before', 'custom')),
  at TEXT NOT NULL CHECK (length(at) BETWEEN 10 AND 40),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'fired', 'snoozed', 'dismissed')),
  snoozed_until TEXT CHECK (snoozed_until IS NULL OR length(snoozed_until) BETWEEN 10 AND 40),
  updated_at TEXT NOT NULL,
  local INTEGER NOT NULL DEFAULT 0 CHECK (local IN (0, 1)),
  withdrawn INTEGER NOT NULL DEFAULT 0 CHECK (withdrawn IN (0, 1)),
  prior_json TEXT CHECK (prior_json IS NULL OR json_valid(prior_json))
) STRICT;
CREATE INDEX reminders_item ON reminders (item_id);
CREATE INDEX reminders_state_at ON reminders (state, at);

-- One card's derived scheduling state. The Hub's row gives the card its existence, kind and key; the scheduling columns are recomputed from card_reviews.
CREATE TABLE card_state (
  item_id TEXT NOT NULL,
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
CREATE INDEX card_state_due ON card_state (state, due);

-- The append-only review log (the Hub's card_reviews), a UNION by id; an undo is a compensating row, never a delete. local = 1: made here and not yet acknowledged.
CREATE TABLE card_reviews (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64 AND id NOT GLOB '*[^A-Za-z0-9_-]*'),
  item_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal BETWEEN 0 AND 98),
  kind TEXT NOT NULL DEFAULT 'review' CHECK (kind IN ('review', 'undo')),
  rating INTEGER CHECK (rating IS NULL OR rating BETWEEN 1 AND 4),
  reviewed_at TEXT NOT NULL CHECK (length(reviewed_at) BETWEEN 10 AND 40),
  duration_ms INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms BETWEEN 0 AND 86400000),
  state_before TEXT CHECK (state_before IS NULL OR json_valid(state_before)),
  target_id TEXT CHECK (target_id IS NULL OR (length(target_id) BETWEEN 1 AND 64 AND target_id NOT GLOB '*[^A-Za-z0-9_-]*')),
  local INTEGER NOT NULL DEFAULT 0 CHECK (local IN (0, 1)),
  CHECK ((kind = 'review' AND rating IS NOT NULL AND target_id IS NULL) OR (kind = 'undo' AND rating IS NULL AND target_id IS NOT NULL AND state_before IS NULL))
) STRICT;
CREATE INDEX card_reviews_card ON card_reviews (item_id, ordinal, reviewed_at);
CREATE INDEX card_reviews_time ON card_reviews (reviewed_at);

-- The Hub-confirmed value (and its revision) of a property an unacknowledged local edit changed: what the edit was based on and what a refusal restores. A feed row for such a property updates this row, never the
-- optimistic value; base_json NULL means the Hub holds no value.
CREATE TABLE property_pending (
  item_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  base_json TEXT CHECK (base_json IS NULL OR json_valid(base_json)),
  base_revision INTEGER NOT NULL DEFAULT 0 CHECK (base_revision >= 0),
  PRIMARY KEY (item_id, property_id)
) STRICT, WITHOUT ROWID;
`,
  },
  {
    version: 7,
    name: 'replica-comments-marks',
    // A build that only knows version 6 would drop the comment, mark, pin and resurfacing data the Hub now feeds, could not hold the offline operations on them, and is refused by the Hub's feed: it must not open this database.
    minReaderVersion: 7,
    sql: `
-- Comments, marks, pins, resurfacing and the linked-title index on the replica (32-SS6, Milestone 1080). local = 1: made or changed here and not yet acknowledged; withdrawn = 1: a local delete is pending (hidden, removed
-- when the Hub acknowledges it); prior_json is the Hub-confirmed state a local change is based on (NULL for a row made here), which a refusal restores. No foreign keys, like the rest of the replica.
CREATE TABLE comment_threads (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  item_id TEXT NOT NULL,
  anchor TEXT NOT NULL CHECK (json_valid(anchor)),
  quote TEXT NOT NULL DEFAULT '',
  orphaned INTEGER NOT NULL DEFAULT 0 CHECK (orphaned IN (0, 1)),
  resolved_at TEXT,
  resolved_by_kind TEXT CHECK (resolved_by_kind IS NULL OR resolved_by_kind IN ('owner', 'guest')),
  resolved_by_name TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  local INTEGER NOT NULL DEFAULT 0 CHECK (local IN (0, 1)),
  withdrawn INTEGER NOT NULL DEFAULT 0 CHECK (withdrawn IN (0, 1)),
  prior_json TEXT CHECK (prior_json IS NULL OR json_valid(prior_json))
) STRICT;
CREATE INDEX comment_threads_item ON comment_threads (item_id, created_at);
CREATE TABLE comments (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  thread_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  author_kind TEXT NOT NULL CHECK (author_kind IN ('owner', 'guest')),
  author_name TEXT NOT NULL,
  mine INTEGER NOT NULL DEFAULT 0 CHECK (mine IN (0, 1)),
  body TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  edited_at TEXT,
  local INTEGER NOT NULL DEFAULT 0 CHECK (local IN (0, 1)),
  withdrawn INTEGER NOT NULL DEFAULT 0 CHECK (withdrawn IN (0, 1)),
  prior_json TEXT CHECK (prior_json IS NULL OR json_valid(prior_json))
) STRICT;
CREATE INDEX comments_thread ON comments (thread_id, created_at);
CREATE INDEX comments_item ON comments (item_id);

-- One mark per thing (shared, guest-made or guest-written, open suggestions): the feed entity as it came. It may arrive before what it marks.
CREATE TABLE marks (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  body TEXT NOT NULL CHECK (json_valid(body)),
  PRIMARY KEY (kind, id)
) STRICT, WITHOUT ROWID;

-- pins and resurface are the item entity's optional attributes (NULL means empty); owner_base_json is the Hub-confirmed {pins, resurface, needsReview, deletedEdit} while an owner operation on the item is unsent.
ALTER TABLE items ADD COLUMN pins TEXT CHECK (pins IS NULL OR json_valid(pins));
ALTER TABLE items ADD COLUMN resurface TEXT CHECK (resurface IS NULL OR json_valid(resurface));
ALTER TABLE items ADD COLUMN owner_base_json TEXT CHECK (owner_base_json IS NULL OR json_valid(owner_base_json));
ALTER TABLE collections ADD COLUMN sync_state TEXT NOT NULL DEFAULT 'synced' CHECK (sync_state IN ('synced', 'pending'));
ALTER TABLE collections ADD COLUMN base_json TEXT CHECK (base_json IS NULL OR json_valid(base_json));
ALTER TABLE links ADD COLUMN sync_state TEXT NOT NULL DEFAULT 'synced' CHECK (sync_state IN ('synced', 'pending'));
ALTER TABLE links ADD COLUMN base_json TEXT CHECK (base_json IS NULL OR json_valid(base_json));
CREATE INDEX links_block ON links (from_item_id, from_block_id);
-- A link removed here and not yet acknowledged: the row leaves links (no read has to filter it) and waits here, so a refusal can put it back.
CREATE TABLE removed_links (
  link_id TEXT PRIMARY KEY,
  from_item_id TEXT NOT NULL,
  body TEXT NOT NULL CHECK (json_valid(body))
) STRICT;

-- The linked-title index (the replica twin of the Hub's doc_link_text, migration 0040). A wikilink by ID stores no title, so a passage no longer holds one: one row per block that links, with the block's own derived text
-- and the current titles of the items it links to, kept by the triggers below (the text and a title of one block may split the words of a query). A later migration that rebuilds items must recreate the items triggers.
CREATE TABLE link_text (
  id INTEGER PRIMARY KEY,
  item_id TEXT NOT NULL,
  block_id TEXT NOT NULL,
  text TEXT NOT NULL,
  titles TEXT NOT NULL,
  UNIQUE (item_id, block_id)
) STRICT;
CREATE VIRTUAL TABLE link_text_fts USING fts5(text, titles, content = 'link_text', content_rowid = 'id', tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3');
CREATE TRIGGER link_text_fts_ai AFTER INSERT ON link_text BEGIN
  INSERT INTO link_text_fts(rowid, text, titles) VALUES (new.id, new.text, new.titles);
END;
CREATE TRIGGER link_text_fts_ad AFTER DELETE ON link_text BEGIN
  INSERT INTO link_text_fts(link_text_fts, rowid, text, titles) VALUES ('delete', old.id, old.text, old.titles);
END;
CREATE TRIGGER link_text_link_added AFTER INSERT ON links WHEN new.source = 'wikilink' AND new.from_block_id IS NOT NULL BEGIN
  ${rebuildBlock('new.from_item_id', 'new.from_block_id')}
END;
CREATE TRIGGER link_text_link_changed AFTER UPDATE ON links WHEN new.source = 'wikilink' OR old.source = 'wikilink' BEGIN
  ${rebuildBlock('old.from_item_id', 'old.from_block_id')}
  ${rebuildBlock('new.from_item_id', 'new.from_block_id')}
END;
CREATE TRIGGER link_text_link_removed AFTER DELETE ON links WHEN old.source = 'wikilink' BEGIN
  ${rebuildBlock('old.from_item_id', 'old.from_block_id')}
END;
CREATE TRIGGER link_text_passage_added AFTER INSERT ON passages WHEN new.origin = 'doc'
  AND EXISTS (SELECT 1 FROM links l WHERE l.from_item_id = new.item_id AND l.from_block_id = new.block_id AND l.source = 'wikilink') BEGIN
  ${rebuildBlock('new.item_id', 'new.block_id')}
END;
CREATE TRIGGER link_text_passage_removed AFTER DELETE ON passages WHEN old.origin = 'doc'
  AND EXISTS (SELECT 1 FROM link_text t WHERE t.item_id = old.item_id AND t.block_id = old.block_id) BEGIN
  ${rebuildBlock('old.item_id', 'old.block_id')}
END;
CREATE TRIGGER link_text_renamed AFTER UPDATE OF title ON items WHEN old.title IS NOT new.title BEGIN
  ${rebuildBlocksLinkingTo('new.item_id')}
END;
CREATE TRIGGER link_text_target_added AFTER INSERT ON items BEGIN
  ${rebuildBlocksLinkingTo('new.item_id')}
END;
INSERT INTO link_text(item_id, block_id, text, titles)
  ${linkTextSelect("SELECT DISTINCT from_item_id, from_block_id FROM links WHERE source = 'wikilink' AND from_block_id IS NOT NULL")};

-- Everything is read again from the start: pins, resurfacing choices, comment rows and canvases were already passed.
UPDATE replica_state SET feed_seq = 0 WHERE id = 1;
`,
  },
];
