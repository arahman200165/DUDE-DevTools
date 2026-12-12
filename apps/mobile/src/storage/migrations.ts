import type { SqlDatabase } from './sql';

export const MOBILE_SCHEMA_VERSION = 5;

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
