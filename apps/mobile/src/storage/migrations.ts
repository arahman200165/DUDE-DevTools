import type { SqlDatabase } from './sql';

export const MOBILE_SCHEMA_VERSION = 8;

/**
 * Migration 2 (32-SS2, Milestone 880, PD-169, PD-174): the SaveSphere replica tables. The Android replica lives in `dude-devtools-mobile.db` rather than its own file: unlike the
 * Agent there is no pre-upgrade `VACUUM INTO` copy to multiply, one connection and one serial gate already serialize every statement, and migration and `quick_check`
 * then cover it. The tables mirror the Agent's `replica-migrations.ts` (same names, so the SQL semantics match), are device-scoped, hold no workbench rows
 * and are not context-scoped, so the workbench `outbox` row ceiling never counts them (`outbox_ops` is a separate table with its own bounded lifecycle).
 * `items.type` is a CHECK over `note` and `file`, so a vault type cannot be stored. Yjs updates are opaque BLOBs: Hermes never decodes them (PD-173).
 * FTS5 is `unicode61 remove_diacritics 2` with `prefix='2 3'`, external content, kept by triggers.
 */
const REPLICA_MIGRATION = `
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
INSERT INTO replica_state(id, budget_bytes) VALUES (1, 2147483648);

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
`;
/**
 * Migration 3 (32-SS3, Milestone 898, PD-182, PD-183): the replica learns the `bookmark` item type, the inbox fields and the bookmark rows. `items.type` is a CHECK, which SQLite cannot
 * alter, so `items` is rebuilt (create, copy, drop, rename, recreate indexes and triggers: the procedure of the SQLite documentation, https://sqlite.org/lang_altertable.html#otheralter).
 * Unlike the Hub's `Migration.foreignKeysOff` (0015), this runner needs no foreign-key switch: NO replica table declares a foreign key (the replica mirrors the Agent's schema, which has none),
 * so dropping `items` has no child rows to cascade into, and the workbench tables reference only `contexts` and `snapshots`. `PRAGMA foreign_keys` is a no-op inside the migration's
 * transaction anyway. `rid` is copied so `items_fts` (an external-content index over `items.rid`) stays valid without a rebuild; its triggers and the indexes die with the old table and are
 * recreated unchanged.
 *
 * Added columns are all NULL for an existing row except the backfill, which mirrors the Hub's (0015 and 0018): an item flagged `needs_review` that is live, or in the trash with a deleted edit
 * (PD-159, PD-183), enters the inbox with reason `needs-review` at its `updated_at`. The Hub writes no feed row for that backfill, so without it a replica would only learn the value from the
 * item's next update; the Hub's next item row replaces it either way (last writer wins).
 *
 * `bookmarks` (replica mirror of the Hub table, keyed by the ITEM id, no foreign key like every replica table) holds the URL fields a `bookmark` feed row and `POST /replica/entities` carry.
 * The state columns carry no CHECK: the replica is a cache and a state a newer Hub adds must not make a whole feed page fail to apply (the contract validates what arrives).
 */
const INBOX_BOOKMARKS_MIGRATION = `
CREATE TABLE items_new (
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
INSERT INTO items_new(rid, item_id, type, title, pinned, archived, needs_review, trashed_at, purge_eligible, revision, created_at, updated_at, deleted_edit, conflict_of,
    created_by_device, sync_state, base_json, inbox_at, inbox_reason)
  SELECT rid, item_id, type, title, pinned, archived, needs_review, trashed_at, purge_eligible, revision, created_at, updated_at, deleted_edit, conflict_of,
    created_by_device, sync_state, base_json,
    CASE WHEN needs_review = 1 AND (trashed_at IS NULL OR deleted_edit = 1) THEN updated_at END,
    CASE WHEN needs_review = 1 AND (trashed_at IS NULL OR deleted_edit = 1) THEN 'needs-review' END
  FROM items ORDER BY rid;
DROP TABLE items;
ALTER TABLE items_new RENAME TO items;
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

CREATE TABLE bookmarks (
  item_id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  normalized_url TEXT NOT NULL,
  final_url TEXT,
  site_name TEXT,
  description TEXT,
  icon_sha256 TEXT,
  image_sha256 TEXT,
  fetch_state TEXT NOT NULL DEFAULT 'pending',
  fetch_error TEXT,
  fetched_at TEXT,
  archive_state TEXT NOT NULL DEFAULT 'none',
  archive_error TEXT
) STRICT;
CREATE INDEX bookmarks_normalized_url ON bookmarks (normalized_url);
`;
/**
 * Migration 4 (32-SS4, Milestone 967, PD-218): document kinds and `doc_id`, and the `canvas` item type, in ONE rebuild of the four tables involved (the Android half of the Hub's 0026). SQLite cannot widen a CHECK
 * or change a primary key in place, so each table is rebuilt with the procedure of migration 3 (create `<table>_new`, copy every row, drop, rename, recreate indexes and triggers; no replica table declares a
 * foreign key, so nothing cascades). Nothing is deleted and no row changes meaning.
 *
 * `items`: the type CHECK gains `canvas` (hidden from every New menu until Track D: the outbox still creates only a `note`). `rid` is copied so `items_fts` stays valid; its triggers and the four indexes die with
 * the old table and are recreated unchanged.
 *
 * `docs`, `doc_updates`, `doc_pending`: a document has its own identity. `doc_id` is the primary key (the log and the pending queue are numbered per document), `item_id` stays as the owning item (a purge,
 * the save state and the replica's per-item queries still reach every document of an item) and `kind` is the closed set `note-body`, `canvas`, `pdf-annotations`. Every existing row becomes a `note-body` whose
 * `doc_id` is `'note-body:' || item_id` (`noteBodyDocId` in `@dude-devtools/savesphere` is the one TypeScript statement of the same rule, pinned to this SQL by the migration spec), so no client rewrites an ID.
 * A partial UNIQUE index keeps one `note-body` and one `canvas` per item; an item may hold several `pdf-annotations` documents (one per attachment and source SHA-256).
 */
const DOCUMENT_KINDS_MIGRATION = `
CREATE TABLE items_new (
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
INSERT INTO items_new(rid, item_id, type, title, pinned, archived, needs_review, trashed_at, purge_eligible, revision, created_at, updated_at, deleted_edit, conflict_of,
    created_by_device, sync_state, base_json, inbox_at, inbox_reason, snoozed_until)
  SELECT rid, item_id, type, title, pinned, archived, needs_review, trashed_at, purge_eligible, revision, created_at, updated_at, deleted_edit, conflict_of,
    created_by_device, sync_state, base_json, inbox_at, inbox_reason, snoozed_until
  FROM items ORDER BY rid;
DROP TABLE items;
ALTER TABLE items_new RENAME TO items;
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

CREATE TABLE docs_new (
  doc_id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('note-body', 'canvas', 'pdf-annotations')),
  base_seq INTEGER NOT NULL DEFAULT 0,
  snapshot BLOB,
  last_seq INTEGER NOT NULL DEFAULT 0,
  remote_seq INTEGER NOT NULL DEFAULT 0,
  derived_stale INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  updated_at TEXT NOT NULL
) STRICT;
INSERT INTO docs_new(doc_id, item_id, kind, base_seq, snapshot, last_seq, remote_seq, derived_stale, last_error, updated_at)
  SELECT 'note-body:' || item_id, item_id, 'note-body', base_seq, snapshot, last_seq, remote_seq, derived_stale, last_error, updated_at FROM docs;
DROP TABLE docs;
ALTER TABLE docs_new RENAME TO docs;
CREATE INDEX docs_item ON docs (item_id);
CREATE UNIQUE INDEX docs_one_per_item ON docs (item_id, kind) WHERE kind IN ('note-body', 'canvas');

CREATE TABLE doc_updates_new (
  doc_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('note-body', 'canvas', 'pdf-annotations')),
  seq INTEGER NOT NULL,
  bytes BLOB NOT NULL,
  PRIMARY KEY (doc_id, seq)
) STRICT, WITHOUT ROWID;
INSERT INTO doc_updates_new(doc_id, item_id, kind, seq, bytes) SELECT 'note-body:' || item_id, item_id, 'note-body', seq, bytes FROM doc_updates;
DROP TABLE doc_updates;
ALTER TABLE doc_updates_new RENAME TO doc_updates;
CREATE INDEX doc_updates_item ON doc_updates (item_id);

CREATE TABLE doc_pending_new (
  doc_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('note-body', 'canvas', 'pdf-annotations')),
  local_id INTEGER NOT NULL,
  op_id TEXT NOT NULL UNIQUE,
  bytes BLOB NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'inflight', 'failed')),
  reason TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (doc_id, local_id)
) STRICT, WITHOUT ROWID;
INSERT INTO doc_pending_new(doc_id, item_id, kind, local_id, op_id, bytes, state, reason, created_at)
  SELECT 'note-body:' || item_id, item_id, 'note-body', local_id, op_id, bytes, state, reason, created_at FROM doc_pending;
DROP TABLE doc_pending;
ALTER TABLE doc_pending_new RENAME TO doc_pending;
CREATE INDEX doc_pending_item ON doc_pending (item_id);
`;
/**
 * Migration 5 (32-SS4, Milestone 988, PD-232): derived passages, the mirror of the Agent's replica migration 4. `passages` gains `origin` (`doc`: derived on this device from a note body and replaced by every local
 * derive; `feed`: fed by the Hub, kinds `ocr` and `annotation` only, replaced wholesale per item by the `passages` feed kind), `page` (1-based, 0 for a single image or a note passage) and `attachment_id` (the PDF or
 * image the text was found in, or NULL). The FTS table and its triggers are untouched (the new columns are not indexed), so a fed passage is found by the same `passages_fts` as note text, offline. Existing rows are `doc` rows.
 */
const DERIVED_PASSAGES_MIGRATION = `
ALTER TABLE passages ADD COLUMN origin TEXT NOT NULL DEFAULT 'doc' CHECK (origin IN ('doc', 'feed'));
ALTER TABLE passages ADD COLUMN page INTEGER NOT NULL DEFAULT 0;
ALTER TABLE passages ADD COLUMN attachment_id TEXT;
CREATE INDEX passages_item_origin ON passages (item_id, origin);
`;
/**
 * Migration 6 (32-SS5, Milestone 1006, PD-243 to PD-246): structure, the Android half of the Hub's 0028. `items` is rebuilt once more (the procedure of migrations 3 and 4: create `items_new`, copy every row with its
 * `rid`, drop, rename, recreate the indexes and the FTS triggers; no replica table declares a foreign key, so nothing cascades and `items_fts` stays valid) so that its `type` CHECK admits the five 32-SS5 kinds `task`,
 * `journal`, `flashcard`, `person` and `event`, and it gains the nullable `type_id` (the owner-defined type row of an item; NULL is the built-in type of its base kind). The CHECK `type_id IS NULL OR type = 'note'` is the
 * Hub's: an owner type is always base kind `note`. Nothing is deleted and no row changes meaning.
 *
 * Five replica tables mirror the Hub's, with its column names and its single-column CHECKs: `item_types` (seeded with the nine `builtin:*` rows, identical to the Hub's seed and to `BUILTIN_ITEM_TYPES` in
 * `@dude-devtools/savesphere`; a replica never sends them back unless the owner edits one), `property_defs`, `item_properties` (one typed value column set, a `base` for `merge3`), `views` and `saved_searches`.
 * The replica is a cache, so, like every replica table, it declares NO foreign key and NO uniqueness index over names (the Hub enforces both and a page of the feed must never fail on a cross-row rule): the feed layer
 * (`structure.ts`) validates what it stores and cascades a purge itself. The Hub's trigger that refuses a stored formula or rollup value is not mirrored for the same reason (the feed layer refuses it).
 */
const STRUCTURE_MIGRATION = `
CREATE TABLE items_new (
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
INSERT INTO items_new(rid, item_id, type, title, pinned, archived, needs_review, trashed_at, purge_eligible, revision, created_at, updated_at, deleted_edit, conflict_of,
    created_by_device, sync_state, base_json, inbox_at, inbox_reason, snoozed_until)
  SELECT rid, item_id, type, title, pinned, archived, needs_review, trashed_at, purge_eligible, revision, created_at, updated_at, deleted_edit, conflict_of,
    created_by_device, sync_state, base_json, inbox_at, inbox_reason, snoozed_until
  FROM items ORDER BY rid;
DROP TABLE items;
ALTER TABLE items_new RENAME TO items;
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
  conflict_of TEXT
) STRICT;
CREATE INDEX item_types_position ON item_types (position, id) WHERE deleted_at IS NULL;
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
  conflict_of TEXT
) STRICT;
CREATE INDEX property_defs_type ON property_defs (type_id, position, id) WHERE deleted_at IS NULL;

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
CREATE INDEX item_properties_text ON item_properties (property_id, value_text, item_id) WHERE value_text IS NOT NULL;
CREATE INDEX item_properties_number ON item_properties (property_id, value_number, item_id) WHERE value_number IS NOT NULL;
CREATE INDEX item_properties_bool ON item_properties (property_id, value_bool, item_id) WHERE value_bool IS NOT NULL;
CREATE INDEX item_properties_date ON item_properties (property_id, value_date, item_id) WHERE value_date IS NOT NULL;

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
  conflict_of TEXT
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
  conflict_of TEXT
) STRICT;
CREATE INDEX saved_searches_position ON saved_searches (position, id) WHERE deleted_at IS NULL;
CREATE INDEX saved_searches_smart ON saved_searches (smart_collection_of) WHERE smart_collection_of IS NOT NULL;
`;

/**
 * Migration 7 (32-SS5, Milestone 1021, PD-247 to PD-250): tasks, reminders and flashcards on the Android replica, the twin of the Agent's replica version 6 (`replica-structure-logs`, `apps/device-agent`): same tables, same
 * columns, same CHECKs, so the two replicas hold the same rows for the same feed. The Android build that only knows schema 6 refuses a version-7 database (downgrade is refused), so it cannot drop these rows.
 */
const STRUCTURE_LOGS_MIGRATION = `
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
`;

/** The linked-title rows of the blocks `blocks` selects (`from_item_id`, `from_block_id`): one per block with at least one titled wikilink target. Used by version 8 only (a shipped migration: never edit). */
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

/**
 * Migration 8 (32-SS6, Milestone 1080): comment threads, comments and marks; `items.pins`/`resurface`; optimistic state for collections and links; the linked-title index (`link_text`); and a feed cursor reset so the
 * replica reads the feed again (the Hub refuses the older feed version). The twin of the Agent's replica version 7 (`replica-comments-marks`): same tables, columns, CHECKs and triggers. The Android build that only
 * knows schema 7 refuses a version-8 database (downgrade is refused). A later migration that rebuilds `items` must recreate the `items` triggers of this one too.
 */
const COMMENTS_MARKS_MIGRATION = `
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
`;

const MIGRATIONS = [
  `CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE contexts (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('standalone','environment','archive')),
     environment_id TEXT NOT NULL, device_id TEXT NOT NULL, writable INTEGER NOT NULL, local_revision INTEGER NOT NULL DEFAULT 0,
     cursor INTEGER NOT NULL DEFAULT 0, head INTEGER NOT NULL DEFAULT 0, epoch INTEGER NOT NULL DEFAULT 0,
     categories TEXT NOT NULL DEFAULT '{"favorites":false,"settings":false}', consent INTEGER NOT NULL DEFAULT 0);
   CREATE UNIQUE INDEX one_standalone ON contexts(kind) WHERE kind='standalone';
   CREATE UNIQUE INDEX one_environment ON contexts(kind) WHERE kind='environment';
   CREATE TABLE records (context_id TEXT NOT NULL REFERENCES contexts(id), entity_type TEXT NOT NULL, entity_id TEXT NOT NULL,
     payload TEXT, deleted INTEGER NOT NULL, local_revision INTEGER NOT NULL, hub_revision INTEGER,
     PRIMARY KEY(context_id,entity_type,entity_id));
   CREATE TABLE kv (context_id TEXT NOT NULL REFERENCES contexts(id), namespace TEXT NOT NULL, key TEXT NOT NULL,
     value TEXT NOT NULL, PRIMARY KEY(context_id,namespace,key));
   CREATE TABLE outbox (sequence INTEGER PRIMARY KEY AUTOINCREMENT, context_id TEXT NOT NULL REFERENCES contexts(id),
     op_id TEXT UNIQUE NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, body TEXT NOT NULL,
     claimed INTEGER NOT NULL DEFAULT 0, rejected TEXT);
   CREATE INDEX outbox_context ON outbox(context_id,sequence);
   CREATE TABLE snapshots (id TEXT PRIMARY KEY, context_id TEXT NOT NULL REFERENCES contexts(id), categories TEXT NOT NULL,
     cursor INTEGER NOT NULL, head INTEGER NOT NULL, epoch INTEGER NOT NULL, local_revision INTEGER NOT NULL, complete INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE snapshot_records (snapshot_id TEXT NOT NULL REFERENCES snapshots(id), entity_type TEXT NOT NULL,
     entity_id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(snapshot_id,entity_type,entity_id));
   CREATE TABLE recovery_copies (id TEXT PRIMARY KEY, context_id TEXT NOT NULL, reason TEXT NOT NULL,
     created_at TEXT NOT NULL, body TEXT NOT NULL);`,
  REPLICA_MIGRATION,
  INBOX_BOOKMARKS_MIGRATION,
  DOCUMENT_KINDS_MIGRATION,
  DERIVED_PASSAGES_MIGRATION,
  STRUCTURE_MIGRATION,
  STRUCTURE_LOGS_MIGRATION,
  COMMENTS_MARKS_MIGRATION,
] as const;
/** The ordered migrations (exported so a specification can stop at an older version and seed it). */
export const MOBILE_MIGRATIONS: readonly string[] = MIGRATIONS;

export async function migrateMobileDatabase(db: SqlDatabase): Promise<void> {
  await db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=15000;');
  await db.exclusive(async tx => {
    const current = (await tx.first<{ user_version: number }>('PRAGMA user_version'))?.user_version ?? 0;
    if (current > MOBILE_SCHEMA_VERSION) throw new Error('Mobile database is newer than this app. Upgrade the app; downgrade is refused.');
    for (let index = current; index < MIGRATIONS.length; index++) {
      await tx.exec(MIGRATIONS[index]);
      await tx.exec(`PRAGMA user_version=${index + 1}`);
    }
    const integrity = await tx.first<{ quick_check: string }>('PRAGMA quick_check');
    if (integrity?.quick_check !== 'ok') throw new Error('Mobile database integrity check failed. Preserve storage and use recovery.');
  });
}
